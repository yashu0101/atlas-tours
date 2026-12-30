import { NextResponse } from "next/server";
import { EMAIL_OFF } from "@/lib/account-links";
import { limitForgotTries, linkBase, sendForgotPasswordMail } from "@/lib/admin-users";
import { badRequest, HttpError, isEmail, needsLatestSchema, readJson, str, withHandler } from "@/lib/api";
import { findPasswordLink, normalizeEmail } from "@/lib/db";
import { notifyConfig, runAfterResponse } from "@/lib/notify";

/**
 * N-24: POST { email } → { success: true } for every address, whether or not it is an admin's. The
 * lookup and the mail come after the response (see sendForgotPasswordMail). 503 while email is off.
 */
export const POST = withHandler(needsLatestSchema(async (req) => {
  if (!notifyConfig()) throw new HttpError(503, EMAIL_OFF);
  await limitForgotTries(req);
  const email = normalizeEmail(str(await readJson(req), "email", 254, true));
  if (!isEmail(email)) throw badRequest("email must be a valid email address");
  // The same query for everyone: fails here, not unseen after the response, while the table is missing.
  await findPasswordLink("");
  const base = linkBase(req);
  runAfterResponse(() => sendForgotPasswordMail(email, base));
  return NextResponse.json({ success: true });
}));
