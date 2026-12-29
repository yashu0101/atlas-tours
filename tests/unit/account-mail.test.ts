import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtInLoginEmail, inviteEmail, passwordChangedEmail, resetEmail, sendAccountEmail } from "@/lib/account-mail";

const LINK = "https://atlastravelvns.com/set-password#token=abc_DEF-123";
const EXPIRES = "2027-01-01T18:45:00.000Z"; // 2 Jan 2027, 00:15 in India

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const enable = () => {
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("NOTIFY_FROM", "Atlas Tours <bookings@example.com>");
  vi.stubEnv("NOTIFY_EMAIL", "");
};

describe("account emails: content", () => {
  it("invite: who invited, the login email, the link as button and text, and when it ends in IST", () => {
    const m = inviteEmail({ inviter: "Asha Verma", email: "new@example.com", link: LINK, expiresAt: EXPIRES });
    expect(m.subject).toBe("Set your password for the Atlas Tour & Travels admin");
    for (const part of [m.html.replaceAll("&amp;", "&"), m.text]) {
      expect(part).toContain("Asha Verma has added you as an admin of the Atlas Tour & Travels website. Choose a password to start.");
      expect(part).toContain("new@example.com");
      expect(part).toContain("This link works once, until 2 Jan 2027, 00:15 IST.");
      expect(part).toContain("Not expecting this? Ignore this email and nothing will change.");
      expect(part).toContain(LINK);
    }
    expect(m.html).toContain(`<a href="${LINK}"`);
    expect(m.html).toContain(">Set my password</a>");
    expect(m.html).toMatch(/<td bgcolor="#E67E22"/);
    expect(m.html).toMatch(/word-break:break-all[^>]*>https:\/\/atlastravelvns\.com\/set-password#token=abc_DEF-123</);
    expect(m.html).toContain('<meta name="viewport"');
    expect(m.html).not.toContain("<img");
    // Not the lines written for customers.
    expect(m.text).not.toMatch(/WhatsApp|entered on our website/);
  });

  it("invite from the built-in login names nobody", () => {
    const m = inviteEmail({ email: "new@example.com", link: LINK, expiresAt: EXPIRES });
    expect(m.text).toContain("You have been added as an admin of the Atlas Tour & Travels website.");
  });

  it("escapes the inviter's name and keeps it out of the subject", () => {
    const m = inviteEmail({ inviter: `<a href="http://evil.example">Win</a>`, email: "new@example.com", link: LINK, expiresAt: EXPIRES });
    expect(m.html).not.toContain(`<a href="http://evil.example"`);
    expect(m.html).toContain("&lt;a href=&quot;http://evil.example&quot;&gt;Win");
    expect(m.subject).not.toContain("Win");
  });

  it("reset: says what was asked and that ignoring it changes nothing", () => {
    const m = resetEmail({ email: "a@example.com", link: LINK, expiresAt: EXPIRES });
    expect(m.subject).toBe("Change your Atlas Tour & Travels admin password");
    expect(m.text).toContain("We received a request to change the password for this admin account.");
    expect(m.text).toContain("Did not ask for this? Ignore this email. Your password stays the same.");
    expect(m.text).toContain(LINK);
    expect(m.html).toContain(">Choose a new password</a>");
  });

  it("password changed and built-in login: no link to a password page", () => {
    const changed = passwordChangedEmail("a@example.com");
    expect(changed.subject).toBe("Your admin password was changed");
    expect(changed.text).toContain("The password for a@example.com was just changed. If this was not you, ask another admin to send you a reset link at once.");
    const builtIn = builtInLoginEmail();
    expect(builtIn.subject).toBe("About your admin login");
    expect(builtIn.text).toContain("Its password is kept in the server settings, so it cannot be changed by email.");
    for (const m of [changed, builtIn]) expect(m.html + m.text).not.toMatch(/set-password|token=|<a /);
  });
});

describe("sendAccountEmail", () => {
  const mail = passwordChangedEmail("a@example.com");

  it("needs only RESEND_API_KEY and NOTIFY_FROM; sends to one address with its own idempotency key", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await sendAccountEmail("a@example.com", mail, "reset", "k1")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    enable();
    expect(await sendAccountEmail("a@example.com", mail, "reset", "k1")).toBe(true);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toMatchObject({ to: ["a@example.com"], subject: mail.subject });
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("account-reset-k1");
  });

  it("reports a refused email as not sent, without logging the address or the link", async () => {
    enable();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ name: "validation_error", message: "bad a@example.com" }), { status: 422 }));
    const m = resetEmail({ email: "a@example.com", link: LINK, expiresAt: EXPIRES });
    expect(await sendAccountEmail("a@example.com", m, "reset", "k2")).toBe(false);
    const logged = error.mock.calls.flat().join(" ");
    expect(logged).toContain("account/reset");
    for (const leak of ["a@example.com", "token", "abc_DEF"]) expect(logged).not.toContain(leak);
  });
});
