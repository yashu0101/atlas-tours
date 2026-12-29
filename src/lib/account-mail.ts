import { formatISTDate } from "@/app/blog/_lib/format-date";
import { SITE_CONFIG } from "./config";
import { getT } from "./i18n";
import { escapeHtml, layout, notifyConfig, sendEmail, type EmailContent } from "./notify";

/**
 * N-24: mails about an admin's own login (invite, reset link, password changed, built-in login).
 * They go only to addresses of stored admins or the built-in login, and need only RESEND_API_KEY
 * and NOTIFY_FROM. Subjects never contain names.
 */

const t = getT("en");
const site = SITE_CONFIG.name;
const HEAD = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
const automated = t("email.ownerFooter", { site });

/** "2 Jan 2027, 00:15" in India. */
function istDateTime(iso: string): string {
  return `${formatISTDate(iso)}, ${new Date(Date.parse(iso) + 330 * 60 * 1000).toISOString().slice(11, 16)}`;
}

interface LinkMail { email: string; link: string; expiresAt: string }

function linkEmail(p: LinkMail & { subject: string; heading: string; intro: string; cta: string; footer: string }): EmailContent {
  const login = t("email.account.loginEmail", { email: p.email });
  const until = t("email.account.linkUntil", { until: istDateTime(p.expiresAt) });
  const href = escapeHtml(p.link);
  const html = layout(
    p.heading,
    `<p>${escapeHtml(p.intro)}</p><p>${escapeHtml(login)}</p>` +
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td bgcolor="#E67E22" style="border-radius:8px;">` +
      `<a href="${href}" style="display:inline-block;padding:13px 24px;font-size:16px;font-weight:700;color:#0A1628;text-decoration:none;">${escapeHtml(p.cta)}</a>` +
      `</td></tr></table><p>${escapeHtml(until)}</p>` +
      `<p style="margin:16px 0 0;font-size:13px;color:#6b5a4a;">${escapeHtml(t("email.account.copyLink"))}</p>` +
      `<p style="margin:4px 0 0;font-size:13px;word-break:break-all;">${href}</p>`,
    p.footer,
    HEAD,
  );
  const text = [p.intro, "", login, "", `${p.cta}:`, p.link, "", until, "", "--", p.footer].join("\n");
  return { subject: p.subject, html, text };
}

function noticeEmail(subject: string, intro: string): EmailContent {
  return { subject, html: layout(subject, `<p>${escapeHtml(intro)}</p>`, automated, HEAD), text: [intro, "", "--", automated].join("\n") };
}

/** `inviter` is the name of the admin who sends it; left out for the built-in login, which has none. */
export function inviteEmail({ inviter, ...link }: LinkMail & { inviter?: string }): EmailContent {
  return linkEmail({
    ...link,
    subject: t("email.account.invite.subject", { site }),
    heading: t("email.account.invite.heading"),
    intro: inviter ? t("email.account.invite.intro", { inviter, site }) : t("email.account.invite.introNoName", { site }),
    cta: t("email.account.invite.cta"),
    footer: t("email.account.invite.footer"),
  });
}

export function resetEmail(link: LinkMail): EmailContent {
  return linkEmail({
    ...link,
    subject: t("email.account.reset.subject", { site }),
    heading: t("email.account.reset.heading"),
    intro: t("email.account.reset.intro"),
    cta: t("email.account.reset.cta"),
    footer: t("email.account.reset.footer"),
  });
}

export const passwordChangedEmail = (email: string) =>
  noticeEmail(t("email.account.changed.subject"), t("email.account.changed.intro", { email }));

export const builtInLoginEmail = () => noticeEmail(t("email.account.builtIn.subject"), t("email.account.builtIn.intro"));

/**
 * True when Resend accepted the mail; never throws. `unique` tells this mail from an earlier one
 * of the same `tag`: Resend silently drops a repeated idempotency key for 24 h.
 */
export async function sendAccountEmail(to: string, mail: EmailContent, tag: string, unique: string): Promise<boolean> {
  const cfg = notifyConfig();
  return cfg !== null && sendEmail(cfg, mail, { to: [to], idempotencyKey: `account-${tag}-${unique}`, tag: `account/${tag}` });
}
