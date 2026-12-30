import type { BuiltInLogin } from "@/lib/types";

/** What the card says under the email: the state, and what would change it. */
function explain(login: BuiltInLogin, signedInWithIt: boolean): string {
  if (!login.enabled) {
    const off = "Nobody can sign in with the server-settings password.";
    return login.emailInUse ? `${off} To turn it on again, delete the admin who uses this email first.` : off;
  }
  const on = signedInWithIt ? "You are signed in with it. To turn it off, sign in with an admin you added."
    : login.forced ? "The ADMIN_BUILTIN_LOGIN server setting keeps it on."
    : "Its password comes from the server settings. Turn it off once the admins you added can sign in.";
  return login.emailInUse ? `${on} An admin you added uses the same email: while this is on, only the server-settings password works for it.` : on;
}

/** B-24: the built-in (server-settings) login on the Users tab, with its on/off button. */
export function BuiltInLoginCard({ login, signedInWithIt, onToggle }: {
  login: BuiltInLogin; signedInWithIt: boolean; onToggle: () => void;
}) {
  return (
    <div className="adm-card adm-row" style={{ marginBottom: 16 }}>
      <div className="adm-row-main">
        <h3 className="adm-row-title">
          Built-in login
          <span className={`badge ${login.enabled ? "badge-active" : "badge-inactive"}`}>{login.enabled ? "On" : "Off"}</span>
        </h3>
        <p className="adm-row-text">{login.email}</p>
        <p className="adm-row-text">{explain(login, signedInWithIt)}</p>
        {login.enabled && <p className="adm-row-text">Forgot password does not work for it: its password is changed in the server settings.</p>}
      </div>
      <div className="adm-row-actions">
        <button className={`adm-btn${login.enabled ? " danger" : ""}`} onClick={onToggle}
          disabled={login.enabled ? signedInWithIt || login.forced : login.emailInUse}>
          {login.enabled ? "Turn off" : "Turn on"}
        </button>
      </div>
    </div>
  );
}
