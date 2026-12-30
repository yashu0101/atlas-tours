import { NextResponse } from "next/server";
import { deadLink, limitTokenTries, tokenHashFrom } from "@/lib/admin-users";
import { needsLatestSchema, readJson, withHandler } from "@/lib/api";
import { findPasswordLink } from "@/lib/db";

/**
 * N-24: POST { token } → PasswordLinkInfo, without using the link up. A POST so the token stays out
 * of URLs. 410 with one message whether it is unknown, used, expired or its user is inactive.
 */
export const POST = withHandler(needsLatestSchema(async (req) => {
  await limitTokenTries(req);
  const info = await findPasswordLink(tokenHashFrom(await readJson(req)));
  if (!info) throw deadLink();
  return NextResponse.json(info);
}));
