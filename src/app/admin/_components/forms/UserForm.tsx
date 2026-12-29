import { useEffect, useId, useRef, useState } from "react";

import { passwordProblem } from "@/components/account-forms";
import { MIN_PASSWORD, type LinkResult } from "@/lib/account-links";
import { suggestEmail } from "@/lib/email-typo";

export type NewUser = { name: string; email: string };

/** One request at a time: `busy` disables the buttons, `error` goes under the own-password box. */
function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** `request` resolves to the error to show, or null when it worked. */
  const run = async (request: () => Promise<string | null>) => {
    setBusy(true); setError(null);
    try { setError(await request()); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

// B-23: actions that open a way into the admin ask for the signed-in admin's own password.
// A-12: never "current-password" here: the browser then fills in whatever login it saved for this
// address, hidden behind dots (maybe another account's, and it would answer for you at an unlocked screen).
function OwnPasswordField({ label = "Your password *", me, value, onChange, error }: {
  label?: string; me: string; value: string; onChange: (value: string) => void; error: string | null;
}) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (error) box.current?.focus(); }, [error]);
  return (
    <div className="adm-fl full">
      <label htmlFor={id}>{label}</label>
      <input ref={box} id={id} required type="password" value={value} onChange={e => onChange(e.target.value)} autoComplete="off"
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-note`} />
      {error ? <p id={`${id}-note`} className="adm-field-error" role="alert">{error}</p>
        : <span id={`${id}-note`} className="adm-hint">You are signed in as {me}. Type that password.</span>}
    </div>
  );
}

// N-24: "Add user", step 1. Step 2 (a ConfirmPasswordForm) repeats the email and sends the invite.
// `draft`: what was typed before coming back from step 2.
export function AddUserForm({ draft, onNext, onCancel }: { draft?: NewUser; onNext: (user: NewUser) => void; onCancel: () => void }) {
  const [name, setName] = useState(draft?.name ?? "");
  const [email, setEmail] = useState(draft?.email ?? "");
  // The address the "Did you mean" question is about; editing the address takes the question away.
  const [asked, setAsked] = useState<string | null>(null);
  const meant = asked === email ? suggestEmail(email) : null;
  const useThis = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (meant) useThis.current?.focus(); }, [meant]);

  const next = (e: React.FormEvent) => {
    e.preventDefault();
    // An address that comes back from step 2 has been answered already.
    if (email !== draft?.email && suggestEmail(email)) setAsked(email);
    else onNext({ name: name.trim(), email });
  };
  const answer = (form: HTMLFormElement | null, chosen: string) => {
    if (form?.reportValidity()) onNext({ name: name.trim(), email: chosen });
  };
  return (
    <form onSubmit={next}>
      <h3 className="modal-title">Add user</h3>
      <div className="adm-form">
        <p className="adm-row-text full">We will email them a link to set their own password. It works for 3 days.</p>
        <label className="adm-fl"><span>Name *</span>
          <input required maxLength={100} pattern=".*\S.*" title="Enter their name" value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
        </label>
        <label className="adm-fl"><span>Email *</span>
          <input required type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} autoComplete="off" />
        </label>
        {meant && (
          <div className="adm-ask full">
            <p role="alert">Did you mean <strong>{meant}</strong>?</p>
            <button type="button" ref={useThis} className="adm-btn primary" onClick={e => answer(e.currentTarget.form, meant)}>Use this</button>
            <button type="button" className="adm-btn" onClick={e => answer(e.currentTarget.form, email)}>Keep mine</button>
          </div>
        )}
      </div>
      <div className="adm-actions">
        <button type="submit" className="adm-btn primary" disabled={meant !== null}>Next</button>
        <button type="button" className="adm-btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// An action with nothing else to fill in: send an invite or a link, activate a user, switch the built-in login.
export function ConfirmPasswordForm({ me, title, note, action, busyAction = "Saving…", cancel = "Cancel", onSave, onCancel }: {
  me: string; title: string; note?: string; action: string; busyAction?: string; cancel?: string;
  onSave: (currentPassword: string) => Promise<string | null>; onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useRequest();
  return (
    <form onSubmit={e => { e.preventDefault(); run(() => onSave(password)); }}>
      <h3 className="modal-title">{title}</h3>
      <div className="adm-form">
        {note && <p className="adm-row-text full">{note}</p>}
        <OwnPasswordField me={me} value={password} onChange={setPassword} error={error} />
      </div>
      <div className="adm-actions">
        <button type="submit" className="adm-btn primary" disabled={busy}>{busy ? busyAction : action}</button>
        <button type="button" className="adm-btn" disabled={busy} onClick={onCancel}>{cancel}</button>
      </div>
    </form>
  );
}

// B-21: change your own password. Nobody sets another person's: they get a link instead (N-24).
export function ChangePasswordForm({ me, onSave, onCancel }: {
  me: string; onSave: (password: string, currentPassword: string) => Promise<string | null>; onCancel: () => void;
}) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, error, run } = useRequest();
  const mismatch = confirm !== "" && confirm !== password;
  return (
    <form onSubmit={e => { e.preventDefault(); if (!mismatch) run(() => onSave(password, current)); }}>
      <h3 className="modal-title">Change your password</h3>
      {/* Tells password managers which login the new password belongs to. */}
      <input className="adm-sr" type="text" name="username" autoComplete="username" value={me} readOnly tabIndex={-1} aria-hidden="true" />
      <div className="adm-form">
        <p className="adm-row-text full">Your other devices will be signed out; this one stays signed in.</p>
        <OwnPasswordField label="Current password *" me={me} value={current} onChange={setCurrent} error={error} />
        <label className="adm-fl"><span>New password * (at least {MIN_PASSWORD} characters)</span>
          <input required type="password" value={password} autoComplete="new-password"
            onChange={e => { e.target.setCustomValidity(passwordProblem(e.target.value)); setPassword(e.target.value); }} />
        </label>
        <label className="adm-fl"><span>Repeat new password *</span>
          <input required type="password" value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="new-password"
            aria-invalid={mismatch} aria-describedby={mismatch ? "pw-mismatch" : undefined} />
        </label>
        {mismatch && <p id="pw-mismatch" className="adm-field-error full" role="alert">The passwords do not match.</p>}
      </div>
      <div className="adm-actions">
        <button type="submit" className="adm-btn primary" disabled={mismatch || busy}>{busy ? "Saving…" : "Save password"}</button>
        <button type="button" className="adm-btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

// N-24: the email could not be sent, so the admin passes the link on.
export function CopyLink({ result, link, onDone }: { result: LinkResult; link: string; onDone: () => void }) {
  const box = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setStatus("Link copied");
    } catch {
      // No clipboard (http, or the browser refused): leave the link selected.
      box.current?.focus();
      box.current?.select();
      setStatus("The link is selected. Copy it from the box.");
    }
  };
  return (
    <>
      <h3 className="modal-title">The email was not sent</h3>
      <div className="adm-form">
        <p className="adm-row-text full">
          Copy this link and send it to {result.user.email} yourself. It works once, for {result.kind === "invite" ? "3 days" : "1 hour"}.
        </p>
        <label className="adm-fl full"><span>Link</span><input ref={box} readOnly value={link} onFocus={e => e.target.select()} /></label>
        <p className="adm-hint full" role="status">{status}</p>
      </div>
      <div className="adm-actions">
        <button type="button" className="adm-btn primary" onClick={copy}>Copy link</button>
        <button type="button" className="adm-btn" onClick={onDone}>Done</button>
      </div>
    </>
  );
}
