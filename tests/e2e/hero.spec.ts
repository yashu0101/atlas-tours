import { expect, test } from "@playwright/test";

// The client's real account (sent 2027-01-01). Literal on purpose: the old value was a guess.
const INSTAGRAM = "https://www.instagram.com/atlastoursvns/";

// N-25: "More videos & photos" button in the hero.
test("hero button opens the Atlas Tours Instagram page in a new tab", async ({ page, context }) => {
  // No real request to Instagram from the tests.
  await context.route("https://www.instagram.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Instagram stub</title>" }),
  );
  await page.goto("/");
  const button = page.locator("#home").getByRole("link", { name: /^More videos & photos/ });
  await expect(button).toBeInViewport();

  const popup = page.waitForEvent("popup");
  await button.click();
  await expect(await popup).toHaveURL(INSTAGRAM);
});

test("hero buttons stay clear of the Play video button on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  const hero = page.locator("#home");
  const button = hero.getByRole("link", { name: /^More videos & photos/ });
  await expect(button).toBeVisible();
  const play = hero.getByRole("button", { name: "Play background video" });
  await expect(play).toBeVisible();

  const box = (await button.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  const stats = (await hero.locator(".hero-stats").boundingBox())!;
  expect(stats.y + stats.height).toBeLessThanOrEqual((await play.boundingBox())!.y);
});

test("footer and mobile menu Instagram icons open the same account", async ({ page }) => {
  await page.goto("/");
  const icons = page.locator('a[aria-label*="Instagram"].ft-social, a[aria-label*="Instagram"].mm-social');
  await expect(icons).toHaveCount(2);
  for (const icon of await icons.all()) await expect(icon).toHaveAttribute("href", INSTAGRAM);
});
