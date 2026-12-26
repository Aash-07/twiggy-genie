import { useSyncExternalStore } from 'react';

type Theme = 'system' | 'light' | 'dark';

declare global {
  interface Window {
    /** Set up by public/theme.js, which runs before the app. */
    twiggyTheme?: {
      get: () => Theme;
      set: (theme: Theme) => void;
      subscribe: (listener: () => void) => () => void;
    };
  }
}

const subscribe = (listener: () => void) => window.twiggyTheme?.subscribe(listener) ?? (() => undefined);
const read = () => window.twiggyTheme?.get() ?? 'system';

export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribe, read);
  return (
    <label className="theme-switch">
      <span>Theme</span>
      <select value={theme} onChange={(event) => window.twiggyTheme?.set(event.target.value as Theme)}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
