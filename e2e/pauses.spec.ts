import { test, expect } from "@playwright/test";
import { fillSignIn } from "./helpers/sign-in";

/**
 * Pausing preorders and custom cake requests, with a notice for each (client,
 * 2026-12-20). The save is caught and answered here, so this never pauses the
 * live site.
 */
test("the pauses and the photo note are saved from Settings", async ({ page }) => {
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

  await page.goto("/admin/settings");
  await page.getByRole("button", { name: "Pauses & Notices" }).click();

  const preorders = page.getByLabel("Pause preorders");
  // Migration 00061 not applied on this database: nothing to switch, so nothing to test.
  test.skip(await preorders.isDisabled(), "Migration 00061 is not applied here.");

  await preorders.check();
  await page.getByLabel("Notice for customers (preorders)").fill("Christmas preorders are closed. Back 2 January.");
  await page.getByLabel("Pause custom cake requests").check();
  await page.getByLabel("Notice for customers (custom cakes)").fill("");
  await page.getByLabel("Photo note").fill("");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText("Saved!").first()).toBeVisible();

  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    preorders_paused: true,
    preorders_paused_message: "Christmas preorders are closed. Back 2 January.",
    custom_cakes_paused: true,
    custom_cakes_paused_message: null,
    image_disclaimer: "",
  });
});
