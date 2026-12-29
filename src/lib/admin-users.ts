import { createHash, randomBytes, randomUUID } from "crypto";
import type { NextRequest } from "next/server";
import { INVITE_TTL_MS, RESET_TTL_MS, type LinkResult, type PasswordLinkKind } from "./account-links";
import { builtInLoginEmail, inviteEmail, passwordChangedEmail, resetEmail, sendAccountEmail } from "./account-mail";
import { HttpError, type Body } from "./api";
import { audit } from "./audit";
import { getBuiltInLoginState, type AdminIdentity } from "./auth";
import { addResetLink, deletePasswordLink, getAdminUserByEmail, getAdminUserById, replacePasswordLinks } from "./db";
import { runAfterResponse } from "./notify";
import { clientIp, consume, resetLimit } from "./rate-limit";
import { SITE_URL } from "./seo";
import type { AdminUser, PasswordLink, PublicAdminUser } from "./types";

/**
 * Stored admins and their set-password links (N-8, N-24), shared by the routes under
 * `/api/admin-users` and `/api/auth`. A token exists only in the link: it is stored as a hash and
 * never logged or audited.
 */

export const ADMIN_USERS_ENTITY = "admin_users";

/** The only shape in which a stored admin leaves the server: without the password hash. */
export function toPublicAdminUser(u: AdminUser): PublicAdminUser {
  return {
    id: u.id, email: u.email, name: u.name, active: u.active, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, invitedAt: u.invitedAt,
  };
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The hash of the token in the body. Anything else gets a hash that no link has: one answer for every dead link. */
export const tokenHashFrom = (body: Body) => hashToken(typeof body.token === "string" ? body.token : "");

export const deadLink = () => new HttpError(410, "This link no longer works");

/** The part of a hash used as a mail's idempotency key: one mail per link, and resends are not dropped. */
export const mailKey = (tokenHash: string) => tokenHash.slice(0, 16);

/** The site the link points to. In production never the Host header, which the sender of a request can choose. */
export const linkBase = (req: NextRequest) => (process.env.NODE_ENV === "production" ? SITE_URL : req.nextUrl.origin);

/** The token is in the fragment, which browsers send to no server (so not to logs or referrers either). */
function newLink(base: string, userId: string, kind: PasswordLinkKind): { link: string; row: PasswordLink } {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  return {
    link: `${base}/set-password#token=${token}`,
    row: {
      tokenHash: hashToken(token), userId, kind,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + (kind === "invite" ? INVITE_TTL_MS : RESET_TTL_MS)).toISOString(),
    },
  };
}

/**
 * An admin sends someone a link: an invite until they have joined, a reset link afterwards. Their
 * older links die. When the email does not go out, the result holds the link to pass on.
 */
export async function sendLinkAs(admin: AdminIdentity, user: AdminUser, base: string, auditFields: string[] = []): Promise<LinkResult> {
  const kind = user.invitedAt ? "invite" : "reset";
  const { link, row } = newLink(base, user.id, kind);
  const updated = await replacePasswordLinks(row);
  if (!updated) throw new HttpError(409, "This user has just changed. Reload the page and try again.");
  await audit(admin, kind === "invite" ? "invite" : "reset_link", { entity: ADMIN_USERS_ENTITY, entityId: user.id, fields: auditFields });

  const mail = { email: user.email, link, expiresAt: row.expiresAt };
  const content = kind === "invite" ? inviteEmail({ ...mail, inviter: (await getAdminUserById(admin.userId))?.name }) : resetEmail(mail);
  const emailSent = await sendAccountEmail(user.email, content, kind, mailKey(row.tokenHash));
  return { user: toPublicAdminUser(updated), kind, emailSent, expiresAt: row.expiresAt, ...(emailSent ? {} : { link }) };
}

/**
 * Forgot-password mails per account: this many unexpired links, or notices in the same time for the
 * built-in login. A mail that fails does not count, or an outage at Resend would go on for an hour.
 */
const MAX_FORGOT_MAILS = 3;
const BUILT_IN_MAILS_KEY = "forgot-password-built-in";
const logStopped = () => console.warn(`[auth] forgot-password mail not sent: this account already got ${MAX_FORGOT_MAILS} in the last hour`);

/**
 * Runs after the response, so neither its content nor its timing says who has an account. Never
 * rejects. Someone who has not joined yet gets nothing: an expired invite at a mistyped address
 * must not be revived by the stranger who reads it.
 */
export async function sendForgotPasswordMail(email: string, base: string): Promise<void> {
  try {
    const builtIn = await getBuiltInLoginState();
    if (builtIn.enabled && email === builtIn.email) {
      if (await consume(BUILT_IN_MAILS_KEY, MAX_FORGOT_MAILS, RESET_TTL_MS)) logStopped();
      else if (!(await sendAccountEmail(email, builtInLoginEmail(), "built-in", randomUUID()))) await resetLimit(BUILT_IN_MAILS_KEY);
      return;
    }
    const user = await getAdminUserByEmail(email);
    if (!user?.active || user.invitedAt) return;
    const { link, row } = newLink(base, user.id, "reset");
    if (!(await addResetLink(row, MAX_FORGOT_MAILS))) { logStopped(); return; }
    await audit(user, "reset_link", { entity: ADMIN_USERS_ENTITY, entityId: user.id });
    const sent = await sendAccountEmail(user.email, resetEmail({ email: user.email, link, expiresAt: row.expiresAt }), "reset", mailKey(row.tokenHash));
    if (!sent) await deletePasswordLink(row.tokenHash);
  } catch (err) {
    // The error's text can quote the data it failed on.
    console.error(`[auth] forgot-password mail failed: ${(err as { code?: unknown })?.code ?? (err instanceof Error ? err.name : "unknown error")}`);
  }
}

/** Tells the owner of the account that its password was just changed. `unique`: see `sendAccountEmail`. */
export function mailPasswordChanged(email: string, unique: string): void {
  runAfterResponse(() => sendAccountEmail(email, passwordChangedEmail(email), "changed", unique));
}

const TOKEN_TRIES = 20;
const FORGOT_TRIES = 5;
const WINDOW_MS = 15 * 60 * 1000;

async function limit(key: string, tries: number): Promise<void> {
  if (await consume(key, tries, WINDOW_MS)) throw new HttpError(429, "Too many requests. Try again in 15 minutes.");
}
/** One count for checking a link and for using it. */
export const limitTokenTries = (req: NextRequest) => limit(`password-link:${clientIp(req)}`, TOKEN_TRIES);
export const limitForgotTries = (req: NextRequest) => limit(`forgot-password:${clientIp(req)}`, FORGOT_TRIES);
