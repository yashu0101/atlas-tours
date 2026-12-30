import { expect, test, type Page } from "@playwright/test";
import { answerDialogs, BUILT_IN, choosePassword, inviteUser, login, openUsers, reloadUsers, shownLink, setOwnIp } from "./admin-account";

// N-24: invites, reset links and "Forgot password". Email is off for the test server, so the admin
// is shown each link to pass on, and the forgot-password page says it cannot send any.

async function openUsersAsBuiltIn(page: Page) {
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");
  await openUsers(page);
}
const deadLink = (page: Page) => page.getByRole("heading", { name: "This link no longer works" });

test("an invited person sets their own password with the link, which then stops working", async ({ page, context, browser }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openUsersAsBuiltIn(page);
  const email = `invited.${Date.now()}@example.com`;
  const password = "a short sentence works";

  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await dialog.getByLabel("Name *").fill("Asha Verma");
  await dialog.getByLabel("Email *").fill(email);
  await dialog.getByRole("button", { name: "Next" }).click();
  const confirm = page.getByRole("dialog", { name: `Send invite to ${email}?` });
  await expect(confirm.getByText(`You are signed in as ${BUILT_IN.email}. Type that password.`)).toBeVisible();
  // A-12: "current-password" made Chrome fill in a login saved for this address, hidden behind dots.
  await expect(confirm.getByLabel("Your password *")).toHaveAttribute("autocomplete", "off");
  await confirm.getByLabel("Your password *").fill(BUILT_IN.password);
  await confirm.getByRole("button", { name: "Send invite" }).click();

  const copy = page.getByRole("dialog", { name: "The email was not sent" });
  await expect(copy).toContainText(`Copy this link and send it to ${email} yourself. It works once, for 3 days.`);
  const link = await shownLink(page);
  await copy.getByRole("button", { name: "Copy link" }).click();
  await expect(copy.getByText("Link copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await copy.getByLabel("Link", { exact: true }).inputValue());
  await copy.getByRole("button", { name: "Done" }).click();
  await expect(copy).toBeHidden();
  const card = page.locator(".adm-card", { hasText: email });
  await expect(card.locator(".badge")).toHaveText("Invited");
  // Its colour and case: "Invite expired" must not become "Invite Expired".
  await expect(card.locator(".badge")).toHaveCSS("text-transform", "none");
  await expect(card.getByRole("button", { name: "Resend invite to Asha Verma" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Cancel invite for Asha Verma" })).toBeVisible();

  const other = await browser.newContext();
  const invited = await other.newPage();
  await setOwnIp(invited);
  await invited.goto(link);
  await expect(invited.getByRole("heading", { name: "Set your password" })).toBeVisible();
  await expect(invited.getByText(email)).toBeVisible();
  const first = invited.getByLabel("New password", { exact: true });
  const second = invited.getByLabel("Type it again", { exact: true });
  const save = invited.getByRole("button", { name: "Save password" });

  await first.fill("too short");
  await save.click();
  await expect(first).toHaveAccessibleDescription(/Use at least 12 characters/);
  await expect(first).toBeFocused();
  await first.fill(password);
  await second.fill(`${password}!`);
  await save.click();
  await expect(second).toHaveAccessibleDescription("The passwords do not match.");
  // One button shows both.
  await invited.getByRole("button", { name: "Show password" }).click();
  await expect(first).toHaveAttribute("type", "text");
  await expect(second).toHaveAttribute("type", "text");

  // A reload does not lose the link; only a saved password uses it up.
  await invited.reload();
  await first.fill(password);
  await second.fill(password);
  await save.click();
  await expect(invited.getByRole("heading", { name: "Password saved" })).toBeVisible();
  expect(new URL(invited.url()).hash).toBe("");
  await invited.getByRole("link", { name: "Go to login" }).click();
  await invited.waitForURL("**/login");
  await login(invited, email, password);
  await invited.waitForURL("**/admin");

  await invited.goto(link);
  await expect(deadLink(invited)).toBeVisible();
  await invited.getByRole("link", { name: "Get a new link" }).click();
  await expect(invited.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
  await other.close();
});

test("a likely misspelt address must be answered before the invite goes on", async ({ page }) => {
  await openUsersAsBuiltIn(page);
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name *").fill("Asha Verma");
  await dialog.getByLabel("Email *").fill("asha@gamil.com");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByText("Did you mean asha@gmail.com?")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Next" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Use this" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Send invite to asha@gmail.com?");

  // Back keeps what was typed.
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel("Name *")).toHaveValue("Asha Verma");
  await expect(dialog.getByLabel("Email *")).toHaveValue("asha@gmail.com");
  await dialog.getByLabel("Email *").fill("asha@gmail.con");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: "Keep mine" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Send invite to asha@gmail.con?");
});

test("a refused invite says why under the password box and keeps what was typed", async ({ page }) => {
  const alerts: string[] = [];
  page.on("dialog", async (d) => { alerts.push(d.message()); await d.accept(); });
  await openUsersAsBuiltIn(page);
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name *").fill("Second Built-in");
  await dialog.getByLabel("Email *").fill(BUILT_IN.email);
  await dialog.getByRole("button", { name: "Next" }).click();

  const yours = dialog.getByLabel("Your password *");
  await yours.fill("not my password");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(`This is not the password for ${BUILT_IN.email}.`);
  await expect(yours).toBeFocused();
  await expect(yours).toHaveValue("not my password");

  await yours.fill(BUILT_IN.password);
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(dialog.getByRole("alert")).toContainText("belongs to the built-in admin account");
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel("Name *")).toHaveValue("Second Built-in");
  await expect(dialog.getByLabel("Email *")).toHaveValue(BUILT_IN.email);
  expect(alerts).toEqual([]);
});

test("an admin sends a reset link to someone who can already sign in", async ({ page, browser }) => {
  // Without a clipboard "Copy link" selects the link instead.
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await openUsersAsBuiltIn(page);
  const email = `reset.${Date.now()}@example.com`;
  const invite = await inviteUser(page, "Ravi Kumar", email, BUILT_IN.password);
  const other = await browser.newContext();
  const ravi = await other.newPage();
  await choosePassword(ravi, invite, "the first long password");
  await reloadUsers(page);

  const dialog = page.getByRole("dialog");
  const sendResetLink = async () => {
    await page.locator(".adm-card", { hasText: email }).getByRole("button", { name: "Send reset link to Ravi Kumar" }).click();
    await dialog.getByLabel("Your password *").fill(BUILT_IN.password);
    await dialog.getByRole("button", { name: "Send reset link" }).click();
    await expect(dialog).toContainText("It works once, for 1 hour.");
    return shownLink(page);
  };
  const older = await sendResetLink();
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await expect(dialog.getByText("The link is selected.")).toBeVisible();
  expect(await dialog.getByLabel("Link", { exact: true }).evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!)))
    .toContain(older);
  await dialog.getByRole("button", { name: "Done" }).click();
  const newer = await sendResetLink();

  // Only the newest link works. It is opened in the tab that still shows the older one.
  await ravi.goto(older);
  await expect(deadLink(ravi)).toBeVisible();
  await ravi.goto(newer);
  await expect(ravi.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await choosePassword(ravi, newer, "the second long password");
  await login(ravi, email, "the second long password");
  await ravi.waitForURL("**/admin");
  await other.close();
});

test("forgot password says so when the website cannot send emails", async ({ page }) => {
  await setOwnIp(page);
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
  await expect(page).toHaveTitle(/^Forgot password/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await page.getByLabel("Email").fill("someone@example.com");
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.locator(".lg-error")).toHaveText(
    "This website cannot send emails yet. Ask another admin to open Users and press Send reset link.");
  await expect(page.getByLabel("Email")).toHaveValue("someone@example.com");
});

test("forgot password answers the same for every address once emails are on", async ({ page }) => {
  await page.route("**/api/auth/forgot-password", route => route.fulfill({ json: { success: true } }));
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill("someone@example.com");
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeFocused();
  await expect(page.getByText("If someone@example.com is an admin login, a link is on its way.")).toBeVisible();
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(page.getByLabel("Email")).toBeFocused();
});

test("forgot password passes on that the database needs updating", async ({ page }) => {
  const error = "The database needs updating first: run POST /api/seed";
  await page.route("**/api/auth/forgot-password", route => route.fulfill({ status: 503, json: { error } }));
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill("someone@example.com");
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.locator(".lg-error")).toHaveText(error);
});

test("once emails are on: sent, resent and cancelled invites, and a reset link", async ({ page, browser }) => {
  // The server makes every link; only its answer is changed to the one it gives when the mail went out.
  const links: string[] = [];
  await page.route(/\/api\/admin-users(\/link)?$/, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    const { link, ...result } = await response.json();
    const url = new URL(link);
    links.push(url.pathname + url.hash);
    await route.fulfill({ response, json: { ...result, emailSent: true } });
  });
  const messages = answerDialogs(page);
  await openUsersAsBuiltIn(page);
  const dialog = page.getByRole("dialog");
  const notice = page.locator(".adm-notice");
  const confirmWith = async (button: string) => {
    await dialog.getByLabel("Your password *").fill(BUILT_IN.password);
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog).toBeHidden();
  };
  const invite = async (name: string, email: string) => {
    await page.getByRole("button", { name: "Add user" }).click();
    await dialog.getByLabel("Name *").fill(name);
    await dialog.getByLabel("Email *").fill(email);
    await dialog.getByRole("button", { name: "Next" }).click();
    await confirmWith("Send invite");
  };
  const cardOf = (email: string) => page.locator(".adm-card", { hasText: email });
  const [stays, goes] = [`stays.${Date.now()}@example.com`, `goes.${Date.now()}@example.com`];

  await invite("Stays Here", stays);
  await expect(notice).toHaveText(`Invite sent to ${stays}. Not there in 5 minutes? Check the spelling and the Spam folder.`);
  await expect(cardOf(stays).locator(".badge")).toHaveText("Invited");
  await page.getByRole("button", { name: "Resend invite to Stays Here" }).click();
  await expect(dialog.getByRole("heading")).toHaveText(`Resend the invite to ${stays}?`);
  await expect(notice).toBeHidden();
  await confirmWith("Resend invite");
  await expect(notice).toContainText(`Invite sent to ${stays}.`);
  expect(links).toHaveLength(2);

  await invite("Goes Away", goes);
  await page.getByRole("button", { name: "Cancel invite for Goes Away" }).click();
  await expect(cardOf(goes)).toHaveCount(0);
  expect(messages).toEqual([`Cancel the invite for ${goes}? The link they were sent stops working.`]);

  // Accepted while this list still says "Invited": cancelling must not delete a working login.
  const other = await browser.newContext();
  const invited = await other.newPage();
  await invited.goto(links[0]);
  await expect(deadLink(invited)).toBeVisible();
  await choosePassword(invited, links[1], "a long enough password");
  await other.close();
  await page.getByRole("button", { name: "Cancel invite for Stays Here" }).click();
  await expect(notice).toHaveText(`${stays} has already accepted the invite.`);
  await expect(cardOf(stays).locator(".badge")).toHaveText("Active");

  await page.getByRole("button", { name: "Send reset link to Stays Here" }).click();
  await confirmWith("Send reset link");
  await expect(notice).toHaveText(`Reset link sent to ${stays}. Not there in 5 minutes? Check the Spam folder.`);
});

test("someone added although the answer got lost shows up in the list", async ({ page }) => {
  const messages = answerDialogs(page);
  await openUsersAsBuiltIn(page);
  await page.route("**/api/admin-users", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  const email = `lost.${Date.now()}@example.com`;
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name *").fill("Lost Answer");
  await dialog.getByLabel("Email *").fill(email);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByLabel("Your password *").fill(BUILT_IN.password);
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Could not reach the server");
  await expect(page.locator(".adm-card", { hasText: email }).locator(".badge")).toHaveText("Invited");
  expect(messages).toEqual([]);
});

test("a link that could not be checked can be tried again", async ({ page }) => {
  await setOwnIp(page);
  let offline = true;
  await page.route("**/api/auth/password-link", route => (offline ? route.abort() : route.fallback()));
  await page.goto(`/set-password#token=${"y".repeat(43)}`);
  await expect(page.getByRole("heading", { name: "Your link could not be checked" })).toBeVisible();
  await expect(page.getByText("Could not reach the server.")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(deadLink(page)).toBeVisible();
});

test("an invalid link shows the expired state", async ({ page }) => {
  await setOwnIp(page);
  const checks: string[] = [];
  page.on("request", r => { if (r.url().endsWith("/api/auth/password-link")) checks.push(r.url()); });

  // No token, or not one of ours: nothing to ask the server.
  await page.goto("/set-password");
  await expect(deadLink(page)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await page.goto("/set-password#token=short");
  await expect(deadLink(page)).toBeVisible();
  expect(checks).toEqual([]);

  await page.goto(`/set-password#token=${"x".repeat(43)}`);
  await expect.poll(() => checks.length).toBeGreaterThan(0);
  await expect(deadLink(page)).toBeVisible();
});

test("nothing scrolls sideways on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openUsersAsBuiltIn(page);
  const email = `averyveryverylongadminaddress.${Date.now()}@atlastravelvns-example.com`;
  const link = await inviteUser(page, "Venkatanarasimharajuvaripeta Subrahmanyam", email, BUILT_IN.password);
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  const card = page.locator(".adm-card", { hasText: email });
  const buttonsInside = () => card.evaluate(el => {
    const edge = el.getBoundingClientRect().right;
    return [...el.querySelectorAll("button")].map(b => b.getBoundingClientRect().right <= edge - 10);
  });
  expect(await sideways()).toBe(0);
  expect(await buttonsInside()).toEqual([true, true]);

  await setOwnIp(page);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Set your password" })).toBeVisible();
  expect(await sideways()).toBe(0);

  // Three buttons once they have joined.
  await choosePassword(page, link, "a long enough password");
  expect(await sideways()).toBe(0);
  await page.goto("/admin");
  await openUsers(page);
  await expect(card.getByRole("button")).toHaveCount(3);
  expect(await sideways()).toBe(0);
  expect(await buttonsInside()).toEqual([true, true, true]);
});
