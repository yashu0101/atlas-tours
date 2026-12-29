# Built-in Login Switch and Password Confirmation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner turn the built-in (server-settings) admin login off and on from the Users tab (B-24), and ask for the acting admin's own password before anything that grants a way in (B-23).

**Architecture:** The owner's choice is one stored setting (migration v10 / `db.admin.json`). `auth.ts` turns it into an effective state that both login and `verifySession()` obey. One shared helper, `requireCurrentPassword()`, guards the account routes.

**Tech Stack:** Next.js 16 route handlers, `db.ts` (JSON + Neon/PGlite), Vitest 4, Playwright.

**Spec:** the design approved in chat on 2026-12-29, restated in Global Constraints.

## Global Constraints

- Branch `fix/admin-current-password-and-phone-menu`, in place. No commits or pushes (not asked). Never write `data/db.json`; never change the built-in login on the developer's own local data.
- Only a stored (added) admin can turn the built-in login off. Turning it off ends its sessions and lets a stored admin use its email. It cannot be turned on while a stored admin has that email.
- It comes back when no active stored admin is left. `ADMIN_BUILTIN_LOGIN=on` (server setting) keeps it on.
- Password required for: add user, set any password, activate a user, built-in off, built-in on. Not for rename, deactivate, delete.
- Messages: `Enter your current password`, `Your current password is incorrect`, `Too many wrong passwords. Try again in 15 minutes.` (5 tries / 15 min, key `current-password:<userId>`).
- Login must keep working on Postgres before `/api/seed` has applied v10. Never edit a shipped migration.
- API contract unchanged: bare objects, `{ error }`, 401 only when there is no session (the admin UI treats 401 as "log in again").
- Admin UI: existing classes and `--a-*` variables only.

## Review Focus

1. Code deployed before `/api/seed` → the built-in login still works (Task 1 + 2 PG tests).
2. A built-in session open elsewhere when it is turned off → dies at once and stays dead after it is turned on (Task 3).
3. The replacement admin's email typed in another case → still the same address (Task 3).
4. `ADMIN_BUILTIN_LOGIN` typed `On` → works; any other value is ignored (Task 2).
5. `ADMIN_EMAIL`/`ADMIN_PASSWORD` removed from the server → no card, turning on is a clean 404 (Task 3).

---

### Task 1: Stored setting and audit actions

**Files:** Modify `src/lib/types.ts`, `src/lib/db.ts`, `src/lib/db-schema.ts`, `src/lib/audit.ts`, `src/app/admin/_components/AuditTab.tsx`. Test `tests/pg/admin.test.ts`, `tests/pg/migrations.test.ts`.

**Interfaces — Produces:**
- `AuditAction` gains `"builtin_login_off" | "builtin_login_on"`.
- `interface AdminSettings { builtInLogin?: "off" }`; `AdminDB.settings: AdminSettings`.
- `interface BuiltInLogin { email: string | null; enabled: boolean; forced: boolean; emailInUse: boolean }`.
- `isBuiltInLoginTurnedOff(): Promise<boolean>` — false when the table is missing (`42P01`), other errors throw.
- `setBuiltInLoginTurnedOff(off: boolean): Promise<void>`.

- [ ] **Step 1: Failing tests** — in `tests/pg/admin.test.ts`: the setting defaults to false, stores true/false, repeats safely; with `DROP TABLE admin_settings` it reads false and setting rejects with `{ code: "42P01" }`. In `tests/pg/migrations.test.ts`: a database at v9 with one audit row upgrades to v10, keeps the row and accepts a `builtin_login_off` row.
- [ ] **Step 2:** `npx vitest run tests/pg` → Expected: FAIL (functions missing).
- [ ] **Step 3:** Migration v10 `admin_settings`: `CREATE TABLE admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`, then drop and re-add `audit_log_action_valid` with the two new actions. Key `built_in_login`, value `off` / `on`. JSON: `settings.builtInLogin` in `db.admin.json` (`readAdminDB` must return `settings`). Audit labels "Turned off built-in login" / "Turned on built-in login".
- [ ] **Step 4:** `npx vitest run tests/pg` → Expected: PASS.

### Task 2: Login rules

**Files:** Modify `src/lib/auth.ts`, `src/app/api/auth/login/route.ts`. Test `tests/routes/built-in-login.test.ts` (new), `tests/pg/admin.test.ts`.

**Interfaces — Consumes:** Task 1. **Produces:**
- `getBuiltInLoginState(): Promise<{ email: string | null; enabled: boolean; forced: boolean; turnedOff: boolean }>` with `enabled = configured && (forced || !turnedOff || no active stored admin)`.
- `restoreStrandedBuiltInLogin(): Promise<boolean>` — stores "on" when it is turned off, not forced, yet enabled.

- [ ] **Step 1: Failing tests** (turn it off with `setBuiltInLoginTurnedOff(true)`): login with the built-in credentials → 401 and an existing built-in session → 401 on `/api/auth/me`; with every stored admin inactive → login 200, the setting is back to on, audit `builtin_login_on`; `ADMIN_BUILTIN_LOGIN=" On "` → 200 and the setting stays off; `"yes"` → 401. PG: `authenticateAdmin` accepts the built-in with `admin_settings` dropped.
- [ ] **Step 2:** `npx vitest run tests/routes/built-in-login.test.ts` → Expected: FAIL (401 expected, got 200).
- [ ] **Step 3:** Implement. `authenticateAdmin` asks for the state on every attempt (equal timing for every email); `verifySession` rejects built-in sessions when not enabled; the login route calls `restoreStrandedBuiltInLogin()` after a built-in sign-in and audits it.
- [ ] **Step 4:** Same command plus `tests/pg/admin.test.ts` → Expected: PASS.

### Task 3: Password confirmation and the built-in route

**Files:** Modify `src/lib/auth.ts`, `src/lib/api.ts`, `src/app/api/admin-users/route.ts`. Create `src/app/api/admin-users/built-in/route.ts`. Test `tests/routes/admin-users.test.ts`, `tests/routes/built-in-login.test.ts`.

**Interfaces — Consumes:** Tasks 1–2. **Produces:**
- `checkAdminPassword(userId: string, password: string): Promise<boolean>` (`env` or a stored admin); replaces `verifyPassword` and `envAdminEmail`.
- `requireCurrentPassword(body: Body, admin: AdminIdentity): Promise<void>` in `api.ts`.
- `GET /api/admin-users/built-in` → `BuiltInLogin`. `PATCH { enabled, currentPassword }` → `BuiltInLogin`. Errors: not configured 404; built-in turning itself off 400; forced 409; email in use on turn-on 409 (`Delete the admin who uses <email> first`); table missing 503.
- `POST /api/admin-users` refuses the built-in email only while that login is enabled (409).

- [ ] **Step 1: Failing tests:** add / reset / activate without or with a wrong password → 400 and nothing changes, for a built-in and a stored actor; 5 wrong tries across those actions → 429; rename, deactivate, delete need none. Built-in route: 401 without session; fresh status `{ email, enabled: true, forced: false, emailInUse: false }`; built-in turning itself off → 400; off needs the password, revokes built-in sessions, audits; the same email (any case) can then be added and signs in; on → 409 while it exists, 200 after deleting it, old built-in session still 401; forced → 409; production without `ADMIN_*` → `email: null`, on → 404. Update existing tests to send `currentPassword`.
- [ ] **Step 2:** `npx vitest run tests/routes` → Expected: FAIL.
- [ ] **Step 3:** Implement. Validate input before counting a password try; check conflicts after it.
- [ ] **Step 4:** `npx vitest run tests/routes` → Expected: PASS.

### Task 4: Admin screens

**Files:** Create `src/app/admin/_components/BuiltInLoginCard.tsx`, `tests/e2e/built-in-login.spec.ts`. Modify `UsersTab.tsx`, `forms/UserForm.tsx`, `playwright.config.ts`, `tests/e2e/admin-users.spec.ts`.

**Interfaces — Produces:** `BuiltInLoginCard({ login, signedInWithIt, onToggle })`; `ConfirmPasswordForm({ title, note, action, onSave(currentPassword), onCancel })`; `NewUser.currentPassword`; `PasswordForm.onSave(password, currentPassword)`.

- [ ] **Step 1: Failing e2e** (own Playwright project `built-in-login`, `dependencies: ["chromium"]`, because it switches off the login the other specs use): built-in sees the card "On" with Turn off disabled; adds a stored admin (field `Your password *`); that admin turns it off (wrong password alerts); built-in is signed out and cannot log in; the same email is added with a new password and signs in; Turn on is disabled until that user is deleted; after Turn on the built-in login works.
- [ ] **Step 2:** run the two admin specs → Expected: FAIL (no card, no field).
- [ ] **Step 3:** Implement. The card replaces the old "always keeps access" paragraph; "Activate" opens the confirm dialog; reload the status after add and delete.
- [ ] **Step 4:** full `npm run test:e2e` equivalent → Expected: PASS (known flake F-13 aside).

### Task 5: Records

**Files:** `CLAUDE.md` (env table, migrations v1–v10, Auth section, e2e project), `PROJECT_AUDIT.md` (B-22, B-23, B-24 ✅, counts, changelog; after deploy run `/api/seed`).

- [ ] **Step 1:** Update both.
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build` → Expected: clean.
