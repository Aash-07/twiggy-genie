import { type Page, expect, test } from '@playwright/test';
import { confirm, expectAccessible, openBill, say, startAsGuest } from './helpers.ts';

/** Riya starts an order and shares it. Returns the link she would send. */
async function share(host: Page, budget = 1200): Promise<string> {
  await startAsGuest(host, { budget });
  await say(host, 'order a masala dosa');
  await expect(confirm(host)).toBeVisible();
  await host.getByRole('button', { name: 'Let friends add to this order' }).click();
  const link = host.getByLabel('Link for friends');
  await expect(link).toHaveValue(/\/join#[0-9a-f-]{36}\.[\w-]{43}$/);
  return link.inputValue();
}
/** A friend opens the link with no account and says what they do not eat. */
async function join(friend: Page, link: string, { diet = 'Jain', allergy = 'Gluten' } = {}) {
  await friend.goto(link);
  await expect(friend.getByText('A friend wants to order with you.')).toBeVisible();
  await friend.getByRole('radio', { name: diet }).check();
  await friend.getByRole('checkbox', { name: allergy }).check();
  await friend.getByLabel('City').selectOption('Bengaluru');
  await friend.getByLabel('Delivery address').fill('4 Hill View');
  await friend.getByRole('button', { name: 'See the menu' }).click();
  await expect(friend.getByRole('heading', { level: 1, name: /order from/ })).toBeVisible();
}

test('a friend adds a dish, the open bill closes, and only the host orders', async ({ page: host, browser }) => {
  const link = await share(host);
  await expectAccessible(host);
  const context = await browser.newContext();
  const friend = await context.newPage();
  await join(friend, link);

  // A Jain, gluten-free friend is not offered the host's dosa. Nothing on the page can confirm or pay.
  await expect(friend.getByRole('button', { name: /^Add Masala Dosa/ })).toHaveCount(0);
  await expect(friend.getByRole('button', { name: /confirm|review|bill/i })).toHaveCount(0);
  const vada = friend.getByRole('button', { name: /^Add Medu Vada/ }).first();
  await vada.click();
  await expect(friend.getByRole('alert')).toContainText('Type your name first');
  await expect(friend.getByLabel('Your name')).toBeFocused();
  await friend.getByLabel('Your name').fill('Kabir');
  await vada.click();
  const yours = friend.getByRole('region', { name: 'Your dishes' });
  await expect(yours.getByText('Medu Vada').first()).toBeVisible();
  await yours.getByRole('button', { name: 'One more' }).click();
  await expect(yours.getByRole('status')).toHaveText('2');
  await expectAccessible(friend);

  // The host sees it without reloading, and the old bill cannot be confirmed any more.
  const cart = host.getByRole('region', { name: 'Your cart' });
  await expect(cart.getByText('Added by Kabir (2)')).toBeVisible({ timeout: 10_000 });
  await expect(openBill(host)).toHaveCount(0);
  await expect(confirm(host)).toHaveCount(0);
  await cart.getByRole('button', { name: 'Review the bill' }).click();
  await expect(openBill(host)).toContainText('2 × Medu Vada');
  await confirm(host).click();
  await expect(host.getByRole('region', { name: /^Order TG-/ })).toContainText('2 × Medu Vada');

  await expect(friend.getByRole('alert')).toContainText('This link has ended', { timeout: 10_000 });
  await context.close();
});

test('stopping the link shuts the friend out and keeps their dish', async ({ page: host, browser }) => {
  const link = await share(host);
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const friend = await context.newPage();
  await join(friend, link);
  await friend.getByLabel('Your name').fill('Meera');
  await friend.getByRole('button', { name: /^Add Medu Vada/ }).first().click();
  await expect(host.getByText('Added by Meera')).toBeVisible({ timeout: 10_000 });
  // No sideways scrolling on a phone.
  expect(await friend.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await host.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(host.getByRole('button', { name: 'Let friends add to this order' })).toBeVisible();
  await expect(host.getByText('Added by Meera')).toBeVisible();
  await expect(friend.getByRole('alert')).toContainText('This link has ended', { timeout: 10_000 });
  await context.close();
});

test('a broken link and the host’s own link both explain themselves', async ({ page: host }) => {
  const link = await share(host);
  await host.goto(link);
  await expect(host.getByRole('alert')).toContainText('This is your own cart');
  await host.goto(`${link.slice(0, -3)}AAA`);
  await expect(host.getByRole('alert')).toContainText('This link has ended');
  await host.getByRole('link', { name: 'Go to your own cart' }).click();
  await expect(host.getByLabel('Message to Genie')).toBeVisible();
});
