import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { ADMIN_USERS_ENTITY as ENTITY, linkBase, mailPasswordChanged, sendLinkAs, toPublicAdminUser } from "@/lib/admin-users";
import {
  badRequest, HttpError, isEmail, needsLatestSchema, newPassword, notFound, readJson, requireAdmin, requireCurrentPassword, requireId, str,
  withHandler,
} from "@/lib/api";
import { getBuiltInLoginState, hashPassword } from "@/lib/auth";
import { audit } from "@/lib/audit";
import {
  addAdminUser, deleteAdminUser, deletePasswordLinksForUser, DuplicateEmailError, getAdminUserById, getAdminUsers, normalizeEmail,
  revokeAdminSessionsForUser, updateAdminUser,
} from "@/lib/db";
import type { AdminUser } from "@/lib/types";

/**
 * N-8 admin user management. Admin-only; every admin has the same permissions.
 * Same contract as the entity routes: bare entities, the id in the JSON body, `{ error }`.
 * Password hashes never leave the server: every response goes through `toPublicAdminUser`.
 * Nobody types another person's password (N-24): people set their own through a link.
 *
 * - GET: all users (oldest first).
 * - POST { email, name, currentPassword } → LinkResult: adds the user and sends them an invite (409 if
 *   the email is taken, including the built-in admin's while that login is on).
 * - PATCH { id, name?, active?, password?, currentPassword? } → the updated user. `password` is for
 *   your own account only and signs out your other sessions. Deactivating ends the user's sessions
 *   and links, and so does your own new password (except the current session).
 * - DELETE { id } → { success: true }; the user's sessions and links end.
 * An admin cannot deactivate or delete themselves (400).
 *
 * Adding an admin, changing your password and reactivating a user need the signed-in admin's own
 * `currentPassword` (B-21, B-23; see requireCurrentPassword). Renaming, deactivating and
 * deleting do not: they give nobody a way in.
 */

export const GET = withHandler(async () => {
  await requireAdmin();
  return NextResponse.json((await getAdminUsers()).map(toPublicAdminUser));
});

export const POST = withHandler(needsLatestSchema(async (req) => {
  const admin = await requireAdmin();
  const body = await readJson(req);
  const email = normalizeEmail(str(body, "email", 254, true));
  if (!isEmail(email)) throw badRequest("email must be a valid email address");
  const name = str(body, "name", 100, true);
  await requireCurrentPassword(body, admin);
  const builtIn = await getBuiltInLoginState();
  if (builtIn.enabled && email === builtIn.email) {
    throw new HttpError(409, "This email belongs to the built-in admin account. Turn the built-in login off first.");
  }
  let user: AdminUser;
  try {
    // A random password nobody knows: they cannot sign in before setting their own, and a try takes as long as any other.
    const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
    user = await addAdminUser({ email, name, passwordHash, active: true, invitedAt: new Date().toISOString() });
  } catch (err) {
    if (err instanceof DuplicateEmailError) throw new HttpError(409, err.message);
    throw err;
  }
  return NextResponse.json(await sendLinkAs(admin, user, linkBase(req), ["email", "name"]));
}));

export const PATCH = withHandler(async (req) => {
  const admin = await requireAdmin();
  const body = await readJson(req);
  const id = requireId(body);
  const updates: Partial<Pick<AdminUser, "name" | "active" | "passwordHash">> = {};
  if (body.name !== undefined) updates.name = str(body, "name", 100, true);
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") throw badRequest("active must be a boolean");
    updates.active = body.active;
  }
  const self = id === admin.userId;
  if (body.password !== undefined && !self) throw badRequest("You can only change your own password. Send them a reset link instead.");
  const password = body.password !== undefined ? newPassword(body) : undefined;
  if (updates.name === undefined && updates.active === undefined && password === undefined) {
    throw badRequest("Provide name, active and/or password");
  }
  if (self && updates.active === false) throw badRequest("You cannot deactivate your own account");
  const target = await getAdminUserById(id);
  if (!target) throw notFound();
  const reactivates = updates.active === true && !target.active;
  if (password !== undefined || reactivates) await requireCurrentPassword(body, admin);
  if (password !== undefined) updates.passwordHash = await hashPassword(password);

  const updated = await updateAdminUser(id, updates);
  if (!updated) throw notFound();
  // After the write, so a session or a link cannot slip in between with the old password/state.
  if (updates.active === false || password !== undefined) {
    await revokeAdminSessionsForUser(id, self ? admin.sessionId : undefined);
    await deletePasswordLinksForUser(id);
  }

  const fields = Object.keys(updates).filter(k => k !== "passwordHash");
  if (fields.length) await audit(admin, "update", { entity: ENTITY, entityId: id, fields });
  if (password !== undefined) {
    await audit(admin, "password_change", { entity: ENTITY, entityId: id });
    mailPasswordChanged(updated.email, `${id}-${Date.now()}`);
  }
  return NextResponse.json(toPublicAdminUser(updated));
});

export const DELETE = withHandler(async (req) => {
  const admin = await requireAdmin();
  const id = requireId(await readJson(req));
  if (id === admin.userId) throw badRequest("You cannot delete your own account");
  if (!(await deleteAdminUser(id))) throw notFound();
  await revokeAdminSessionsForUser(id);
  await audit(admin, "delete", { entity: ENTITY, entityId: id });
  return NextResponse.json({ success: true });
});
