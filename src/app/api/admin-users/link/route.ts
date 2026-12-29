import { NextResponse } from "next/server";
import { linkBase, sendLinkAs } from "@/lib/admin-users";
import { HttpError, needsLatestSchema, notFound, readJson, requireAdmin, requireCurrentPassword, requireId, withHandler } from "@/lib/api";
import { getBuiltInLoginState } from "@/lib/auth";
import { getAdminUserById } from "@/lib/db";

/**
 * N-24: POST { id, currentPassword } → LinkResult. Sends the user a set-password link: a new invite
 * while they have not joined, else a reset link. 409 when it could not help them sign in.
 */
export const POST = withHandler(needsLatestSchema(async (req) => {
  const admin = await requireAdmin();
  const body = await readJson(req);
  const user = await getAdminUserById(requireId(body));
  if (!user) throw notFound();
  await requireCurrentPassword(body, admin);
  if (!user.active) throw new HttpError(409, "Activate this user first");
  const builtIn = await getBuiltInLoginState();
  if (builtIn.enabled && user.email === builtIn.email) {
    throw new HttpError(409, "The built-in login uses this email, so a new password here would not work. Turn the built-in login off first.");
  }
  return NextResponse.json(await sendLinkAs(admin, user, linkBase(req)));
}));
