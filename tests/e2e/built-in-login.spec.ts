import { expect, test } from "@playwright/test";
import { answerDialogs, BUILT_IN, choosePassword, inviteUser, login, openUsers, reloadUsers } from "./admin-account";

// B-24: the owner turns the built-in (server-settings) login off, uses its email for an ordinary
// admin, and turns it on again. This switches off the login every other spec signs in with, so
// playwright.config.ts runs this file in its own project, after all the others.

test("the built-in login can be turned off, replaced by an ordinary admin, and turned on again", async ({ page, browser }) => {
  answerDialogs(page);
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");
  await openUsers(page);
  const card = page.locator(".adm-card", { hasText: "Built-in login" });
  await expect(card.locator(".badge")).toHaveText("On");
  await expect(card).toContainText("You are signed in with it");
  await expect(card.getByRole("button", { name: "Turn off" })).toBeDisabled();

  const owner = { email: `owner.${Date.now()}@example.com`, password: "owner long password 1" };
  const ownerInvite = await inviteUser(page, "Owner", owner.email, BUILT_IN.password);

  // The added admin turns it off, and has to prove their own password.
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  answerDialogs(ownerPage);
  await choosePassword(ownerPage, ownerInvite, owner.password);
  await login(ownerPage, owner.email, owner.password);
  await ownerPage.waitForURL("**/admin");
  await openUsers(ownerPage);
  const ownerCard = ownerPage.locator(".adm-card", { hasText: "Built-in login" });
  const dialog = ownerPage.getByRole("dialog");
  await ownerCard.getByRole("button", { name: "Turn off" }).click();
  await dialog.getByLabel("Your password *").fill("not my password");
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(`This is not the password for ${owner.email}.`);
  await dialog.getByLabel("Your password *").fill(owner.password);
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerCard.locator(".badge")).toHaveText("Off");

  // Its open session is over and its password is refused.
  await page.reload();
  await page.waitForURL("**/login");
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await expect(page.locator(".lg-error")).toBeVisible();

  // The same email is now an ordinary admin with a password of its own.
  const password = "replacement long password 1";
  const invite = await inviteUser(ownerPage, "Replacement", BUILT_IN.email, owner.password);
  await expect(ownerCard.getByRole("button", { name: "Turn on" })).toBeDisabled();
  await choosePassword(page, invite, password);
  await login(page, BUILT_IN.email, password);
  await page.waitForURL("**/admin");

  // Reactivating asks for a password too; deleting does not, and frees the email again.
  await reloadUsers(ownerPage);
  const replacement = ownerPage.locator(".adm-card", { hasText: "Replacement" });
  await replacement.getByRole("button", { name: "Deactivate" }).click();
  await expect(replacement).toContainText("Inactive");
  await replacement.getByRole("button", { name: "Activate" }).click();
  await dialog.getByLabel("Your password *").fill(owner.password);
  await dialog.getByRole("button", { name: "Activate" }).click();
  await expect(dialog).toBeHidden();
  await expect(replacement).not.toContainText("Inactive");
  await replacement.getByRole("button", { name: "Delete" }).click();
  await expect(replacement).toHaveCount(0);

  await ownerCard.getByRole("button", { name: "Turn on" }).click();
  await dialog.getByLabel("Your password *").fill(owner.password);
  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerCard.locator(".badge")).toHaveText("On");
  await login(page, BUILT_IN.email, BUILT_IN.password);
  await page.waitForURL("**/admin");

  await ownerPage.getByRole("button", { name: "Audit log", exact: true }).click();
  await expect(ownerPage.locator(".adm-table tr", { hasText: "Turned off built-in login" }).first()).toBeVisible();
  await expect(ownerPage.locator(".adm-table tr", { hasText: "Turned on built-in login" }).first()).toBeVisible();
  await ownerContext.close();
});
