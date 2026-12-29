import { describe, expect, it } from "vitest";
import {
  addAdminUser, addResetLink, deleteAdminUser, deletePasswordLinksForUser, findPasswordLink, getAdminUserById, getAdminUsers, updateAdminUser,
} from "@/lib/db";
import { setupPgDb } from "../helpers/pglite-sql";
import { passwordLinkCases } from "../unit/password-link-cases";

// N-24 on the Postgres path (PGlite).
const pg = setupPgDb();

passwordLinkCases();

const HASH = "$2b$12$" + "a".repeat(53);
const undoV11 = async () => {
  await pg.db.query("DROP TABLE admin_password_links");
  await pg.db.query("ALTER TABLE admin_users DROP COLUMN invited_at");
};

describe("Postgres: set-password links", () => {
  it("deletes the link rows with their user and accepts only the two kinds", async () => {
    const u = await addAdminUser({ email: "fk@example.com", name: "F", passwordHash: HASH, active: true });
    const row = { tokenHash: "h1", userId: u.id, kind: "reset" as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
    await addResetLink(row, 3);
    await expect(pg.db.query("INSERT INTO admin_password_links VALUES ('h2', $1, 'magic', now(), now() + interval '1 hour')", [u.id]))
      .rejects.toThrow(/admin_password_links_kind_valid/);
    await deleteAdminUser(u.id);
    expect((await pg.db.query("SELECT 1 FROM admin_password_links")).rows).toEqual([]);
  });

  it("before v11: users can still be read, changed and deleted; links and new users report the missing schema", async () => {
    const u = await addAdminUser({ email: "early@example.com", name: "E", passwordHash: HASH, active: true });
    await undoV11();
    expect((await getAdminUsers())[0]).toMatchObject({ id: u.id, invitedAt: undefined });
    expect(await updateAdminUser(u.id, { active: false })).toMatchObject({ active: false });
    await expect(deletePasswordLinksForUser(u.id)).resolves.toBeUndefined();
    await expect(findPasswordLink("x")).rejects.toMatchObject({ code: "42P01" });
    await expect(addAdminUser({ email: "new@example.com", name: "N", passwordHash: HASH, active: true })).rejects.toMatchObject({ code: "42703" });
    expect(await deleteAdminUser(u.id)).toBe(true);
    expect(await getAdminUserById(u.id)).toBeNull();
  });
});
