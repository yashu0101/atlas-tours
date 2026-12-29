import "../helpers/no-upstash";
import fs from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { uniqueIp, useTempDb } from "../helpers/temp-db";
import type { LinkResult } from "@/lib/account-links";
import type { AdminDB, BuiltInLogin } from "@/lib/types";

// B-24: the owner can turn the built-in (server-settings) login off. Own file and temp DB,
// because the other admin tests all sign in with that login.
const session = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "admin_session" && session.token ? { name, value: session.token } : undefined),
  }),
}));

let temp: ReturnType<typeof useTempDb>;
let store: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let login: typeof import("@/app/api/auth/login/route");
let me: typeof import("@/app/api/auth/me/route");
let users: typeof import("@/app/api/admin-users/route");
let setPassword: typeof import("@/app/api/auth/set-password/route");
let builtInRoute: typeof import("@/app/api/admin-users/built-in/route");

const ENV_EMAIL = "admin@atlastours.com";
const ENV_PASSWORD = "admin123";
const PASSWORD = "correct horse battery";

beforeAll(async () => {
  temp = useTempDb();
  [store, auth, login, me, users, builtInRoute, setPassword] = await Promise.all([
    import("@/lib/db"), import("@/lib/auth"), import("@/app/api/auth/login/route"), import("@/app/api/auth/me/route"),
    import("@/app/api/admin-users/route"), import("@/app/api/admin-users/built-in/route"), import("@/app/api/auth/set-password/route"),
  ]);
});
afterAll(() => temp.cleanup());

const adminFile = () => temp.file.replace(/\.json$/, ".admin.json");
const readAdmin = (): AdminDB => JSON.parse(fs.readFileSync(adminFile(), "utf-8"));

// Every test starts with no added admins, no sessions and the built-in login on.
beforeEach(() => {
  session.token = undefined;
  fs.rmSync(adminFile(), { force: true });
});
afterEach(() => { vi.stubEnv("ADMIN_BUILTIN_LOGIN", ""); });

const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": uniqueIp() },
  });

const tryLogin = (email: string, password: string) => login.POST(req("/api/auth/login", "POST", { email, password }));
const loginStatus = async (email: string, password: string) => (await tryLogin(email, password)).status;
async function signIn(email: string, password: string): Promise<string> {
  const res = await tryLogin(email, password);
  expect(res.status).toBe(200);
  return (res as NextResponse).cookies.get("admin_session")!.value;
}
async function as<T>(token: string, fn: () => Promise<T>): Promise<T> {
  session.token = token;
  try { return await fn(); } finally { session.token = undefined; }
}
/** GET /api/auth/me: 200 while the session is valid. */
const meStatus = async (token: string) => (await as(token, () => me.GET())).status;

let n = 0;
async function addStoredAdmin(email = `owner${++n}@example.com`) {
  return store.addAdminUser({ email, name: "Owner", passwordHash: await auth.hashPassword(PASSWORD), active: true });
}

describe("built-in login turned off: signing in", () => {
  it("refuses the built-in login and ends its open sessions while an added admin can sign in", async () => {
    const owner = await addStoredAdmin();
    const builtIn = await signIn(ENV_EMAIL, ENV_PASSWORD);
    await store.setBuiltInLoginTurnedOff(true);

    expect(await meStatus(builtIn)).toBe(401);
    expect(await loginStatus(ENV_EMAIL, ENV_PASSWORD)).toBe(401);
    expect(await loginStatus(owner.email, PASSWORD)).toBe(200);
    // Writing sessions and audit entries keeps the choice.
    expect(readAdmin().settings).toEqual({ builtInLogin: "off" });
  });

  it("comes back, and is stored as on again, when no active added admin is left", async () => {
    const owner = await addStoredAdmin();
    await store.setBuiltInLoginTurnedOff(true);
    await store.updateAdminUser(owner.id, { active: false });

    const token = await signIn(ENV_EMAIL, ENV_PASSWORD);
    expect(await meStatus(token)).toBe(200);
    expect(await store.isBuiltInLoginTurnedOff()).toBe(false);
    expect(readAdmin().auditLog.map(e => e.action)).toContain("builtin_login_on");
  });

  it("ADMIN_BUILTIN_LOGIN=on keeps it working without forgetting the choice; other values are ignored", async () => {
    await addStoredAdmin();
    await store.setBuiltInLoginTurnedOff(true);

    vi.stubEnv("ADMIN_BUILTIN_LOGIN", " On ");
    expect(await loginStatus(ENV_EMAIL, ENV_PASSWORD)).toBe(200);
    expect(await store.isBuiltInLoginTurnedOff()).toBe(true);

    vi.stubEnv("ADMIN_BUILTIN_LOGIN", "yes");
    expect(await loginStatus(ENV_EMAIL, ENV_PASSWORD)).toBe(401);
  });
});

const status = (token: string) => as(token, () => builtInRoute.GET(req("/api/admin-users/built-in")));
const turn = (token: string, body: Record<string, unknown>) =>
  as(token, () => builtInRoute.PATCH(req("/api/admin-users/built-in", "PATCH", body)));
const addUser = (token: string, email: string, currentPassword: string) =>
  as(token, () => users.POST(req("/api/admin-users", "POST", { email, name: "Replacement", currentPassword })));
const acceptInvite = (link: string, password: string) =>
  setPassword.POST(req("/api/auth/set-password", "POST", { token: link.split("#token=")[1], password }));
const removeUser = (token: string, id: string) => as(token, () => users.DELETE(req("/api/admin-users", "DELETE", { id })));

describe("/api/admin-users/built-in", () => {
  it("is admin-only", async () => {
    expect((await builtInRoute.GET(req("/api/admin-users/built-in"))).status).toBe(401);
    expect((await builtInRoute.PATCH(req("/api/admin-users/built-in", "PATCH", { enabled: false }))).status).toBe(401);
  });

  it("reports the built-in login, and it cannot turn itself off", async () => {
    const token = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const fresh: BuiltInLogin = { email: ENV_EMAIL, enabled: true, forced: false, emailInUse: false };
    expect(await (await status(token)).json()).toEqual(fresh);

    const res = await turn(token, { enabled: false, currentPassword: ENV_PASSWORD });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Sign in with an admin you added to turn off the built-in login");
    expect(await (await status(token)).json()).toEqual(fresh);
    expect((await turn(token, { enabled: "no" })).status).toBe(400);
  });

  it("is turned off by an added admin with their password, ending the built-in sessions", async () => {
    const owner = await addStoredAdmin();
    const builtIn = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const token = await signIn(owner.email, PASSWORD);

    expect((await turn(token, { enabled: false })).status).toBe(400);
    expect((await turn(token, { enabled: false, currentPassword: "not my password" })).status).toBe(400);
    expect(await meStatus(builtIn)).toBe(200);

    const res = await turn(token, { enabled: false, currentPassword: PASSWORD });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: ENV_EMAIL, enabled: false, forced: false, emailInUse: false });
    expect(await meStatus(builtIn)).toBe(401);
    expect(readAdmin().adminSessions.filter(s => s.userId === "env").every(s => s.revokedAt)).toBe(true);
    expect(readAdmin().auditLog.at(-1)).toMatchObject({ action: "builtin_login_off", actorEmail: owner.email, details: [] });
  });

  it("frees the email for an ordinary admin, and cannot come back while that admin exists", async () => {
    const owner = await addStoredAdmin();
    const builtIn = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const token = await signIn(owner.email, PASSWORD);
    expect((await addUser(token, ENV_EMAIL, PASSWORD)).status).toBe(409); // still the built-in's
    expect((await turn(token, { enabled: false, currentPassword: PASSWORD })).status).toBe(200);

    const added = await addUser(token, " Admin@AtlasTours.com ", PASSWORD);
    expect(added.status).toBe(200);
    const { user: replacement, link } = (await added.json()) as LinkResult;
    expect(replacement.email).toBe(ENV_EMAIL);
    expect((await acceptInvite(link!, "a brand new password")).status).toBe(200);
    expect(await loginStatus(ENV_EMAIL, "a brand new password")).toBe(200);
    expect(await loginStatus(ENV_EMAIL, ENV_PASSWORD)).toBe(401);
    expect(await (await status(token)).json()).toMatchObject({ enabled: false, emailInUse: true });

    const refused = await turn(token, { enabled: true, currentPassword: PASSWORD });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe(`Delete the admin who uses ${ENV_EMAIL} first`);

    expect((await removeUser(token, replacement.id)).status).toBe(200);
    const on = await turn(token, { enabled: true, currentPassword: PASSWORD });
    expect(await on.json()).toEqual({ email: ENV_EMAIL, enabled: true, forced: false, emailInUse: false });
    expect(readAdmin().auditLog.at(-1)).toMatchObject({ action: "builtin_login_on", actorEmail: owner.email });
    expect(await loginStatus(ENV_EMAIL, ENV_PASSWORD)).toBe(200);
    expect(await meStatus(builtIn)).toBe(401); // the old session stays dead
  });

  it("ends built-in sessions when turned on too, so one from a forced spell does not come back", async () => {
    const owner = await addStoredAdmin();
    const token = await signIn(owner.email, PASSWORD);
    expect((await turn(token, { enabled: false, currentPassword: PASSWORD })).status).toBe(200);
    vi.stubEnv("ADMIN_BUILTIN_LOGIN", "on");
    const forced = await signIn(ENV_EMAIL, ENV_PASSWORD);
    vi.stubEnv("ADMIN_BUILTIN_LOGIN", "");
    expect(await meStatus(forced)).toBe(401);

    expect((await turn(token, { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
    expect(await meStatus(forced)).toBe(401);
    expect(await meStatus(token)).toBe(200); // the admin doing the switching stays signed in
  });

  it("cannot be turned off while the server setting forces it on", async () => {
    const owner = await addStoredAdmin();
    const token = await signIn(owner.email, PASSWORD);
    vi.stubEnv("ADMIN_BUILTIN_LOGIN", "on");
    expect(await (await status(token)).json()).toMatchObject({ enabled: true, forced: true });
    const res = await turn(token, { enabled: false, currentPassword: PASSWORD });
    expect(res.status).toBe(409);
    expect(await store.isBuiltInLoginTurnedOff()).toBe(false);
  });

  it("has nothing to turn on once the server settings no longer provide it", async () => {
    const owner = await addStoredAdmin();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("ADMIN_EMAIL", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD_HASH", "");
    try {
      const token = await signIn(owner.email, PASSWORD);
      expect(await (await status(token)).json()).toEqual({ email: null, enabled: false, forced: false, emailInUse: false });
      expect((await turn(token, { enabled: true, currentPassword: PASSWORD })).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
