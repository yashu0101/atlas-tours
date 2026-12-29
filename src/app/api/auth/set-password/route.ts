import { NextResponse } from "next/server";
import { ADMIN_USERS_ENTITY, deadLink, limitTokenTries, mailKey, mailPasswordChanged, tokenHashFrom } from "@/lib/admin-users";
import { needsLatestSchema, newPassword, readJson, withHandler } from "@/lib/api";
import { audit } from "@/lib/audit";
import { hashPassword } from "@/lib/auth";
import { findPasswordLink, redeemPasswordLink } from "@/lib/db";
import { clientIp, loginFailuresKey, ownPasswordKey, resetLimit } from "@/lib/rate-limit";

/**
 * N-24: POST { token, password } → { success: true, email }. Uses the link up and ends every session
 * of that user; they sign in next (no automatic sign-in). A password that is not allowed is a 400 and
 * leaves the link alone; 410 as in /api/auth/password-link.
 */
export const POST = withHandler(needsLatestSchema(async (req) => {
  await limitTokenTries(req);
  const body = await readJson(req);
  const tokenHash = tokenHashFrom(body);
  // Checked first so a dead link costs no bcrypt; redeemPasswordLink decides.
  if (!(await findPasswordLink(tokenHash))) throw deadLink();
  const used = await redeemPasswordLink(tokenHash, await hashPassword(newPassword(body)));
  if (!used) throw deadLink();

  await resetLimit(loginFailuresKey(clientIp(req)));
  await resetLimit(ownPasswordKey(used.userId));
  await audit(used.email, used.kind === "invite" ? "invite_accepted" : "password_reset", { entity: ADMIN_USERS_ENTITY, entityId: used.userId });
  if (used.kind === "reset") mailPasswordChanged(used.email, mailKey(tokenHash));
  return NextResponse.json({ success: true, email: used.email });
}));
