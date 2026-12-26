import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

export interface Guest {
  diet?: string;
  allergies?: string[];
  city?: string;
  budget?: number;
}

export async function startAsGuest(page: Page, { diet = 'Veg No meat', allergies = [], city = 'Bengaluru', budget = 500 }: Guest = {}) {
  await page.goto('/');
  await page.getByRole('radio', { name: diet }).check();
  for (const name of allergies.length ? allergies : ['None of these']) await page.getByRole('checkbox', { name }).check();
  await page.getByLabel('Spending limit').fill(String(budget));
  await page.getByLabel('City').selectOption(city);
  await page.getByLabel('Delivery address').fill('12 Lake Road');
  await page.getByRole('button', { name: 'Start ordering' }).click();
  await expect(page.getByRole('heading', { name: 'What are you craving?' })).toBeVisible();
}

export async function say(page: Page, text: string) {
  const box = page.getByLabel('Message to Genie');
  await box.fill(text);
  await box.press('Enter');
  await settled(page);
}

/** The turn has ended: its trace is there and nothing is running. */
export const settled = async (page: Page) => {
  await expect(page.locator('.turn').last().locator('.trace, .alert').first()).toBeVisible();
  await expect(page.locator('.doing')).toHaveCount(0);
};

export const openBill = (page: Page) => page.locator('#open-bill');
export const confirm = (page: Page) => page.getByRole('button', { name: /^Confirm ₹/ });

export async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html.slice(0, 120)).join(' | ')}`)).toEqual([]);
}

export const SPICY = 'order something spicy under 300 that arrives in 30 minutes';
