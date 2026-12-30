"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { MIN_PASSWORD, type PasswordLinkInfo } from "@/lib/account-links";
import { OFFLINE, passwordProblem, postJson, TOO_MANY_REQUESTS } from "./account-forms";
import AuthShell, { AuthNotice, PasswordField } from "./AuthShell";

type View =
  | { kind: "checking" }
  | { kind: "form"; token: string; info: PasswordLinkInfo }
  | { kind: "expired" }
  | { kind: "unchecked"; message: string }
  | { kind: "saved"; email: string };

/** A link has a 32-byte token in base64url: 43 characters. */
const TOKEN = /^[\w-]{43}$/;

function problem(status: number, message?: string): string {
  if (status === 0) return OFFLINE;
  if (status === 429) return TOO_MANY_REQUESTS;
  return message || `Something went wrong (${status}). Please try again.`;
}

/** Checks the link in the address without using it up. */
async function openLink(hash: string): Promise<View> {
  const token = new URLSearchParams(hash.slice(1)).get("token") ?? "";
  if (!TOKEN.test(token)) return { kind: "expired" };
  const { status, data } = await postJson<PasswordLinkInfo>("/api/auth/password-link", { token });
  if (status === 200 && data) return { kind: "form", token, info: data };
  if (status === 410) return { kind: "expired" };
  return { kind: "unchecked", message: problem(status, data?.error) };
}

export default function SetPasswordForm() {
  const [view, setView] = useState<View>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  const recheck = () => { setView({ kind: "checking" }); setAttempt(n => n + 1); };

  // The token is in the fragment, so only the browser sees it. It stays in the address until the
  // password is saved: a reload has to work.
  useEffect(() => {
    let cancelled = false;
    openLink(window.location.hash).then(next => { if (!cancelled) setView(next); });
    // Opening a newer link in the same tab changes only the fragment and does not reload the page.
    window.addEventListener("hashchange", recheck);
    return () => { cancelled = true; window.removeEventListener("hashchange", recheck); };
  }, [attempt]);

  const saved = (email: string) => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setView({ kind: "saved", email });
  };

  return (
    <AuthShell>
      {view.kind === "checking" && <p className="lg-text" role="status">Checking your link…</p>}
      {view.kind === "form" && (
        <NewPasswordForm key={view.token} token={view.token} info={view.info} onSaved={saved} onExpired={() => setView({ kind: "expired" })} />
      )}
      {view.kind === "expired" && (
        <AuthNotice icon="clock" title="This link no longer works">
          <p className="lg-text">Each link works once and for a limited time. Use the newest email.</p>
          <Link href="/forgot-password" className="lg-submit">Get a new link</Link>
          <p className="lg-text">Invited? Ask the admin who added you to send it again.</p>
        </AuthNotice>
      )}
      {view.kind === "unchecked" && (
        <AuthNotice icon="clock" title="Your link could not be checked">
          <p className="lg-text">{view.message}</p>
          <button type="button" className="lg-submit" onClick={recheck}>Try again</button>
        </AuthNotice>
      )}
      {view.kind === "saved" && (
        <AuthNotice icon="check" title="Password saved">
          <p className="lg-text">Sign in with <span className="lg-email">{view.email}</span> and your new password.</p>
          <Link href="/login" className="lg-submit">Go to login</Link>
        </AuthNotice>
      )}
    </AuthShell>
  );
}

function NewPasswordForm({ token, info, onSaved, onExpired }: {
  token: string; info: PasswordLinkInfo; onSaved: (email: string) => void; onExpired: () => void;
}) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<{ at: "password" | "repeat" | "form"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordBox = useRef<HTMLInputElement>(null);
  const repeatBox = useRef<HTMLInputElement>(null);
  const errorAt = (at: "password" | "repeat" | "form") => (error?.at === at ? error.text : undefined);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const weak = passwordProblem(password);
    if (weak) { setError({ at: "password", text: weak }); passwordBox.current?.focus(); return; }
    if (repeat !== password) { setError({ at: "repeat", text: "The passwords do not match." }); repeatBox.current?.focus(); return; }

    setBusy(true); setError(null);
    const { status, data } = await postJson<{ email: string }>("/api/auth/set-password", { token, password });
    setBusy(false);
    if (status === 200 && data) onSaved(data.email);
    else if (status === 410) onExpired();
    else if (status === 400) { setError({ at: "password", text: problem(status, data?.error) }); passwordBox.current?.focus(); }
    else setError({ at: "form", text: problem(status, data?.error) });
  }

  const invite = info.kind === "invite";
  return (
    // noValidate: the messages appear under the boxes instead.
    <form onSubmit={save} noValidate>
      <h1>{invite ? "Set your password" : "Choose a new password"}</h1>
      <p className="lg-sub">{invite ? "You have been added as an admin of the Atlas Tour & Travels website." : "Your other devices will be signed out."}</p>
      <div className="lg-account">Your login email <span className="lg-email">{info.email}</span></div>
      {errorAt("form") && <div className="lg-error" role="alert">{errorAt("form")}</div>}
      {/* Tells password managers which login the new password belongs to. */}
      <input className="lg-sr" type="text" name="username" autoComplete="username" value={info.email} readOnly tabIndex={-1} aria-hidden="true" />
      <PasswordField label="New password" ref={passwordBox} shown={shown} onToggle={() => setShown(s => !s)}
        hint={`At least ${MIN_PASSWORD} characters. A short sentence works well.`} error={errorAt("password")}
        value={password} onChange={e => { setPassword(e.target.value); setError(null); }} autoComplete="new-password" />
      <PasswordField label="Type it again" ref={repeatBox} shown={shown} error={errorAt("repeat")}
        value={repeat} onChange={e => { setRepeat(e.target.value); setError(null); }} autoComplete="new-password" />
      <button type="submit" className="lg-submit" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
    </form>
  );
}
