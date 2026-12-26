import { expect, test } from '@playwright/test';
import { SPICY, confirm, expectAccessible, openBill, say, settled, startAsGuest } from './helpers.ts';

test('a dropped connection resumes the same turn and orders once', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  const attempts: (string | undefined)[] = [];
  await page.route('**/api/chat/*/turns', async (route) => {
    attempts.push(route.request().headers()['last-event-id']);
    if (attempts.length > 1) return route.continue();
    // The server does all the work, but the browser sees only the first event before the line drops.
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: `${body.split('\n\n')[0]}\n\n` });
  });
  await confirm(page).click();
  await expect(page.locator('.order')).toHaveCount(1);
  expect(attempts).toEqual([undefined, '0']);
  await page.reload();
  await expect(page.locator('.order')).toHaveCount(1);
});

test('two quick presses are one approval', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  let turns = 0;
  page.on('request', (request) => void (turns += Number(request.method() === 'POST' && request.url().endsWith('/turns'))));
  await confirm(page).dblclick();
  await expect(page.locator('.order')).toHaveCount(1);
  expect(turns).toBe(1);
});

test('says so when the server cannot be reached, and recovers', async ({ page }) => {
  await startAsGuest(page);
  await page.route('**/api/chat', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('cannot be reached');
  await expectAccessible(page);
  await page.unroute('**/api/chat');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'What are you craving?' })).toBeVisible();
});

test('shows when the browser is offline', async ({ page, context }) => {
  await startAsGuest(page);
  await context.setOffline(true);
  await expect(page.getByText('You are offline')).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('You are offline')).toHaveCount(0);
});

test('an expired bill cannot be confirmed', async ({ page }) => {
  await startAsGuest(page);
  await page.clock.install();
  await say(page, SPICY);
  await expect(confirm(page)).toBeVisible();
  await page.clock.fastForward('05:01');
  await expect(confirm(page)).toHaveCount(0);
  await expect(openBill(page)).toContainText('This bill expired. Nothing was ordered.');
  await page.getByRole('button', { name: 'Get a new one' }).click();
  await settled(page);
  await expect(page.locator('.order')).toHaveCount(0);
});

test('works from the keyboard alone', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  await expect(confirm(page)).toBeVisible();
  for (let i = 0; i < 30 && !(await confirm(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Shift+Tab');
  await expect(confirm(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.order')).toHaveCount(1);
  await page.getByRole('button', { name: 'Account' }).press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Account' })).toBeFocused();
});
