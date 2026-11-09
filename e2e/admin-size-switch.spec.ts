import { test, expect } from "@playwright/test";
import { fillSignIn } from "./helpers/sign-in";

/**
 * A size can be switched off on its own, like an add-on (client, 2026-11-09). The save
 * is caught and answered here, so this writes nothing to the live database.
 */
test("a weight can be switched off, and is saved as off", async ({ page }) => {
  const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
  test.skip(!email || !password, "Needs the admin login from CI's secrets.");

  await page.goto("/login");
  await fillSignIn(page, email!, password!);
  await Promise.all([
    page.waitForURL(/\/admin/),
    page.locator("form").getByRole("button", { name: /sign in/i }).click(),
  ]);

  const saved: { price_options?: { label: string; is_active?: boolean }[] }[] = [];
  await page.route("**/rest/v1/menu_items*", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    saved.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });

  await page.goto("/admin/menu-items");
  await page.locator("button", { hasText: /edit/i }).first().click();
  await expect(page.getByRole("heading", { name: "Edit Menu Item" })).toBeVisible();

  // A size of our own, so this works whatever the first item happens to be.
  await page.getByRole("button", { name: "Add a row to Weight / size prices" }).click();
  const names = page.locator('[aria-label^="Weight / size prices name, row"]');
  await names.last().fill("E2E size");
  await page.locator('[aria-label^="Weight / size prices Price"]').last().fill("1");
  const shown = page.getByRole("checkbox", { name: "Show E2E size to customers" });
  await expect(shown).toBeChecked();
  await shown.uncheck();

  await page.getByRole("button", { name: /^Save/ }).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  expect(saved[0].price_options).toContainEqual({ label: "E2E size", price: 100, is_active: false });
  // Sizes nobody touched are saved exactly as they were, with no switch written.
  for (const option of saved[0].price_options ?? []) {
    if (option.label !== "E2E size") expect(option.is_active).not.toBe(false);
  }
});
