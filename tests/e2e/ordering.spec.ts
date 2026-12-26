import { expect, test } from '@playwright/test';
import { SPICY, confirm, expectAccessible, openBill, say, startAsGuest } from './helpers.ts';

test('asks for diet and allergies before it starts', async ({ page }) => {
  await page.goto('/');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Start ordering' }).click();
  await expect(page.getByRole('alert')).toHaveText('Choose what you eat.');
  await page.getByRole('radio', { name: 'Jain' }).check();
  await page.getByRole('button', { name: 'Start ordering' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose your allergies');
});

test('orders after one yes, follows the delivery, and survives a reload', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && !message.text().includes('401') && problems.push(message.text()));
  await startAsGuest(page, { allergies: ['Peanut'] });
  await expect(page.locator('.rules')).toHaveText('Genie orders veg food with no peanut, up to ₹500, to 12 Lake Road, Bengaluru.');
  await say(page, SPICY);

  const bill = openBill(page);
  await expect(bill).toContainText('no peanut listed');
  await expect(bill).toContainText('Estimate, measured from the city centre');
  await expect(bill).not.toContainText('Lake Road');
  await expect(confirm(page)).toHaveCount(1);
  await page.getByText('How Genie worked this out').click();
  const trace = page.locator('.trace');
  await expect(trace).toContainText('search_restaurants');
  await expect(trace).toContainText('max_total: 300');
  await expect(trace).toContainText('preview_order');
  await expectAccessible(page);

  await confirm(page).click();
  const order = page.locator('.order');
  await expect(order).toContainText(/Order TG-/);
  await expect(page.locator('.bill-closed')).toContainText('You confirmed this bill.');
  await expect(page.getByLabel('Your cart')).toContainText('Nothing yet');
  // The original receipt moves on, and each update appears once in the chat.
  await expect(order.locator('.stamp')).toHaveText('Delivered', { timeout: 20_000 });
  await expect(page.locator('.update')).toHaveCount(4);
  await expectAccessible(page);

  await page.reload();
  await expect(page.locator('.order .stamp')).toHaveText('Delivered');
  await expect(page.locator('.order')).toHaveCount(1);
  await expect(page.locator('.update')).toHaveCount(4);
  await expect(page.locator('.said')).toHaveText([/something spicy/]);

  await page.getByRole('button', { name: 'Orders' }).click();
  await expect(page.getByRole('dialog')).toContainText('Your usual');
  await page.getByRole('button', { name: 'Ask for my usual' }).click();
  await expect(openBill(page)).toBeVisible();
  await expect(page.locator('.order')).toHaveCount(1);
  expect(problems).toEqual([]);
});

test('a cart change over the limit is refused with the sum, and a real change closes the bill', async ({ page }) => {
  await startAsGuest(page, { allergies: ['Peanut'] });
  await say(page, SPICY);
  const cart = page.getByLabel('Your cart');
  await cart.getByRole('button', { name: 'One more' }).click();
  await expect(cart.getByRole('alert')).toContainText(/you asked for under ₹300/);
  await expect(cart.getByRole('group', { name: /^Quantity of/ }).getByRole('status')).toHaveText('1');
  await expect(confirm(page)).toBeEnabled();

  await cart.getByRole('button', { name: 'Drop these limits' }).click();
  await expect(confirm(page)).toHaveCount(0);
  await expect(page.locator('.bill-closed')).toContainText('no longer counts');
  await cart.getByRole('button', { name: 'Review the bill' }).click();
  await expect(confirm(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.bill-closed').last()).toContainText('You cancelled this bill. Nothing was ordered.');
  await expect(page.locator('.order')).toHaveCount(0);
});

test('above ₹2,000 one yes is not enough', async ({ page }) => {
  await startAsGuest(page, { city: 'Pune', budget: 3000 });
  await say(page, 'order 21 fruit custard');
  await expect(openBill(page)).toContainText('Orders above ₹2,000 need two approvals. This is the first.');
  await confirm(page).click();
  const second = page.getByRole('button', { name: /^Confirm ₹[\d,]+ again$/ });
  await expect(second).toBeVisible();
  await expect(openBill(page)).toContainText('Nothing is ordered yet.');
  await expect(page.locator('.order')).toHaveCount(0);
  await second.click();
  await expect(page.locator('.order')).toHaveCount(1);
});

test('typed words approve only a plain yes', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  await say(page, 'yes, but make it two');
  // Two would break the ₹300 limit, so the unchanged bill is offered again and nothing is ordered.
  await expect(page.locator('.turn').last()).toContainText('₹300');
  await expect(page.locator('.order')).toHaveCount(0);
  await expect(confirm(page)).toHaveCount(1);
  await say(page, 'haan');
  await expect(page.locator('.order')).toHaveCount(1);
});

test('new rules close the bill and flag what no longer fits', async ({ page }) => {
  await startAsGuest(page);
  await say(page, 'order paneer butter masala');
  await expect(openBill(page)).toBeVisible();
  await page.getByRole('button', { name: /^Allergies: nothing to avoid/ }).click();
  await expect(page.getByRole('checkbox', { name: 'Peanut' })).toBeFocused();
  await expectAccessible(page);
  await page.getByRole('checkbox', { name: 'Dairy' }).check();
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(page.locator('.rules')).toContainText('no dairy');
  await expect(confirm(page)).toHaveCount(0);
  const cart = page.getByLabel('Your cart');
  await expect(cart).toContainText(/dairy/);
  await expect(cart.getByRole('button', { name: 'Review the bill' })).toBeDisabled();
});

test('choices never touch the cart until one is picked', async ({ page }) => {
  await startAsGuest(page);
  await say(page, 'show me spicy veg options');
  await expect(page.locator('.options > li')).toHaveCount(3);
  await expect(page.getByLabel('Your cart')).toContainText('Nothing yet');
  await expectAccessible(page);
  await page.getByRole('button', { name: /^Choose/ }).first().click();
  await expect(openBill(page)).toBeVisible();
});

test('an order can be cancelled from its receipt while there is time', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  await confirm(page).click();
  const cancel = page.getByRole('button', { name: 'Cancel this order' });
  await cancel.click();
  await expect(page.locator('.stamp')).toHaveText('Cancelled');
  await expect(page.locator('.update')).toContainText(['Cancelled']);
  await expect(cancel).toHaveCount(0);
});
