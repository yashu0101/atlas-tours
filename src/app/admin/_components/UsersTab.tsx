import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { inviteExpiresAt, WRONG_OWN_PASSWORD, type LinkResult } from "@/lib/account-links";
import { ENV_ADMIN_ID, type BuiltInLogin, type PublicAdminUser } from "@/lib/types";

import { deleteById, loadList, reportFailure, sendEntity, trySend } from "../_lib/api";
import { formatIst } from "./AuditTab";
import { BuiltInLoginCard } from "./BuiltInLoginCard";
import { AddUserForm, ChangePasswordForm, ConfirmPasswordForm, CopyLink, type NewUser } from "./forms/UserForm";
import { DISCARD_QUESTION, Empty, Modal, TabHeader } from "./shared";

const USERS_URL = "/api/admin-users";
const LINK_URL = `${USERS_URL}/link`;
const BUILT_IN_URL = `${USERS_URL}/built-in`;

type UserState = "active" | "invited" | "expired" | "inactive";
const STATE_LABELS: Record<UserState, string> = { active: "Active", invited: "Invited", expired: "Invite expired", inactive: "Inactive" };

function stateOf(u: PublicAdminUser): UserState {
  if (!u.active) return "inactive";
  const until = inviteExpiresAt(u);
  if (!until) return "active";
  return until.getTime() > Date.now() ? "invited" : "expired";
}

type RowAction = "password" | "link" | "activate" | "deactivate" | "remove";
/** `spoken` is the button's accessible name, followed by the person's name. */
type RowButton = { action: RowAction; label: string; spoken?: string };
const INVITE_BUTTONS: RowButton[] = [
  { action: "link", label: "Resend invite", spoken: "Resend invite to" },
  { action: "remove", label: "Cancel invite", spoken: "Cancel invite for" },
];
// Order: help them get in, change access, remove.
const ROW_BUTTONS: Record<UserState, RowButton[]> = {
  active: [
    { action: "link", label: "Send reset link", spoken: "Send reset link to" },
    { action: "deactivate", label: "Deactivate" },
    { action: "remove", label: "Delete" },
  ],
  invited: INVITE_BUTTONS,
  expired: INVITE_BUTTONS,
  inactive: [{ action: "activate", label: "Activate" }, { action: "remove", label: "Delete" }],
};

/** The open dialog. All but "add" and "copy" ask for the signed-in admin's password. */
type Dialog =
  | { kind: "add"; draft?: NewUser }
  | { kind: "invite"; draft: NewUser }
  | { kind: "password" | "link" | "activate"; user: PublicAdminUser }
  | { kind: "copy"; result: LinkResult; link: string }
  | { kind: "builtIn"; enabled: boolean };

/** All users; null after an error, which is reported here. */
async function fetchUsers(): Promise<PublicAdminUser[] | null> {
  const r = await loadList(USERS_URL, "users");
  if (r.status === 401) { await reportFailure("Load users", new Response(null, { status: 401 })); return null; }
  if (r.status !== 200 || !Array.isArray(r.data)) {
    alert(`Failed to load users (${r.status || "network error"}${typeof r.data === "string" ? `: ${r.data}` : ""})`);
    return null;
  }
  return r.data as PublicAdminUser[];
}

/**
 * N-8: admin users (all with equal permissions). Loads its own list on mount. Nobody types another
 * person's password: a new user gets an invite link, an existing one a reset link (N-24). The
 * built-in admin from the server settings is not a database user: it has its own card with an
 * on/off switch (B-24). You cannot deactivate or delete yourself (the API enforces it too).
 */
export default function UsersTab({ me }: { me: { email: string; userId: string } }) {
  const [users, setUsers] = useState<PublicAdminUser[] | null>(null);
  const [builtIn, setBuiltIn] = useState<BuiltInLogin | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState("");
  // A deactivate or delete is running (the dialogs track their own requests).
  const [busy, setBusy] = useState(false);

  // Also run after adding or deleting a user: that can change whether its email is in use.
  const loadBuiltIn = useCallback(async () => {
    const r = await loadList(BUILT_IN_URL, "built-in login");
    if (r.status === 200 && r.data) setBuiltIn(r.data as BuiltInLogin);
    else if (r.status !== 401) alert(`Failed to load the built-in login (${r.status || "network error"})`);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchUsers().then(async list => {
      if (cancelled) return;
      setUsers(list ?? []);
      if (list) await loadBuiltIn();
    });
    return () => { cancelled = true; };
  }, [loadBuiltIn]);

  // The button that caused it can be far down the list.
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (notice) noticeRef.current?.scrollIntoView({ block: "nearest" }); }, [notice]);

  const store = (u: PublicAdminUser) => setUsers(prev => {
    const list = prev ?? [];
    return list.some(x => x.id === u.id) ? list.map(x => (x.id === u.id ? u : x)) : [...list, u];
  });
  const close = () => setDialog(null);
  const open = (next: Dialog) => { setNotice(""); setDialog(next); };

  // Without a clear "no", the change may have been made; a 409 means this list is out of date. The
  // dialog already shows the error, so a failure here stays quiet.
  const refreshAfter = async (status: number) => {
    if (status !== 0 && status !== 409 && status < 500) return;
    const r = await loadList(USERS_URL, "users");
    if (r.status === 200 && Array.isArray(r.data)) setUsers(r.data as PublicAdminUser[]);
  };

  /** Sends the open dialog's request. Resolves to the text for under its password box, or null when it worked. */
  const send = async <T,>(url: string, method: "POST" | "PATCH", payload: unknown, onDone: (data: T) => void) => {
    const r = await trySend<T>(url, method, payload);
    if (!r.ok) {
      refreshAfter(r.status);
      return r.error === WRONG_OWN_PASSWORD ? `This is not the password for ${me.email}.` : r.error;
    }
    // Leaves a dialog alone that was opened while the request ran.
    setDialog(d => (d === dialog ? null : d));
    onDone(r.data);
    return null;
  };
  const linkMade = (result: LinkResult) => {
    store(result.user);
    if (result.link) setDialog({ kind: "copy", result, link: result.link });
    else if (result.kind === "invite") setNotice(`Invite sent to ${result.user.email}. Not there in 5 minutes? Check the spelling and the Spam folder.`);
    else setNotice(`Reset link sent to ${result.user.email}. Not there in 5 minutes? Check the Spam folder.`);
  };

  const deactivate = async (u: PublicAdminUser) => {
    if (!confirm(`Deactivate ${u.email}? They will be signed out and cannot log in until reactivated.`)) return;
    const updated = await sendEntity<PublicAdminUser>(USERS_URL, "PATCH", { id: u.id, active: false }, "user");
    if (updated) store(updated);
  };
  const remove = async (u: PublicAdminUser) => {
    const invited = u.active && !!u.invitedAt;
    if (!confirm(invited ? `Cancel the invite for ${u.email}? The link they were sent stops working.`
      : `Delete the admin user ${u.email}? This cannot be undone.`)) return;
    if (invited) {
      // They may have accepted since this list was loaded; this would then delete a working login.
      const latest = await fetchUsers();
      if (!latest) return;
      setUsers(latest);
      if (latest.some(x => x.id === u.id && !x.invitedAt)) { setNotice(`${u.email} has already accepted the invite.`); return; }
    }
    if (!(await deleteById(USERS_URL, u.id, invited ? "invite" : "user"))) return;
    setUsers(prev => (prev ?? []).filter(x => x.id !== u.id));
    await loadBuiltIn();
  };
  const act = async (u: PublicAdminUser, action: RowAction) => {
    if (action !== "deactivate" && action !== "remove") { open({ kind: action, user: u }); return; }
    setNotice(""); setBusy(true);
    try { await (action === "remove" ? remove(u) : deactivate(u)); } finally { setBusy(false); }
  };

  const dialogBody = (d: Dialog): ReactNode => {
    switch (d.kind) {
      case "add":
        return <AddUserForm draft={d.draft} onNext={draft => setDialog({ kind: "invite", draft })} onCancel={close} />;
      case "invite":
        return (
          <ConfirmPasswordForm me={me.email} title={`Send invite to ${d.draft.email}?`} action="Send invite" busyAction="Sending…"
            cancel="Back" onCancel={() => setDialog({ kind: "add", draft: d.draft })}
            onSave={currentPassword => send<LinkResult>(USERS_URL, "POST", { ...d.draft, currentPassword }, r => { linkMade(r); loadBuiltIn(); })} />
        );
      case "link":
        return (
          <ConfirmPasswordForm me={me.email} busyAction="Sending…" onCancel={close}
            {...(d.user.invitedAt
              ? { title: `Resend the invite to ${d.user.email}?`, note: "The new link works for 3 days. The earlier one stops working.", action: "Resend invite" }
              : { title: `Send a reset link to ${d.user.email}?`, note: "They choose a new password themselves. The link works for 1 hour.", action: "Send reset link" })}
            onSave={currentPassword => send<LinkResult>(LINK_URL, "POST", { id: d.user.id, currentPassword }, linkMade)} />
        );
      case "copy":
        return <CopyLink result={d.result} link={d.link} onDone={close} />;
      case "password":
        return (
          <ChangePasswordForm me={me.email} onCancel={close}
            onSave={(password, currentPassword) => send<PublicAdminUser>(USERS_URL, "PATCH", { id: d.user.id, password, currentPassword },
              u => { store(u); setNotice("Your password was changed."); })} />
        );
      case "activate":
        return (
          <ConfirmPasswordForm me={me.email} title={`Activate ${d.user.name}`} note="They will be able to log in again." action="Activate"
            onSave={currentPassword => send<PublicAdminUser>(USERS_URL, "PATCH", { id: d.user.id, active: true, currentPassword }, store)} onCancel={close} />
        );
      case "builtIn":
        return (
          <ConfirmPasswordForm me={me.email} title={d.enabled ? "Turn on the built-in login" : "Turn off the built-in login"}
            note={d.enabled ? "Its server-settings password will work again."
              : "Anyone signed in with it will be signed out. You can turn it on again here."}
            action={d.enabled ? "Turn on" : "Turn off"}
            onSave={currentPassword => send<BuiltInLogin>(BUILT_IN_URL, "PATCH", { enabled: d.enabled, currentPassword }, setBuiltIn)} onCancel={close} />
        );
    }
  };
  const confirmClose = dialog?.kind === "copy" ? "Close this? The link is shown only once."
    : dialog && "draft" in dialog && dialog.draft ? DISCARD_QUESTION : undefined;

  return (
    <>
      <TabHeader title="Users" description="People who can log in to this admin. Every admin has the same permissions."
        addLabel="Add user" onAdd={() => open({ kind: "add" })} />
      {/* The key gives each dialog, and each step of adding a user, its own focus and name. */}
      {dialog && <Modal key={dialog.kind} onClose={close} confirmClose={confirmClose}>{dialogBody(dialog)}</Modal>}
      {builtIn?.email && (
        <BuiltInLoginCard login={builtIn} signedInWithIt={me.userId === ENV_ADMIN_ID}
          onToggle={() => open({ kind: "builtIn", enabled: !builtIn.enabled })} />
      )}
      <div ref={noticeRef} role="status" className={notice ? "adm-notice" : undefined}>{notice}</div>
      {users === null ? (
        <div className="adm-loading" role="status"><div className="adm-spinner" />Loading users…</div>
      ) : (
        <div className="adm-list">
          {users.map(u => <UserRow key={u.id} user={u} self={u.id === me.userId} disabled={busy} onAction={action => act(u, action)} />)}
        </div>
      )}
      {users?.length === 0 && <Empty>No admin users yet. The built-in admin account can add the first one.</Empty>}
    </>
  );
}

function UserRow({ user: u, self, disabled, onAction }: {
  user: PublicAdminUser; self: boolean; disabled: boolean; onAction: (action: RowAction) => void;
}) {
  const state = stateOf(u);
  const until = u.active ? inviteExpiresAt(u) : null;
  return (
    <div className="adm-card adm-row">
      <div className="adm-row-main">
        <h3 className="adm-row-title">
          {u.name}
          {self && <span className="badge badge-new">You</span>}
          <span className={`badge badge-${state}`}>{STATE_LABELS[state]}</span>
        </h3>
        <p className="adm-row-text">{u.email}</p>
        <div className="adm-row-meta">
          {u.invitedAt && until ? (
            <>
              <span>Invited {formatIst(u.invitedAt)}</span>
              <span>{state === "expired" ? "Link ended" : "Link works until"} {formatIst(until.toISOString())}</span>
            </>
          ) : (
            <>
              <span>Added {formatIst(u.createdAt)}</span>
              <span>{u.lastLoginAt ? `Last login ${formatIst(u.lastLoginAt)}` : "Never logged in"}</span>
            </>
          )}
        </div>
      </div>
      <div className="adm-row-actions">
        {self ? <button className="adm-btn" onClick={() => onAction("password")}>Change password</button>
          : ROW_BUTTONS[state].map(b => (
            <button key={b.action} className={`adm-btn${b.action === "remove" ? " danger" : ""}`} disabled={disabled}
              aria-label={`${b.spoken ?? b.label} ${u.name}`} onClick={() => onAction(b.action)}>{b.label}</button>
          ))}
      </div>
    </div>
  );
}
