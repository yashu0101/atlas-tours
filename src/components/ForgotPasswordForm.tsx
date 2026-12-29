"use client";
import { useState } from "react";
import Link from "next/link";

import { EMAIL_OFF } from "@/lib/account-links";
import { OFFLINE, postJson, TOO_MANY_REQUESTS } from "./account-forms";
import AuthShell, { AuthNotice, EmailField } from "./AuthShell";

const ERRORS: Record<number, string> = {
  0: OFFLINE,
  400: "Enter a full email address, like you@example.com.",
  429: TOO_MANY_REQUESTS,
};

function problem(status: number, message?: string): string {
  if (message === EMAIL_OFF) return `${EMAIL_OFF}. Ask another admin to open Users and press Send reset link.`;
  return ERRORS[status] ?? (message || `Something went wrong (${status}). Please try again.`);
}

export default function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [returned, setReturned] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const { status, data } = await postJson("/api/auth/forgot-password", { email });
    if (status === 200) setSentTo(email);
    else setError(problem(status, data?.error));
    setBusy(false);
  }

  if (sentTo) {
    // The same for every address: it must not tell a stranger who is an admin.
    return (
      <AuthShell>
        <AuthNotice icon="mail" title="Check your email">
          <p className="lg-text">If <span className="lg-email">{sentTo}</span> is an admin login, a link is on its way. It works for 1 hour.</p>
          <p className="lg-text">Nothing after 5 minutes? Check the spelling and your Spam folder, or ask another admin to send you a link.</p>
          <Link href="/login" className="lg-submit">Back to login</Link>
          <button type="button" className="lg-back" onClick={() => { setSentTo(""); setReturned(true); }}>Use a different email</button>
        </AuthNotice>
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <form onSubmit={send}>
        <h1>Forgot your password?</h1>
        <p className="lg-sub">Enter your admin email and we will send you a link to choose a new one.</p>
        {error && <div className="lg-error" role="alert">{error}</div>}
        <EmailField value={email} onChange={e => setEmail(e.target.value)} autoFocus={returned} />
        <button type="submit" className="lg-submit" disabled={busy}>{busy ? "Sending…" : "Email me a link"}</button>
        <Link href="/login" className="lg-back">Back to login</Link>
      </form>
    </AuthShell>
  );
}
