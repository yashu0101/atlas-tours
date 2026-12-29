import { expect, type Page } from "@playwright/test";

// Shared by the specs about admin accounts (admin-users, built-in-login, password-links).

export const BUILT_IN = { email: "admin@atlastours.com", password: "admin123" };

export async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
}

export async function openUsers(page: Page) {
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
}

/** The Users list does not follow what happens elsewhere, e.g. someone accepting an invite. */
export async function reloadUsers(page: Page) {
  await page.reload();
  await openUsers(page);
}

/** Accepts confirm() and alert() dialogs and keeps their texts. */
export function answerDialogs(page: Page) {
  const messages: string[] = [];
  page.on("dialog", async (dialog) => { messages.push(dialog.message()); await dialog.accept(); });
  return messages;
}

/**
 * The link in the open "The email was not sent" dialog (email is off in the tests), without its
 * host: in a production build that is the live site.
 */
export async function shownLink(page: Page): Promise<string> {
  const box = page.getByRole("dialog").getByLabel("Link", { exact: true });
  await expect(box).toHaveValue(/\/set-password#token=[\w-]{43}$/);
  const url = new URL(await box.inputValue());
  return url.pathname + url.hash;
}

/** Adds a user on the open Users tab, confirmed with the signed-in admin's password. Returns the invite link. */
export async function inviteUser(page: Page, name: string, email: string, yourPassword: string): Promise<string> {
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name *").fill(name);
  await dialog.getByLabel("Email *").fill(email);
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Send invite to ${email}?`);
  await dialog.getByLabel("Your password *").fill(yourPassword);
  await dialog.getByRole("button", { name: "Send invite" }).click();
  const link = await shownLink(page);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  return link;
}

/** Opening and using links is limited per IP, so everyone who does gets an address of their own. */
export async function setOwnIp(page: Page) {
  const part = () => Math.floor(Math.random() * 250) + 1;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.${part()}.${part()}.${part()}` });
}

/** What the person who got the link does with it. */
export async function choosePassword(page: Page, link: string, password: string) {
  await setOwnIp(page);
  await page.goto(link);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Type it again", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("heading", { name: "Password saved" })).toBeVisible();
}
