import fs from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { addAdminUser, addAuditEntry, addResetLink } from "@/lib/db";
import { useTempDb } from "../helpers/temp-db";
import { passwordLinkCases } from "./password-link-cases";

let temp: ReturnType<typeof useTempDb>;
beforeAll(() => { temp = useTempDb(); });
afterAll(() => temp.cleanup());

passwordLinkCases();

it("JSON: other writes to the admin file keep the links, and deleting the user drops the row", async () => {
  const { deleteAdminUser } = await import("@/lib/db");
  const readLinks = () => JSON.parse(fs.readFileSync(temp.file.replace(/\.json$/, ".admin.json"), "utf-8")).passwordLinks as { userId: string }[];
  const user = await addAdminUser({ email: "kept@example.com", name: "K", passwordHash: "x", active: true });
  await addResetLink({
    tokenHash: "kept", userId: user.id, kind: "reset", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }, 3);
  await addAuditEntry({ actorEmail: "a@example.com", action: "login", details: [] });
  expect(readLinks().some(l => l.userId === user.id)).toBe(true);
  await deleteAdminUser(user.id);
  expect(readLinks().some(l => l.userId === user.id)).toBe(false);
});
