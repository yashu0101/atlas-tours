import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addAdminSession, addAdminUser, addResetLink, deleteAdminUser, deletePasswordLinksForUser, findPasswordLink, getAdminSession,
  getAdminUserById, redeemPasswordLink, replacePasswordLinks, updateAdminUser,
} from "@/lib/db";
import type { AdminUser, PasswordLink } from "@/lib/types";

/** N-24: what a set-password link does in storage. Run against both backends (JSON and Postgres). */

const OLD_HASH = "$2b$12$" + "a".repeat(53);
const NEW_HASH = "$2b$12$" + "b".repeat(53);
const HOUR = 3600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

let n = 0;
const addUser = (over: Partial<AdminUser> = {}) =>
  addAdminUser({ email: `link${++n}@example.com`, name: "Asha", passwordHash: OLD_HASH, active: true, ...over });
const link = (userId: string, over: Partial<PasswordLink> = {}): PasswordLink =>
  ({ tokenHash: randomUUID(), userId, kind: "reset", createdAt: at(0), expiresAt: at(HOUR), ...over });
async function addSession(userId: string) {
  const id = randomUUID();
  await addAdminSession({ id, userId, email: "x@example.com", createdAt: at(0), expiresAt: at(HOUR) });
  return id;
}
const revoked = async (id: string) => Boolean((await getAdminSession(id))!.revokedAt);
const works = async (l: PasswordLink) => (await findPasswordLink(l.tokenHash)) !== null;

export function passwordLinkCases() {
  describe("set-password links in storage", () => {
    let user: AdminUser;
    beforeEach(async () => { user = await addUser(); });

    it("finds a live link with what the page shows, and nothing else about the user", async () => {
      const l = link(user.id);
      expect(await addResetLink(l, 3)).toBe(true);
      expect(await findPasswordLink(l.tokenHash)).toEqual({ kind: "reset", email: user.email, name: "Asha", expiresAt: l.expiresAt });
      expect(await findPasswordLink("unknown")).toBeNull();
    });

    it("two parallel uses of one link: exactly one works, and it does everything", async () => {
      const invited = await addUser({ invitedAt: at(-HOUR) });
      const l = link(invited.id, { kind: "invite" });
      expect(await replacePasswordLinks(l)).toMatchObject({ id: invited.id });
      const [mine, other] = [await addSession(invited.id), await addSession(user.id)];
      const bystander = link(user.id);
      await addResetLink(bystander, 3);

      const results = await Promise.all([redeemPasswordLink(l.tokenHash, NEW_HASH), redeemPasswordLink(l.tokenHash, NEW_HASH)]);
      expect(results.filter(Boolean)).toEqual([{ userId: invited.id, email: invited.email, kind: "invite" }]);

      const joined = (await getAdminUserById(invited.id))!;
      expect(joined).toMatchObject({ passwordHash: NEW_HASH, active: true });
      expect(joined.invitedAt).toBeUndefined();
      expect(await revoked(mine)).toBe(true);
      // Nobody else is touched.
      expect((await getAdminUserById(user.id))!.passwordHash).toBe(OLD_HASH);
      expect(await revoked(other)).toBe(false);
      expect(await works(bystander)).toBe(true);
    });

    it("using one link ends the user's other links", async () => {
      const [a, b] = [link(user.id), link(user.id)];
      await addResetLink(a, 3);
      await addResetLink(b, 3);
      const results = await Promise.all([redeemPasswordLink(a.tokenHash, NEW_HASH), redeemPasswordLink(b.tokenHash, NEW_HASH)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await works(a)).toBe(false);
      expect(await works(b)).toBe(false);
    });

    it("an expired link, or one of an inactive user, neither shows nor changes anything", async () => {
      const expired = link(user.id, { createdAt: at(-2 * HOUR), expiresAt: at(-1000) });
      await addResetLink(expired, 3);
      const sleeper = await addUser();
      const theirs = link(sleeper.id);
      await addResetLink(theirs, 3);
      await updateAdminUser(sleeper.id, { active: false });
      const session = await addSession(sleeper.id);

      for (const l of [expired, theirs, link(user.id)]) {
        expect(await works(l)).toBe(false);
        expect(await redeemPasswordLink(l.tokenHash, NEW_HASH)).toBeNull();
      }
      expect((await getAdminUserById(user.id))!.passwordHash).toBe(OLD_HASH);
      expect((await getAdminUserById(sleeper.id))!.passwordHash).toBe(OLD_HASH);
      expect(await revoked(session)).toBe(false);
    });

    it("a link sent by an admin replaces the older ones; an invite also restarts invitedAt", async () => {
      const [old, reset] = [link(user.id), link(user.id)];
      await addResetLink(old, 3);
      expect((await replacePasswordLinks(reset))!.invitedAt).toBeUndefined();
      expect(await works(old)).toBe(false);
      expect(await works(reset)).toBe(true);

      const invited = await addUser({ invitedAt: at(-100 * HOUR) });
      const invite = link(invited.id, { kind: "invite" });
      expect((await replacePasswordLinks(invite))!.invitedAt).toBe(invite.createdAt);
      expect((await getAdminUserById(invited.id))!.invitedAt).toBe(invite.createdAt);
    });

    it("stores no admin link for a user who is gone, inactive, or joined in the meantime", async () => {
      const sleeper = await addUser({ active: false });
      const kept = link(user.id);
      await addResetLink(kept, 3);
      for (const l of [link("no-such-user"), link(sleeper.id), link(user.id, { kind: "invite" })]) {
        expect(await replacePasswordLinks(l)).toBeNull();
        expect(await works(l)).toBe(false);
      }
      expect(await works(kept)).toBe(true);
      expect((await getAdminUserById(user.id))!.invitedAt).toBeUndefined();
    });

    it("forgot-password links live side by side up to the cap; expired ones do not count", async () => {
      const expired = link(user.id, { createdAt: at(-2 * HOUR), expiresAt: at(-1000) });
      await addResetLink(expired, 2);
      const [a, b, c] = [link(user.id), link(user.id), link(user.id)];
      expect(await addResetLink(a, 2)).toBe(true);
      expect(await addResetLink(b, 2)).toBe(true);
      expect(await addResetLink(c, 2)).toBe(false);
      expect([await works(a), await works(b), await works(c)]).toEqual([true, true, false]);

      const other = await addUser();
      expect(await addResetLink(link(other.id), 2)).toBe(true); // the cap is per user
    });

    it("stores no forgot-password link for someone inactive or never joined", async () => {
      for (const over of [{ active: false }, { invitedAt: at(0) }]) {
        const l = link((await addUser(over)).id);
        expect(await addResetLink(l, 3)).toBe(false);
        expect(await works(l)).toBe(false);
      }
    });

    it("deleting a user's links, or the user, ends them", async () => {
      const [a, b] = [link(user.id), link((await addUser()).id)];
      await addResetLink(a, 3);
      await addResetLink(b, 3);
      await deletePasswordLinksForUser(user.id);
      expect(await works(a)).toBe(false);
      expect(await works(b)).toBe(true);
      expect(await deleteAdminUser(b.userId)).toBe(true);
      expect(await redeemPasswordLink(b.tokenHash, NEW_HASH)).toBeNull();
    });
  });
}
