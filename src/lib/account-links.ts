import type { AdminUser, PublicAdminUser } from "./types";

/**
 * N-24: links that let an admin choose a password (invite for a new admin, reset for an existing
 * one). Shared by the API and the pages, so nothing here may import server-only code.
 */

export type PasswordLinkKind = "invite" | "reset";

export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
export const RESET_TTL_MS = 60 * 60 * 1000;

/** Shortest admin password, checked by the API and the forms. */
export const MIN_PASSWORD = 12;
/** bcrypt only uses the first 72 bytes. */
export const MAX_PASSWORD_BYTES = 72;

/** Forgot password while Resend is not set up; the page then says what else to do. */
export const EMAIL_OFF = "This website cannot send emails yet";

/** The API's answer to a wrong own password (B-21); the forms show it under the password box. */
export const WRONG_OWN_PASSWORD = "Your current password is incorrect";

/** 200 of `POST /api/admin-users` and `POST /api/admin-users/link`. */
export interface LinkResult {
  user: PublicAdminUser;
  kind: PasswordLinkKind;
  emailSent: boolean;
  expiresAt: string;
  /** Only when the email was not sent: the link, for the admin to pass on. */
  link?: string;
}

/** 200 of `POST /api/auth/password-link`: what the set-password page shows. */
export interface PasswordLinkInfo {
  kind: PasswordLinkKind;
  email: string;
  name: string;
  expiresAt: string;
}

/** When an invited user's link stops working, or null once they have joined. */
export function inviteExpiresAt(user: Pick<AdminUser, "invitedAt">): Date | null {
  return user.invitedAt ? new Date(Date.parse(user.invitedAt) + INVITE_TTL_MS) : null;
}
