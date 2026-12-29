import "../helpers/no-upstash";
import fs from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { uniqueIp, useTempDb } from "../helpers/temp-db";
import type { LinkResult, PasswordLinkInfo } from "@/lib/account-links";
import type { AdminDB, AdminUser } from "@/lib/types";

// N-24: invites, reset links and forgot password on the JSON backend. Every test starts with an
// empty admin file. `after()` tasks are collected so a test can look before and after they run.
const session = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "admin_session" && session.token ? { name, value: session.token } : undefined),
  }),
}));
const { afterMock } = vi.hoisted(() => ({ afterMock: vi.fn<(task: () => Promise<unknown>) => void>() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: afterMock }));

let temp: ReturnType<typeof useTempDb>;
let store: typeof import("@/lib/db");
let login: typeof import("@/app/api/auth/login/route");
let me: typeof import("@/app/api/auth/me/route");
let users: typeof import("@/app/api/admin-users/route");
let linkRoute: typeof import("@/app/api/admin-users/link/route");
let forgot: typeof import("@/app/api/auth/forgot-password/route");
let check: typeof import("@/app/api/auth/password-link/route");
let setPassword: typeof import("@/app/api/auth/set-password/route");
let ownerHash: string;

const ENV_EMAIL = "admin@atlastours.com";
const ENV_PASSWORD = "admin123";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a short sentence works";
const DEAD = "This link no longer works";

beforeAll(async () => {
  temp = useTempDb();
  let auth: typeof import("@/lib/auth");
  [store, auth, login, me, users, linkRoute, forgot, check, setPassword] = await Promise.all([
    import("@/lib/db"), import("@/lib/auth"), import("@/app/api/auth/login/route"), import("@/app/api/auth/me/route"),
    import("@/app/api/admin-users/route"), import("@/app/api/admin-users/link/route"), import("@/app/api/auth/forgot-password/route"),
    import("@/app/api/auth/password-link/route"), import("@/app/api/auth/set-password/route"),
  ]);
  ownerHash = await auth.hashPassword(PASSWORD);
});
afterAll(() => temp.cleanup());

const adminFile = () => temp.file.replace(/\.json$/, ".admin.json");
const readAdmin = (): AdminDB => JSON.parse(fs.readFileSync(adminFile(), "utf-8"));
function editAdmin(change: (db: AdminDB) => void) {
  const db = readAdmin();
  change(db);
  fs.writeFileSync(adminFile(), JSON.stringify(db));
}
const auditOf = (action: string) => readAdmin().auditLog.filter(e => e.action === action);

type Mail = { to: string[]; subject: string; html: string; text: string };
let fetchMock: ReturnType<typeof vi.fn>;
const mails = (): Mail[] => fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
function emailOn() {
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("NOTIFY_FROM", "Atlas Tours <bookings@example.com>");
}
async function runAfter() {
  const tasks = afterMock.mock.calls.map(([task]) => task);
  afterMock.mockClear();
  for (const task of tasks) await task();
}

beforeEach(() => {
  session.token = undefined;
  fs.rmSync(adminFile(), { force: true });
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
  afterMock.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const post = (url: string, body: unknown, ip = uniqueIp(), origin = "http://localhost") =>
  new NextRequest(`${origin}${url}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": ip },
  });
const signInFrom = (email: string, password: string, ip = uniqueIp()) => login.POST(post("/api/auth/login", { email, password }, ip));
async function signIn(email: string, password: string): Promise<string> {
  const res = await signInFrom(email, password);
  expect(res.status).toBe(200);
  return (res as NextResponse).cookies.get("admin_session")!.value;
}
async function as<T>(token: string, fn: () => Promise<T>): Promise<T> {
  session.token = token;
  try { return await fn(); } finally { session.token = undefined; }
}
const meStatus = async (token: string) => (await as(token, () => me.GET())).status;
const addAdmin = (email: string, over: Partial<AdminUser> = {}) =>
  store.addAdminUser({ email, name: "Asha Verma", passwordHash: ownerHash, active: true, ...over });

const add = (token: string, body: Record<string, unknown>) =>
  as(token, () => users.POST(post("/api/admin-users", { name: "New Person", currentPassword: ENV_PASSWORD, ...body })));
const sendLink = (token: string, body: Record<string, unknown>) =>
  as(token, () => linkRoute.POST(post("/api/admin-users/link", { currentPassword: ENV_PASSWORD, ...body })));
const patch = (token: string, body: Record<string, unknown>) =>
  as(token, () => users.PATCH(new NextRequest("http://localhost/api/admin-users", { method: "PATCH", body: JSON.stringify(body) })));
const tokenIn = (text: string | undefined) => {
  const token = /\/set-password#token=([\w-]+)/.exec(text ?? "")?.[1];
  expect(token).toMatch(/^[\w-]{43}$/);
  return token!;
};
const checkToken = (token: unknown, ip?: string) => check.POST(post("/api/auth/password-link", { token }, ip));
const save = (token: unknown, password: unknown = NEW_PASSWORD, ip?: string) => setPassword.POST(post("/api/auth/set-password", { token, password }, ip));
async function expectDead(res: Response) {
  expect(res.status).toBe(410);
  expect(await res.json()).toEqual({ error: DEAD });
}
/** An invited user and their token, through the API with email off. */
async function invite(envToken: string, email = "new@example.com") {
  const res = await add(envToken, { email });
  expect(res.status).toBe(200);
  const result = (await res.json()) as LinkResult;
  return { result, token: tokenIn(result.link) };
}

describe("POST /api/admin-users: inviting an admin", () => {
  it("returns the link once when email is off; no password is accepted or stored", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const before = Date.now();
    const res = await add(envToken, { email: " New@Example.com ", password: PASSWORD });
    expect(res.status).toBe(200);
    const text = await res.text();
    const result = JSON.parse(text) as LinkResult;
    expect(result).toEqual({
      user: { id: expect.any(String), email: "new@example.com", name: "New Person", active: true, createdAt: expect.any(String), invitedAt: expect.any(String) },
      kind: "invite", emailSent: false, expiresAt: expect.any(String), link: expect.stringMatching(/^http:\/\/localhost\/set-password#token=/),
    });
    expect(text).not.toMatch(/passwordHash|\$2[aby]\$/);
    const lifetime = Date.parse(result.expiresAt) - before;
    expect(lifetime).toBeGreaterThan(71.9 * 3600_000);
    expect(lifetime).toBeLessThan(72.1 * 3600_000);

    // The password in the body was ignored, and nothing else lets them in yet.
    expect((await signInFrom("new@example.com", PASSWORD)).status).toBe(401);
    expect(readAdmin().adminUsers[0].passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(auditOf("invite")).toMatchObject([{ actorEmail: ENV_EMAIL, entity: "admin_users", entityId: result.user.id, details: ["email", "name"] }]);
    expect(auditOf("create")).toEqual([]);
    expect(fs.readFileSync(adminFile(), "utf-8")).not.toContain(tokenIn(result.link));
  });

  it("emails the link and then keeps it out of the response", async () => {
    emailOn();
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const result = (await (await add(envToken, { email: "new@example.com" })).json()) as LinkResult;
    expect(result).toMatchObject({ kind: "invite", emailSent: true });
    expect(result).not.toHaveProperty("link");
    expect(mails()).toHaveLength(1);
    expect(mails()[0].to).toEqual(["new@example.com"]);
    expect(mails()[0].text).toContain("You have been added as an admin");
    expect(await (await checkToken(tokenIn(mails()[0].text))).json()).toEqual({
      kind: "invite", email: "new@example.com", name: "New Person", expiresAt: result.expiresAt,
    } satisfies PasswordLinkInfo);

    // An added admin is named as the inviter.
    await addAdmin("owner@example.com");
    const owner = await signIn("owner@example.com", PASSWORD);
    await add(owner, { email: "second@example.com", currentPassword: PASSWORD });
    expect(mails()[1].text).toContain("Asha Verma has added you as an admin");
  });

  it("keeps the user and returns the link when the email fails, logging neither", async () => {
    emailOn();
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ name: "validation_error", message: "new@example.com" }), { status: 422 }));
    const { result, token } = await invite(envToken);
    expect(result.emailSent).toBe(false);
    expect(readAdmin().adminUsers).toHaveLength(1);
    const logged = error.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("account/invite");
    expect(logged).not.toContain(token);
    expect(logged).not.toContain("new@example.com");
  });

  it("asks for your own password before it says whether an email is taken", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    await addAdmin("taken@example.com");
    for (const email of ["Taken@example.com", ENV_EMAIL]) {
      const wrong = await add(envToken, { email, currentPassword: "not my password" });
      expect([wrong.status, (await wrong.json()).error]).toEqual([400, "Your current password is incorrect"]);
      expect((await add(envToken, { email })).status).toBe(409);
    }
    expect(readAdmin().passwordLinks).toEqual([]);
  });
});

describe("POST /api/admin-users/link", () => {
  it("is admin-only and validates", async () => {
    expect((await linkRoute.POST(post("/api/admin-users/link", { id: "x", currentPassword: ENV_PASSWORD }))).status).toBe(401);
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const user = await addAdmin("a@example.com");
    expect((await sendLink(envToken, {})).status).toBe(400);
    expect((await sendLink(envToken, { id: "no-such-user" })).status).toBe(404);
    for (const currentPassword of [undefined, "not my password"]) expect((await sendLink(envToken, { id: user.id, currentPassword })).status).toBe(400);
    expect(readAdmin().passwordLinks).toEqual([]);
  });

  it("sends a new invite to someone who never joined; the older link dies", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const first = await invite(envToken);
    const longAgo = "2026-01-01T00:00:00.000Z";
    editAdmin(db => { db.adminUsers[0].invitedAt = longAgo; });
    const res = await sendLink(envToken, { id: first.result.user.id });
    expect(res.status).toBe(200);
    const again = (await res.json()) as LinkResult;
    expect(again).toMatchObject({ kind: "invite", emailSent: false, user: { id: first.result.user.id } });
    expect(Date.parse(again.user.invitedAt!)).toBeGreaterThan(Date.parse(longAgo));
    await expectDead(await checkToken(first.token));
    expect((await checkToken(tokenIn(again.link))).status).toBe(200);
    expect(auditOf("invite")).toHaveLength(2);
  });

  it("sends a reset link that works for an hour to someone who has joined", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const user = await addAdmin("a@example.com");
    const result = (await (await sendLink(envToken, { id: user.id })).json()) as LinkResult;
    expect(result.kind).toBe("reset");
    expect(result.user.invitedAt).toBeUndefined();
    const lifetime = Date.parse(result.expiresAt) - Date.now();
    expect(lifetime).toBeGreaterThan(59 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(60 * 60_000);
    expect(auditOf("reset_link")).toMatchObject([{ actorEmail: ENV_EMAIL, entity: "admin_users", entityId: user.id, details: [] }]);
    // Until it is used, the old password still works.
    expect((await signInFrom(user.email, PASSWORD)).status).toBe(200);
  });

  it("refuses an inactive user and an email the built-in login owns, after the password check", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const sleeper = await addAdmin("sleeper@example.com", { active: false });
    const shadowed = await addAdmin(ENV_EMAIL);
    for (const { id } of [sleeper, shadowed]) {
      expect((await sendLink(envToken, { id, currentPassword: "not my password" })).status).toBe(400);
      expect((await sendLink(envToken, { id })).status).toBe(409);
    }
    // Once the built-in login is off, that address is an ordinary admin.
    await store.setBuiltInLoginTurnedOff(true);
    const owner = await signIn(ENV_EMAIL, PASSWORD);
    expect((await sendLink(owner, { id: shadowed.id, currentPassword: PASSWORD })).status).toBe(200);
  });

  it("uses the site address in production, never the Host header", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("ADMIN_EMAIL", ENV_EMAIL);
    vi.stubEnv("ADMIN_PASSWORD", ENV_PASSWORD);
    vi.spyOn(console, "error").mockImplementation(() => {}); // "JSON backend in production"
    const { SITE_URL } = await import("@/lib/seo");
    const user = await addAdmin("a@example.com");
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const res = await as(envToken, () =>
      linkRoute.POST(post("/api/admin-users/link", { id: user.id, currentPassword: ENV_PASSWORD }, uniqueIp(), "https://evil.example")));
    expect(((await res.json()) as LinkResult).link).toMatch(new RegExp(`^${SITE_URL}/set-password#token=`));
  });
});

describe("POST /api/auth/password-link and /set-password", () => {
  it("accepting an invite: they choose the password, can sign in, and the link is used up", async () => {
    emailOn();
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const { user } = (await (await add(envToken, { email: "new@example.com" })).json()) as LinkResult;
    const token = tokenIn(mails()[0].text);

    const res = await save(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, email: "new@example.com" });
    expect((res as NextResponse).cookies.get("admin_session")).toBeUndefined(); // no automatic sign-in
    expect(auditOf("invite_accepted")).toMatchObject([{ actorEmail: "new@example.com", entityId: user.id, details: [] }]);
    expect((await signInFrom("new@example.com", NEW_PASSWORD)).status).toBe(200);
    expect(readAdmin().adminUsers[0]).not.toHaveProperty("invitedAt");

    await expectDead(await save(token, "another good password"));
    await expectDead(await checkToken(token));
    await runAfter();
    expect(mails()).toHaveLength(1); // no "password changed" mail for a first password
  });

  it("a reset ends every session, is audited as the account, and is confirmed by email", async () => {
    const user = await addAdmin("a@example.com");
    const [envToken, laptop] = [await signIn(ENV_EMAIL, ENV_PASSWORD), await signIn(user.email, PASSWORD)];
    const token = tokenIn(((await (await sendLink(envToken, { id: user.id })).json()) as LinkResult).link);
    emailOn();
    expect((await save(token)).status).toBe(200);
    expect(await meStatus(laptop)).toBe(401);
    expect(await meStatus(envToken)).toBe(200);
    expect((await signInFrom(user.email, PASSWORD)).status).toBe(401);
    expect((await signInFrom(user.email, NEW_PASSWORD)).status).toBe(200);
    expect(auditOf("password_reset")).toMatchObject([{ actorEmail: user.email, entity: "admin_users", entityId: user.id, details: [] }]);
    expect(mails()).toEqual([]);
    await runAfter();
    expect(mails()).toMatchObject([{ to: [user.email], subject: "Your admin password was changed" }]);
  });

  // The password check takes about 0.2 s, so a sign-in can start before the change and finish after it.
  it.each([
    ["a reset", async (id: string) => { await store.updateAdminUser(id, { passwordHash: "changed" }); await store.revokeAdminSessionsForUser(id); }],
    ["a deactivation", async (id: string) => { await store.updateAdminUser(id, { active: false }); await store.revokeAdminSessionsForUser(id); }],
  ])("a sign-in that overlaps %s is refused and leaves no session", async (_what, change) => {
    const user = await addAdmin("a@example.com");
    const reads = vi.spyOn(fs, "readFileSync");
    const signingIn = signInFrom(user.email, PASSWORD);
    await vi.waitFor(() => expect(reads.mock.calls.some(([file]) => file === adminFile())).toBe(true), { interval: 1 });
    reads.mockRestore();
    await change(user.id);
    const res = await signingIn;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid credentials" });
    expect(readAdmin().adminSessions.filter(s => s.userId === user.id && !s.revokedAt)).toEqual([]);
    expect(auditOf("login")).toEqual([]);
    expect(auditOf("login_failed")).toHaveLength(1);
  });

  it("a reset also ends the lockout after wrong tries at your own password", async () => {
    const user = await addAdmin("a@example.com");
    const token = await signIn(user.email, PASSWORD);
    const rename = (currentPassword: string, password = "yet another password") => patch(token, { id: user.id, password, currentPassword });
    for (let i = 0; i < 5; i++) expect((await rename("wrong")).status).toBe(400);
    expect((await rename(PASSWORD)).status).toBe(429);
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    expect((await save(tokenIn(((await (await sendLink(envToken, { id: user.id })).json()) as LinkResult).link))).status).toBe(200);
    const again = await signIn(user.email, NEW_PASSWORD);
    expect((await patch(again, { id: user.id, password: PASSWORD, currentPassword: NEW_PASSWORD })).status).toBe(200);
  });

  it("two parallel saves give one success", async () => {
    const { token } = await invite(await signIn(ENV_EMAIL, ENV_PASSWORD));
    const statuses = (await Promise.all([save(token), save(token, "another good password")])).map(r => r.status);
    expect(statuses.sort()).toEqual([200, 410]);
    expect(auditOf("invite_accepted")).toHaveLength(1);
  });

  it("a password that is not allowed is a 400 and the link still works", async () => {
    const { token } = await invite(await signIn(ENV_EMAIL, ENV_PASSWORD));
    for (const bad of [null, 123456789012, "short", " ".repeat(12), "😀".repeat(19)]) { // 76 bytes > 72
      expect((await save(token, bad)).status).toBe(400);
    }
    expect((await checkToken(token)).status).toBe(200);
    expect((await save(token)).status).toBe(200);
  });

  it("gives one answer for a missing, unknown or expired link and for an inactive user", async () => {
    const { token } = await invite(await signIn(ENV_EMAIL, ENV_PASSWORD));
    const everyWay = async (t: unknown) => { await expectDead(await checkToken(t)); await expectDead(await save(t)); };
    for (const t of [undefined, "", 42, "x".repeat(43), `${token}x`]) await everyWay(t);
    editAdmin(db => { db.adminUsers[0].active = false; });
    await everyWay(token);
    editAdmin(db => { db.adminUsers[0].active = true; db.passwordLinks[0].expiresAt = new Date(Date.now() - 1000).toISOString(); });
    await everyWay(token);
  });

  it("lets someone who has just failed 5 sign-ins from the same place sign in", async () => {
    const { token } = await invite(await signIn(ENV_EMAIL, ENV_PASSWORD));
    const ip = uniqueIp();
    for (let i = 0; i < 5; i++) expect((await signInFrom("new@example.com", "guess", ip)).status).toBe(401);
    expect((await signInFrom("new@example.com", "guess", ip)).status).toBe(429);
    expect((await save(token, NEW_PASSWORD, ip)).status).toBe(200);
    expect((await signInFrom("new@example.com", NEW_PASSWORD, ip)).status).toBe(200);
  });

  it("allows 20 tries per IP in 15 minutes across both routes", async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 10; i++) {
      expect((await checkToken("nope", ip)).status).toBe(410);
      expect((await save("nope", NEW_PASSWORD, ip)).status).toBe(410);
    }
    expect((await checkToken("nope", ip)).status).toBe(429);
    expect((await save("nope", NEW_PASSWORD, ip)).status).toBe(429);
    expect((await checkToken("nope")).status).toBe(410);
  });
});

describe("POST /api/auth/forgot-password", () => {
  const ask = (email: unknown, ip?: string) => forgot.POST(post("/api/auth/forgot-password", { email }, ip));

  it("answers every address alike and only looks it up after the response", async () => {
    emailOn();
    await addAdmin("active@example.com");
    await addAdmin("inactive@example.com", { active: false });
    await addAdmin("invited@example.com", { invitedAt: new Date().toISOString() });
    const lookups = vi.spyOn(fs, "readFileSync");
    const answers = [];
    for (const email of ["nobody@example.com", " Active@Example.com ", "inactive@example.com", "invited@example.com", ENV_EMAIL]) {
      lookups.mockClear();
      const res = await ask(email);
      answers.push({ status: res.status, body: await res.text(), headers: [...res.headers], reads: lookups.mock.calls.length });
    }
    lookups.mockRestore();
    expect(new Set(answers.map(a => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 200, body: '{"success":true}' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readAdmin().passwordLinks).toEqual([]);

    await runAfter();
    expect(mails().map(m => [m.to, m.subject])).toEqual([
      [["active@example.com"], "Change your Atlas Tour & Travels admin password"],
      [[ENV_EMAIL], "About your admin login"],
    ]);
    expect(mails()[1].text).not.toContain("set-password");
    expect(auditOf("reset_link")).toMatchObject([{ actorEmail: "active@example.com", entity: "admin_users", details: [] }]);
    expect(await (await checkToken(tokenIn(mails()[0].text))).json()).toMatchObject({ kind: "reset", email: "active@example.com" });
  });

  it("an address with the built-in login's email is an ordinary admin once that login is off", async () => {
    emailOn();
    await addAdmin(ENV_EMAIL);
    await store.setBuiltInLoginTurnedOff(true);
    await ask(ENV_EMAIL);
    await runAfter();
    expect(mails()).toMatchObject([{ to: [ENV_EMAIL], subject: "Change your Atlas Tour & Travels admin password" }]);
  });

  it("keeps at most 3 working links per account, and 3 notices an hour for the built-in login", async () => {
    emailOn();
    await addAdmin("active@example.com");
    for (let i = 0; i < 5; i++) await ask("active@example.com");
    await runAfter();
    expect(mails()).toHaveLength(3);
    // They do not cancel each other: the first still works, and using it ends the rest.
    const [first, second] = mails().map(m => tokenIn(m.text));
    expect((await checkToken(second)).status).toBe(200);
    expect((await save(first)).status).toBe(200);
    await expectDead(await checkToken(second));

    await runAfter();
    fetchMock.mockClear();
    const { resetLimit } = await import("@/lib/rate-limit");
    await resetLimit("forgot-password-built-in"); // other tests in this file asked too
    for (let i = 0; i < 5; i++) await ask(ENV_EMAIL);
    await runAfter();
    expect(mails()).toHaveLength(3);
  });

  it("emails that fail do not count towards the limit, and a mail the limit stops is logged without the address", async () => {
    emailOn();
    await addAdmin("active@example.com");
    const { resetLimit } = await import("@/lib/rate-limit");
    await resetLimit("forgot-password-built-in");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const email of ["active@example.com", ENV_EMAIL]) {
      fetchMock.mockImplementation(async () => new Response("{}", { status: 500 }));
      for (let i = 0; i < 4; i++) await ask(email);
      await runAfter();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(readAdmin().passwordLinks).toEqual([]);

      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
      for (let i = 0; i < 3; i++) await ask(email);
      await runAfter();
      expect(mails()).toHaveLength(3);
      expect(warn).not.toHaveBeenCalled();
      await ask(email);
      await runAfter();
      expect(mails()).toHaveLength(3);
      expect(warn).toHaveBeenCalledTimes(1);
      expect([...warn.mock.calls, ...error.mock.calls].flat().join(" ")).not.toContain(email);
      warn.mockClear();
      fetchMock.mockReset();
      editAdmin(db => { db.passwordLinks = []; });
    }
  });

  // Resend silently drops a mail whose key it has seen in the last 24 hours.
  it("no two mails share an idempotency key", async () => {
    emailOn();
    const { resetLimit } = await import("@/lib/rate-limit");
    await resetLimit("forgot-password-built-in");
    const user = await addAdmin("active@example.com");
    const token = await signIn(ENV_EMAIL, ENV_PASSWORD);
    await add(token, { email: "new@example.com" });
    const invited = readAdmin().adminUsers.find(u => u.email === "new@example.com")!;
    for (let i = 0; i < 2; i++) {
      await sendLink(token, { id: invited.id });
      await sendLink(token, { id: user.id });
      await ask(user.email);
      await ask(ENV_EMAIL);
      await runAfter();
      await save(tokenIn(mails().at(-2)!.text), `password number ${i} is long`); // "your password was changed"
      await runAfter();
    }
    const keys = fetchMock.mock.calls.map(([, init]) => (init as { headers: Record<string, string> }).headers["Idempotency-Key"]);
    expect(keys).toHaveLength(11);
    expect(new Set(keys).size).toBe(11);
  });

  it("400 for something that is not an email, 429 after 5 tries per IP", async () => {
    emailOn();
    for (const bad of [undefined, "", "hunter2", 42]) expect((await ask(bad)).status).toBe(400);
    const ip = uniqueIp();
    for (let i = 0; i < 5; i++) expect((await ask("nobody@example.com", ip)).status).toBe(200);
    expect((await ask("nobody@example.com", ip)).status).toBe(429);
  });

  it("503 while email is off, without storing or scheduling anything", async () => {
    await addAdmin("active@example.com");
    const res = await ask("active@example.com");
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("This website cannot send emails yet");
    expect(afterMock).not.toHaveBeenCalled();
  });

  it("a failure after the response is logged without the address", async () => {
    emailOn();
    await addAdmin("active@example.com");
    await ask("active@example.com");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fs.writeFileSync(adminFile(), "active@example.com is not JSON");
    await expect(runAfter()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls.flat().map(e => (e instanceof Error ? e.message : String(e))).join(" ")).not.toContain("active@example.com");
  });
});

describe("PATCH /api/admin-users and links", () => {
  it("sets only your own password, which ends your links and is confirmed by email", async () => {
    const [user, other] = [await addAdmin("a@example.com"), await addAdmin("b@example.com")];
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const link = tokenIn(((await (await sendLink(envToken, { id: user.id })).json()) as LinkResult).link);
    const mine = await signIn(user.email, PASSWORD);

    const refused = await patch(mine, { id: other.id, password: NEW_PASSWORD, currentPassword: PASSWORD });
    expect(refused.status).toBe(400);
    expect((await signInFrom(other.email, PASSWORD)).status).toBe(200);

    emailOn();
    expect((await patch(mine, { id: user.id, password: NEW_PASSWORD, currentPassword: PASSWORD })).status).toBe(200);
    expect(await meStatus(mine)).toBe(200);
    await expectDead(await checkToken(link));
    await runAfter();
    expect(mails()).toMatchObject([{ to: [user.email], subject: "Your admin password was changed" }]);
  });

  it("deactivating or deleting someone ends their links for good; renaming does not", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const { result, token } = await invite(envToken);
    const { id } = result.user;
    const renamed = await patch(envToken, { id, name: "Renamed" });
    expect(await renamed.json()).toMatchObject({ name: "Renamed", invitedAt: result.user.invitedAt });
    expect((await checkToken(token)).status).toBe(200);
    await patch(envToken, { id, active: false });
    await patch(envToken, { id, active: true, currentPassword: ENV_PASSWORD });
    await expectDead(await checkToken(token));
    expect(readAdmin().passwordLinks).toEqual([]);
  });

  it("the users list shows who is still invited", async () => {
    const envToken = await signIn(ENV_EMAIL, ENV_PASSWORD);
    const { result } = await invite(envToken);
    await addAdmin("joined@example.com");
    const list = (await (await as(envToken, () => users.GET(new NextRequest("http://localhost/api/admin-users")))).json()) as AdminUser[];
    expect(list.map(u => [u.email, u.invitedAt])).toEqual([["new@example.com", result.user.invitedAt], ["joined@example.com", undefined]]);
  });
});

describe("the built-in login's safety net", () => {
  it("does not count someone who was invited but never joined", async () => {
    const owner = await addAdmin("owner@example.com");
    await addAdmin("invited@example.com", { invitedAt: new Date().toISOString() });
    await store.setBuiltInLoginTurnedOff(true);
    expect((await signInFrom(ENV_EMAIL, ENV_PASSWORD)).status).toBe(401);
    await store.updateAdminUser(owner.id, { active: false });
    expect((await signInFrom(ENV_EMAIL, ENV_PASSWORD)).status).toBe(200);
  });
});
