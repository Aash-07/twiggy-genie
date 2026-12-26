// Chooses light or dark before the first paint. A file of its own, because the
// content security policy allows no inline scripts.
(() => {
  const KEY = 'twiggy-theme';
  const CHOICES = ['system', 'light', 'dark'];
  const BAR = { light: '#fbf8ef', dark: '#121712' }; // --rice in styles.css
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const listeners = new Set();
  const valid = (value) => (CHOICES.includes(value) ? value : 'system');

  // Storage can be blocked. The choice then lasts until the page is reloaded.
  let choice = 'system';
  try {
    choice = valid(window.localStorage.getItem(KEY));
  } catch {
    /* keep the default */
  }

  const apply = () => {
    const theme = choice === 'system' ? (media.matches ? 'dark' : 'light') : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[theme]);
  };
  const changed = () => {
    apply();
    listeners.forEach((listener) => listener());
  };

  window.twiggyTheme = {
    get: () => choice,
    set: (next) => {
      choice = valid(next);
      try {
        window.localStorage.setItem(KEY, choice);
      } catch {
        /* not saved */
      }
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  media.addEventListener('change', apply);
  // A choice made in another tab.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return;
    choice = valid(event.newValue);
    changed();
  });
  apply();
})();
