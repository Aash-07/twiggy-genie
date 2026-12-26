import { type Page, expect, test } from '@playwright/test';
import { SPICY, confirm, expectAccessible, openBill, say, startAsGuest } from './helpers.ts';

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const width of [320, 412]) {
  test(`orders on a ${width}px screen, with the cart in a drawer`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/');
    await noSidewaysScroll(page);
    await startAsGuest(page, { allergies: ['Peanut', 'Tree nut', 'Dairy'] });
    await noSidewaysScroll(page);
    await say(page, SPICY);
    await expect(confirm(page)).toBeVisible();
    await noSidewaysScroll(page);
    await expectAccessible(page);

    const bar = page.getByRole('button', { name: /item in your cart/ });
    await bar.click();
    const drawer = page.getByRole('dialog', { name: 'Your cart' });
    await expect(drawer).toBeVisible();
    await expectAccessible(page);
    await drawer.getByRole('button', { name: 'See the bill waiting for your yes' }).click();
    await expect(drawer).toHaveCount(0);
    await expect(openBill(page)).toBeInViewport();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    await confirm(page).click();
    await expect(page.locator('.order')).toBeVisible();
    await expect(bar).toHaveCount(0);
    await noSidewaysScroll(page);
  });
}
