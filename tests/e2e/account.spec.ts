import { expect, test } from '@playwright/test';
import { SPICY, expectAccessible, openBill, say, startAsGuest } from './helpers.ts';
import { callTool, mcpClient } from '../support/server.ts';
import type { CartView } from '@twiggy/contracts';

test('a guest can save an account, sign out and come back to the same cart', async ({ page }) => {
  await startAsGuest(page);
  await say(page, SPICY);
  await page.getByRole('button', { name: 'Account' }).click();
  await expectAccessible(page);
  const email = `guest-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  await page.getByLabel('Name').fill('Test Person');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('at least 10');
  await page.getByLabel('Password').fill('a long enough password');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.getByRole('button', { name: 'I have an account' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('do not match');
  await page.getByLabel('Password').fill('a long enough password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(openBill(page)).toBeVisible();
});

test('a token made here works on the MCP server until it is revoked', async ({ page, baseURL }) => {
  await startAsGuest(page, { allergies: ['Peanut'] });
  await say(page, SPICY);
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Create a token' }).click();
  const token = (await page.locator('.field .secret').textContent())!;
  const client = await mcpClient(baseURL!, token);
  const { data } = await callTool<CartView>(client, 'view_cart');
  expect(data.item_count).toBe(1);
  expect(data.constraints.exclude_allergens).toEqual(['peanut']);
  await page.getByRole('button', { name: /^Revoke/ }).click();
  await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(0);
  await expect(callTool(client, 'view_cart')).rejects.toThrow();
});

test('speech fills the message box and never sends or approves', async ({ page }) => {
  // A stand-in for the browser's speech engine: it hears "yes" while the button is held.
  await page.addInitScript(() => {
    class Engine {
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => this.onresult?.({ results: [[{ transcript: 'yes' }]] }), 50);
      }
      stop() {
        this.onend?.();
      }
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Engine });
  });
  await startAsGuest(page);
  await say(page, SPICY);
  await page.getByRole('button', { name: 'Talk instead' }).click();
  await expect(page.getByRole('dialog')).toContainText('Speaking never confirms an order');
  await page.getByRole('button', { name: 'Turn voice on' }).click();
  const talk = page.getByRole('button', { name: 'Hold to talk' });
  await talk.hover();
  await page.mouse.down();
  await expect(page.getByLabel('Message to Genie')).toHaveValue('yes');
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await page.mouse.up();
  await expect(talk).toBeVisible();
  await expect(page.locator('.turn')).toHaveCount(1);
  await expect(page.locator('.order')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
});
