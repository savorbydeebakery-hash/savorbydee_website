import { test, expect } from "@playwright/test";
import { fillSignIn } from "./helpers/sign-in";

/**
 * The homepage's "4.6 ★ Google (37) · Swiggy (847)" is Dee's to update as reviews
 * come in (client, 2026-11-11). The save is caught and answered here, so this
 * writes nothing to the live database.
 */
test("the homepage rating and review counts can be edited", async ({ page }) => {
  const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
  test.skip(!email || !password, "Needs the admin login from CI's secrets.");

  await page.goto("/login");
  await fillSignIn(page, email!, password!);
  await Promise.all([
    page.waitForURL(/\/admin/),
    page.locator("form").getByRole("button", { name: /sign in/i }).click(),
  ]);

  const saved: Record<string, unknown>[] = [];
  await page.route("**/rest/v1/site_settings*", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    saved.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });

  await page.goto("/admin/reviews");
  const rating = page.getByLabel("Star rating (1 to 5)");
  await expect(rating).toBeVisible();

  // A rating out of range is refused with a sentence, and nothing is sent.
  await rating.fill("46");
  await page.getByRole("button", { name: "Save rating" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "between 1 and 5" })).toBeVisible();
  expect(saved).toHaveLength(0);

  await rating.fill("4.7");
  await page.getByLabel("Google reviews").fill("41");
  await page.getByLabel("Swiggy ratings").fill("1,203");
  await page.getByRole("button", { name: "Save rating" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect(saved).toEqual([{ review_rating: 4.7, google_review_count: 41, swiggy_review_count: 1203 }]);
});

test("the homepage shows the rating and where it comes from", async ({ page }) => {
  await page.addInitScript(() => { try { sessionStorage.setItem("savor-splash", "1"); } catch {} });
  await page.goto("/");
  const heading = page.getByRole("heading", { name: "Indulgence Approved" });
  await expect(heading).toBeVisible();
  await expect(page.getByText(/Google \(\d[\d,]*\)|Swiggy \(\d[\d,]*\)/).first()).toBeVisible();
});
