# Admin invites and forgot password — design

Requested by the owner on 2026-12-29: proper way to set up and add admins, "Forgot password" on the
login screen through the existing Resend emails, and an email with a set-password link for every new
user. Based on three independent reviews (developer, website designer, UX/UI).

**Why:** the owner's first real user failed three ways in one evening: Chrome filled a wrong password into
the form, the email was mistyped (`gamil.com`), and the hidden password did not match at login.

**Rule:** nobody types another person's password. An admin sends a link; the person chooses the password.

## Decisions (reviews disagreed on the ones marked *)

- Invite link 72 h, reset link 60 min, single use, replaced links die. Stored as SHA-256 only.
- * Email off or failed: the action still succeeds and the admin gets the link once, to copy. No password boxes.
- * After saving a password: go to `/login` (no automatic sign-in).
- * Add user has two steps; step 2 repeats the email in large text and asks for the admin's own password.
- * "Forgot password" for an invited person who never accepted sends nothing (a stranger at a mistyped
  address must not revive an expired invite). An admin resends it.
- * No editing of emails: cancel the invite and add again. Typos are caught by "Did you mean gmail.com?".
- * The login page only gains the "Forgot password?" link and one clearer error; no restyling.
- Own password (B-23) stays required for: invite, resend, reset link, activate, built-in switch, own change.
- The built-in login cannot be reset from the site; its address gets an email saying who can change it.
- Non-goals: roles, 2FA, CAPTCHA, email editing, new packages, "Email not sent" as a stored state.

## Data (migration v11 `password_links`; never edit v10)

- `admin_password_links(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE
  CASCADE, kind TEXT CHECK invite|reset, created_at, expires_at)` + index on user_id. (Match admin_users.id's type.)
- `admin_users.invited_at TIMESTAMPTZ NULL`: time of the last invite; cleared when accepted. Existing rows: NULL = joined.
- Audit CHECK gains `invite`, `invite_accepted`, `reset_link`, `password_reset`.
- Invited users get a bcrypt hash of random bytes, so NOT NULL, the 60-char CHECK and login timing are unchanged.
- JSON backend: `passwordLinks` in `db.admin.json` (`readAdminDB` must return it or the next write erases it).
- Before v11 is applied: login, forgot-password and the Users list keep working or answer 503 "The database needs
  updating first: run POST /api/seed"; never a 500. Adding a user fails with 42703 (column) as well as 42P01 (table).

## Link

`<base>/set-password#token=<43-char base64url>` (32 random bytes). The fragment never reaches server logs or
referrers. Base = `SITE_URL` in production (never the Host header), the request's origin otherwise. Only POST uses a
token. Never log, audit or store the token itself.

Using a link is one atomic step: delete the token (and all other links of that user), set the password, clear
`invited_at`, revoke every session of that user; only for an active user. Postgres: one statement driven by
`DELETE … RETURNING`, so two parallel uses give one success. JSON: one synchronous read-modify-write.
Deactivating, deleting or changing one's own password deletes that user's links.

## API (errors are `{ error }`; shared types in `src/lib/account-links.ts`)

| Route | Body | 200 | Errors |
|---|---|---|---|
| POST `/api/admin-users` | name, email, currentPassword | `LinkResult` | 400, 401, 409 taken/built-in, 429, 503 |
| POST `/api/admin-users/link` | id, currentPassword | `LinkResult`: new invite if `invitedAt`, else reset; older links die | 400, 401, 404, 409 inactive or email owned by the enabled built-in login, 429, 503 |
| PATCH `/api/admin-users` | id, name?, active?, password?, currentPassword? | user | `password` for anyone but yourself → 400 |
| POST `/api/auth/forgot-password` | email | `{ success: true }`, same for every address | 400 not an email, 429, 503 email is off |
| POST `/api/auth/password-link` | token | `PasswordLinkInfo` | 410 unknown/used/expired/inactive (one message), 429, 503 |
| POST `/api/auth/set-password` | token, password | `{ success: true, email }` | 400 bad password (link kept), 410, 429, 503 |

- `LinkResult.link` is present only when `emailSent` is false. A new user is not deleted when the email fails.
- `requireCurrentPassword` runs before the 409 checks.
- Forgot: lookup and sending run after the response (`after()`), so timing reveals nothing. 5 per 15 min per IP; at
  most 3 unexpired reset links per account (count rows; these do not cancel each other). Token routes: 20 per
  15 min per IP. Do not use the `notify:to:` counter (public forms could use up an admin's quota).
- A saved password clears `login:<ip>`, so someone who just failed 5 times can sign in.
- "No active added admin is left" (`getBuiltInLoginState`) must ignore users with `invitedAt`.
- Audit: `invite` (also resends) and `reset_link` with the acting admin (forgot: the account's own email);
  `invite_accepted` / `password_reset` with the account's email. Field names only.

## Emails (`src/lib/account-mail.ts`, strings in `email.account.*` in `en.ts`)

Reuse `sendEmail`, `notifyConfig`, `escapeHtml` and `layout` from `notify.ts`; not `customerEmail` (its contact and
"entered on our website" lines are wrong here). Need only RESEND_API_KEY + NOTIFY_FROM. Idempotency key per token
(first 16 chars of its hash), or resends are silently dropped. No images. Viewport meta tag. Button: table cell
`bgcolor="#E67E22"`, radius 8px, link `padding:13px 24px`, 16px bold, `#0A1628`. The full link as text below it,
`word-break:break-all`. Text version too.

| Mail | Subject | Body |
|---|---|---|
| Invite | Set your password for the Atlas Tour & Travels admin | "{inviter} has added you as an admin of the {site} website." (built-in inviter: "You have been added as…") "Choose a password to start." Login email, button "Set my password", "This link works once, until {date, time} IST." Footer "Not expecting this? Ignore this email and nothing will change." |
| Reset | Change your Atlas Tour & Travels admin password | "We received a request to change the password for this admin account." Button "Choose a new password", same link line. Footer "Did not ask for this? Ignore this email. Your password stays the same." |
| Changed (after a reset or own change) | Your admin password was changed | "The password for {email} was just changed. If this was not you, ask another admin to send you a reset link at once." |
| Built-in | About your admin login | "Someone asked to reset this login. Its password is kept in the server settings, so it cannot be changed by email. Ask the person who manages your hosting, or another admin." |

## Screens

Shared shell: move the login page's STYLES, photo, panel, `EyeIcon` and password field into
`src/components/AuthShell.tsx`; `/login`, `/forgot-password`, `/set-password` use it. `/login` must look the same as
today. New pages: own title, noindex, added to `robots.ts` disallow. Keep the show/hide button outside the `<label>`.

**Login** — link "Forgot password?" right-aligned under the password box (tab order email, password, eye, link, button).
401 text: "Email or password is wrong. Your browser may have filled in an old password. Type it again, or use Forgot password."
429 text: "Too many wrong tries. Wait 15 minutes, or use Forgot password."

**Forgot password** — "Forgot your password?" / "Enter your admin email and we will send you a link to choose a new one." /
Email / [Email me a link]. Then, for every address: "Check your email" / "If {email} is an admin login, a link is on its
way. It works for 1 hour." / "Nothing after 5 minutes? Check the spelling and your Spam folder, or ask another admin to
send you a link." / [Back to login] / "Use a different email". 503: "This website cannot send emails yet. Ask another
admin to open Users and press Send reset link." 429: "Too many requests. Wait 15 minutes."

**Set password** — on open, only checks the link. Invite: "Set your password" / "You have been added as an admin of the Atlas
Tour & Travels website." Reset: "Choose a new password" / "Your other devices will be signed out." Then a box "Your login
email" + email, "New password", hint "At least 12 characters. A short sentence works well.", "Type it again", one
show/hide button for both, [Save password]. Success: "Password saved" / "Sign in with {email} and your new password." /
[Go to login]. 410: "This link no longer works" / "Each link works once and for a limited time. Use the newest email." /
[Get a new link] → `/forgot-password` / "Invited? Ask the admin who added you to send it again." Network errors keep the
typed text. The token stays in the address until saved (reload must work; React StrictMode runs effects twice).

**Users tab** — order of buttons: help them get in, change access, remove (red, last).

| State | Badge | Buttons |
|---|---|---|
| You | You + Active | Change password |
| Active | Active | Send reset link · Deactivate · Delete |
| Invited | Invited (amber) | Resend invite · Cancel invite |
| Invite expired | Invite expired (red) | Resend invite · Cancel invite |
| Inactive | Inactive | Activate · Delete |

Invited rows show "Invited {date}" and "Link works until {date}". Accessible button names include the person's name
("Delete Asha Verma"). Success is a line above the list (`role="status"`), not an alert: "Invite sent to {email}. Not there
in 5 minutes? Check the spelling and the Spam folder." If `link` is returned the dialog shows: "The email was not sent.
Copy this link and send it to {email} yourself. It works once, for 3 days." (reset: "for 1 hour") + read-only box +
[Copy link] → "Link copied" + [Done].

Add user step 1: "Add user" / "We will email them a link to set their own password. It works for 3 days." / Name * / Email * /
[Next]. A likely typo shows "Did you mean asha@gmail.com?" [Use this] [Keep mine] and must be answered before going on.
Step 2: "Send invite to asha@gmail.com?" / "Your password *" / "You are signed in as {me}. Type that password." /
[Send invite] (disabled, "Sending…" while busy) [Back].

Every dialog that asks for your own password shows errors under the box (`role="alert"`, `aria-invalid`,
`aria-describedby`, focus moves there, typed text stays): wrong password → "This is not the password for {me}."
Built-in card, extra line: "Forgot password does not work for it: its password is changed in the server settings."
Phones: the row buttons must wrap inside the card (`max-width:100%`); nothing scrolls sideways at 360px.

Autocomplete: login and forgot email `username`; login password `current-password`; new person's name and email `off`;
your own password `off` (A-12); new passwords `new-password` with a read-only `username` field holding the account email.
Visible passwords: `autoCapitalize="none"`, `spellCheck={false}`.
