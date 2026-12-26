import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../../apps/web/public/theme.js', import.meta.url), 'utf8');

/** Runs theme.js against a small stand-in for the browser. */
function load({ saved, deviceDark = false, blocked = false }: { saved?: string; deviceDark?: boolean; blocked?: boolean } = {}) {
  const store = new Map<string, string>(saved === undefined ? [] : [['twiggy-theme', saved]]);
  const on: Record<string, (event?: unknown) => void> = {};
  const media = { matches: deviceDark, addEventListener: (_: string, run: () => void) => (on.device = run) };
  const root = { dataset: {} as Record<string, string> };
  let bar = '';
  const window = {
    matchMedia: () => media,
    localStorage: {
      getItem: (key: string) => {
        if (blocked) throw new Error('blocked');
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error('blocked');
        store.set(key, value);
      },
    },
    addEventListener: (name: string, run: (event?: unknown) => void) => (on[name] = run),
  } as Record<string, any>;
  const document = { documentElement: root, querySelector: () => ({ setAttribute: (_: string, value: string) => (bar = value) }) };
  runInNewContext(source, { window, document });
  return {
    api: window.twiggyTheme,
    store,
    theme: () => root.dataset.theme,
    bar: () => bar,
    device: (dark: boolean) => {
      media.matches = dark;
      on.device!();
    },
    otherTab: (value: string | null) => on.storage!({ key: 'twiggy-theme', newValue: value }),
  };
}

describe('theme choice', () => {
  it('follows the device for a new user', () => {
    const page = load({ deviceDark: true });
    expect([page.api.get(), page.theme(), page.bar()]).toEqual(['system', 'dark', '#121712']);
    page.device(false);
    expect([page.theme(), page.bar()]).toEqual(['light', '#fbf8ef']);
  });

  it('keeps a manual choice whatever the device does', () => {
    const page = load({ deviceDark: true });
    page.api.set('light');
    expect(page.theme()).toBe('light');
    page.device(false);
    page.api.set('dark');
    expect([page.theme(), page.bar()]).toEqual(['dark', '#121712']);
  });

  it('saves the choice and restores it on the next load', () => {
    const first = load();
    first.api.set('dark');
    const next = load({ saved: first.store.get('twiggy-theme')! });
    expect([next.api.get(), next.theme()]).toEqual(['dark', 'dark']);
  });

  it('treats an unknown saved value as System', () => {
    expect(load({ saved: 'purple' }).api.get()).toBe('system');
  });

  it('still switches when storage is blocked', () => {
    const page = load({ blocked: true });
    page.api.set('dark');
    expect(page.theme()).toBe('dark');
  });

  it('picks up a choice made in another tab', () => {
    const page = load();
    page.otherTab('dark');
    expect(page.theme()).toBe('dark');
  });
});
