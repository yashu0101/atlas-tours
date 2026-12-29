import { NextResponse } from "next/server";
import { badRequest, HttpError, needsLatestSchema, notFound, readJson, requireAdmin, requireCurrentPassword, withHandler } from "@/lib/api";
import { audit } from "@/lib/audit";
import { getBuiltInLoginState } from "@/lib/auth";
import { getAdminUserByEmail, revokeAdminSessionsForUser, setBuiltInLoginTurnedOff } from "@/lib/db";
import { ENV_ADMIN_ID, type BuiltInLogin } from "@/lib/types";

/**
 * B-24: the built-in (server-settings) login, as shown on the Users tab. Admin-only.
 *
 * - GET → { email, enabled, forced, emailInUse }.
 * - PATCH { enabled, currentPassword } → the same. Turning it off needs a stored admin (proof
 *   that another login works) and ends the built-in sessions. It cannot be turned on while a
 *   stored admin has its email. 404 without a built-in login, 409 when the server forces it on.
 */

async function status(): Promise<BuiltInLogin> {
  const { email, enabled, forced } = await getBuiltInLoginState();
  return { email, enabled, forced, emailInUse: email !== null && (await getAdminUserByEmail(email)) !== null };
}

export const GET = withHandler(async () => {
  await requireAdmin();
  return NextResponse.json(await status());
});

export const PATCH = withHandler(needsLatestSchema(async (req) => {
  const admin = await requireAdmin();
  const body = await readJson(req);
  const { enabled } = body;
  if (typeof enabled !== "boolean") throw badRequest("enabled must be a boolean");
  const before = await status();
  if (before.email === null) throw notFound("The server settings provide no built-in login");
  if (!enabled && admin.userId === ENV_ADMIN_ID) throw badRequest("Sign in with an admin you added to turn off the built-in login");
  if (!enabled && before.forced) throw new HttpError(409, "The ADMIN_BUILTIN_LOGIN server setting keeps the built-in login on");
  await requireCurrentPassword(body, admin);
  if (enabled && before.emailInUse) throw new HttpError(409, `Delete the admin who uses ${before.email} first`);

  await setBuiltInLoginTurnedOff(!enabled);
  // After the write, so a session cannot slip in between while it is still on. Turning it on again
  // also ends any left over from while it was off (a forced spell, or a login in flight).
  if (!enabled || !before.enabled) await revokeAdminSessionsForUser(ENV_ADMIN_ID);
  await audit(admin, enabled ? "builtin_login_on" : "builtin_login_off");
  return NextResponse.json(await status());
}));
