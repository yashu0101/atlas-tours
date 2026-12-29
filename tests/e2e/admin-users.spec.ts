import { expect, test } from "@playwright/test";
import { answerDialogs, BUILT_IN, choosePassword, inviteUser, login, openUsers, reloadUsers, shownLink } from "./admin-account";

// N-8: multiple admins. The built-in (env) admin invites a user, who sets a password (N-24) and
// logs in in a separate browser context, then the env admin deactivates them: their open session
// stops working and they can no longer log in. (No "sign out all devices" here: for the env admin
// it would also end the sessions of the other e2e tests running in parallel.)

test("admin can add a user who can log in, then deactivate them", async ({ page, browser }) => {
  const alerts: string[] = [];
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "confirm") return dialog.accept();
    alerts.push(dialog.message());
    return dialog.dismiss();
  });

  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");
  await openUsers(page);

  const email = `e2e.${Date.now()}@example.com`;
  const password = "e2e long password 123";
  const link = await inviteUser(page, "E2E Admin", email, BUILT_IN.password);
  const card = page.locator(".adm-card", { hasText: email });
  await expect(card.locator(".badge")).toHaveText("Invited");
  await expect(card).toContainText("Link works until");

  // The new user sets a password and logs in (own browser context = own cookie jar), and sees
  // themselves as "You".
  const other = await browser.newContext();
  const userPage = await other.newPage();
  userPage.on("dialog", (d) => d.dismiss());
  await choosePassword(userPage, link, password);
  await reloadUsers(page);
  await expect(card.locator(".badge")).toHaveText("Active");
  await expect(card).toContainText("Never logged in");
  await login(userPage, email, password);
  await userPage.waitForURL("**/admin");
  await userPage.getByRole("button", { name: "Users", exact: true }).click();
  const selfCard = userPage.locator(".adm-card", { hasText: email });
  await expect(selfCard).toContainText("You");
  await expect(selfCard.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  await expect(selfCard.getByRole("button", { name: "Delete" })).toHaveCount(0);

  // Their login shows up in the audit log.
  await page.getByRole("button", { name: "Audit log", exact: true }).click();
  await expect(page.locator(".adm-table tr", { hasText: email }).filter({ hasText: "Logged in" }).first()).toBeVisible();

  // The env admin deactivates them.
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await card.getByRole("button", { name: "Deactivate" }).click();
  await expect(card).toContainText("Inactive");

  // Their session is revoked: the next admin request sends them to the login page...
  await userPage.reload();
  await userPage.waitForURL("**/login");
  // ...and they cannot log back in.
  await login(userPage, email, password);
  await expect(userPage.locator(".lg-error")).toBeVisible();
  expect(userPage.url()).toContain("/login");
  await other.close();

  // The deactivation is in the audit log.
  await page.getByRole("button", { name: "Audit log", exact: true }).click();
  await expect(page.locator(".adm-table tr", { hasText: "Admin user" }).filter({ hasText: "active" }).first()).toBeVisible();

  expect(alerts, `unexpected alert() dialogs: ${alerts.join(" | ")}`).toEqual([]);
});

test("changing your own password asks for the current one; a reset link signs the user out", async ({ page, browser }) => {
  const adminAlerts = answerDialogs(page);
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");
  await openUsers(page);

  const email = `e2e.pw.${Date.now()}@example.com`;
  const password = "e2e long password 123";
  const invite = await inviteUser(page, "E2E Password", email, BUILT_IN.password);

  const other = await browser.newContext();
  const userPage = await other.newPage();
  const userAlerts = answerDialogs(userPage);
  await choosePassword(userPage, invite, password);
  await login(userPage, email, password);
  await userPage.waitForURL("**/admin");
  await openUsers(userPage);
  await userPage.locator(".adm-card", { hasText: email }).getByRole("button", { name: "Change password" }).click();
  const own = userPage.getByRole("dialog");

  // The note lines up with the fields instead of touching the dialog edge. Measured after the
  // dialog's entrance animation (a slight scale) has finished.
  await own.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
  const note = await own.getByText("Your other devices will be signed out").boundingBox();
  const field = await own.getByLabel(/^New password/).boundingBox();
  expect.soft(note!.x).toBeCloseTo(field!.x, 0);

  // A wrong current password: the error is under the box, which has the focus, and nothing typed is lost.
  const changed = "e2e changed password 456";
  const current = own.getByLabel("Current password *");
  await current.fill("not my password");
  await own.getByLabel(/^New password/).fill(changed);
  await own.getByLabel("Repeat new password *").fill(changed);
  await own.getByRole("button", { name: "Save password" }).click();
  await expect(own.getByRole("alert")).toHaveText(`This is not the password for ${email}.`);
  await expect(current).toBeFocused();
  await expect(current).toHaveAttribute("aria-invalid", "true");
  await expect(own.getByLabel(/^New password/)).toHaveValue(changed);

  await current.fill(password);
  await own.getByRole("button", { name: "Save password" }).click();
  await expect(userPage.locator(".adm-notice")).toHaveText("Your password was changed.");
  await expect(own).toBeHidden();

  // Sending someone a reset link asks for your own password, not theirs.
  await reloadUsers(page);
  await page.locator(".adm-card", { hasText: email }).getByRole("button", { name: "Send reset link to E2E Password" }).click();
  const reset = page.getByRole("dialog");
  await expect(reset.getByLabel("Current password *")).toHaveCount(0);
  await expect(reset.getByLabel(/^New password/)).toHaveCount(0);
  await reset.getByLabel("Your password *").fill(BUILT_IN.password);
  await reset.getByRole("button", { name: "Send reset link" }).click();
  const link = await shownLink(page);

  // The link alone changes nothing; using it ends their open session.
  await reloadUsers(userPage);
  const resetPage = await other.newPage();
  await choosePassword(resetPage, link, "e2e reset password 789");
  await userPage.reload();
  await userPage.waitForURL("**/login");
  await login(userPage, email, "e2e reset password 789");
  await userPage.waitForURL("**/admin");
  await other.close();

  expect([...adminAlerts, ...userAlerts], "unexpected dialogs").toEqual([]);
});

test("on a phone, every admin section is reachable from the Menu button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");

  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await expect(menu).toBeInViewport();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  const users = page.getByRole("button", { name: "Users", exact: true });
  await expect(users).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Audit log", exact: true })).toBeInViewport({ ratio: 1 });

  // Picking a section closes the menu and leaves that section visible in the strip.
  await users.click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(users).toBeInViewport({ ratio: 1 });

  // The header stays compact when the page is shorter than the screen.
  await page.setViewportSize({ width: 390, height: 2000 });
  expect((await page.locator(".adm-side").boundingBox())!.height).toBeLessThan(130);
  await page.setViewportSize({ width: 390, height: 844 });

  // Escape closes it too, and the desktop sidebar has no Menu button.
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(menu).toBeHidden();
});
