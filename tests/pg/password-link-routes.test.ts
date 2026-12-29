import "../helpers/no-upstash";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import type { LinkResult } from "@/lib/account-links";
import { hashPassword } from "@/lib/auth";
import { addAdminUser, addResetLink, getAdminUserById, getAuditLog } from "@/lib/db";
import * as users from "@/app/api/admin-users/route";
import * as linkRoute from "@/app/api/admin-users/link/route";
import * as login from "@/app/api/auth/login/route";
import * as me from "@/app/api/auth/me/route";
import * as forgot from "@/app/api/auth/forgot-password/route";
import * as check from "@/app/api/auth/password-link/route";
import * as setPassword from "@/app/api/auth/set-password/route";
import { setupPgDb } from "../helpers/pglite-sql";
import { uniqueIp } from "../helpers/temp-db";

// N-24 through the routes on Postgres (PGlite), including a database /api/seed has not updated yet.
const session = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "admin_session" && session.token ? { name, value: session.token } : undefined) }),
}));
const { afterMock } = vi.hoisted(() => ({ afterMock: vi.fn<(task: () => Promise<unknown>) => void>() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: afterMock }));

const pg = setupPgDb();
const ENV = { email: "admin@atlastours.com", password: "admin123" };
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a short sentence works";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  session.token = undefined;
  afterMock.mockReset();
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("NOTIFY_FROM", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); });
const emailOn = () => { vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("NOTIFY_FROM", "Atlas <a@example.com>"); };

const req = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": uniqueIp() },
  });
const tryLogin = (email: string, password: string) => login.POST(req("/api/auth/login", "POST", { email, password }));
async function signIn(email: string, password: string) {
  const res = await tryLogin(email, password);
  expect(res.status).toBe(200);
  session.token = (res as NextResponse).cookies.get("admin_session")!.value;
}
const save = (token: string, password = NEW_PASSWORD) => setPassword.POST(req("/api/auth/set-password", "POST", { token, password }));
const addAdmin = async (email: string) => addAdminUser({ email, name: "Asha", passwordHash: await hashPassword(PASSWORD), active: true });

describe("Postgres: invite and forgot password end to end", () => {
  it("an invited admin sets a password once, even with two parallel saves, and can then sign in", async () => {
    await signIn(ENV.email, ENV.password);
    const res = await users.POST(req("/api/admin-users", "POST", { email: "new@example.com", name: "New", currentPassword: ENV.password }));
    expect(res.status).toBe(200);
    const { user, link, emailSent } = (await res.json()) as LinkResult;
    expect(emailSent).toBe(false);
    expect((await getAdminUserById(user.id))!.invitedAt).toBe(user.invitedAt);
    const token = link!.split("#token=")[1];
    expect((await tryLogin("new@example.com", PASSWORD)).status).toBe(401);

    const statuses = (await Promise.all([save(token), save(token)])).map(r => r.status).sort();
    expect(statuses).toEqual([200, 410]);
    expect((await getAdminUserById(user.id))!.invitedAt).toBeUndefined();
    expect((await tryLogin("new@example.com", NEW_PASSWORD)).status).toBe(200);
    expect((await getAuditLog(50)).map(e => e.action)).toEqual(expect.arrayContaining(["invite", "invite_accepted"]));
  });

  it("forgot password mails a link that signs out the old sessions", async () => {
    emailOn();
    await addAdmin("a@example.com");
    await signIn("a@example.com", PASSWORD);
    expect((await forgot.POST(req("/api/auth/forgot-password", "POST", { email: "A@example.com" }))).status).toBe(200);
    await afterMock.mock.calls[0][0]();
    const { text } = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as { text: string };
    const token = /#token=([\w-]{43})/.exec(text)![1];
    expect(await (await check.POST(req("/api/auth/password-link", "POST", { token }))).json()).toMatchObject({ kind: "reset", email: "a@example.com" });
    expect((await me.GET()).status).toBe(200);
    expect((await save(token)).status).toBe(200);
    expect((await me.GET()).status).toBe(401);
    expect((await tryLogin("a@example.com", PASSWORD)).status).toBe(401);
  });
});

describe("Postgres: before /api/seed has applied v11", () => {
  const seedFirst = { error: "The database needs updating first: run POST /api/seed" };
  beforeEach(async () => {
    await pg.db.query("DROP TABLE admin_password_links");
    await pg.db.query("ALTER TABLE admin_users DROP COLUMN invited_at");
  });
  /** A stored admin as the code before v11 left it (addAdminUser needs the new column). */
  async function oldAdmin(email: string) {
    await pg.db.query("INSERT INTO admin_users (id,email,name,password_hash,created_at) VALUES ($1,$1,'Old',$2,now())", [email, await hashPassword(PASSWORD)]);
    return email;
  }

  it("signing in, the users list, own password, deactivating and deleting still work", async () => {
    const [id, other] = [await oldAdmin("old@example.com"), await oldAdmin("other@example.com")];
    await signIn("old@example.com", PASSWORD);
    const list = await users.GET(req("/api/admin-users", "GET"));
    expect(await list.json()).toMatchObject([{ id }, { id: other }]);
    const patch = (body: unknown) => users.PATCH(req("/api/admin-users", "PATCH", body));
    expect((await patch({ id, password: NEW_PASSWORD, currentPassword: PASSWORD })).status).toBe(200);
    expect((await patch({ id: other, active: false })).status).toBe(200);
    expect((await users.DELETE(req("/api/admin-users", "DELETE", { id: other }))).status).toBe(200);
    expect((await tryLogin("old@example.com", NEW_PASSWORD)).status).toBe(200);
    expect((await tryLogin(ENV.email, ENV.password)).status).toBe(200);
  });

  it("everything that needs a link says to run /api/seed, and changes nothing", async () => {
    emailOn();
    const id = await oldAdmin("old@example.com");
    await signIn(ENV.email, ENV.password);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const answers = [
      await users.POST(req("/api/admin-users", "POST", { email: "new@example.com", name: "New", currentPassword: ENV.password })),
      await linkRoute.POST(req("/api/admin-users/link", "POST", { id, currentPassword: ENV.password })),
      await forgot.POST(req("/api/auth/forgot-password", "POST", { email: "old@example.com" })),
      await check.POST(req("/api/auth/password-link", "POST", { token: "x" })),
      await save("x"),
    ];
    for (const res of answers) {
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual(seedFirst);
    }
    // The server log says so too: the owner may only hear "it does not work".
    expect(error.mock.calls.filter(([m]) => String(m).includes("POST /api/seed"))).toHaveLength(answers.length);
    expect((await pg.db.query("SELECT id FROM admin_users")).rows).toEqual([{ id }]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(afterMock).not.toHaveBeenCalled();
  });
});

describe("Postgres: a deleted admin", () => {
  it("cannot use a link that was already on its way", async () => {
    const user = await addAdmin("gone@example.com");
    const now = Date.now();
    await addResetLink({
      tokenHash: "h", userId: user.id, kind: "reset", createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
    }, 3);
    await signIn(ENV.email, ENV.password);
    expect((await users.DELETE(req("/api/admin-users", "DELETE", { id: user.id }))).status).toBe(200);
    expect((await pg.db.query("SELECT 1 FROM admin_password_links")).rows).toEqual([]);
  });
});
