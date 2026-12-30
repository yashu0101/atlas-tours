import { MAX_PASSWORD_BYTES, MIN_PASSWORD } from "@/lib/account-links";

/** Shared by the login, forgot-password and set-password pages and the admin's own password form. */

export const OFFLINE = "Could not reach the server. Check your connection and try again.";
export const TOO_MANY_REQUESTS = "Too many requests. Wait 15 minutes.";

/** What is wrong with a new password, or "" when it is fine. The API applies the same rules. */
export function passwordProblem(password: string): string {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) return "This password is too long. Use a shorter one.";
  if (!password.trim()) return "Use letters, numbers or signs, not only spaces.";
  return "";
}

/** Never throws: status 0 means the server was not reached; `data` is null without a JSON answer. */
export async function postJson<T = unknown>(url: string, body: unknown): Promise<{ status: number; data: (T & { error?: string }) | null }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch (err) {
    console.error(`POST ${url} failed`, err);
    return { status: 0, data: null };
  }
}
