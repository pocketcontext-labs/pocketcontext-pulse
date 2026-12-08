import { useEffect, useState } from 'react';
import { Toggle } from '@ui-sdk/react/toggle';

const preferenceKey = 'pulse.theme';
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');

function preferredTheme() {
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Storage can be blocked in embedded or private browsing contexts.
  }
  return systemTheme.matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
}

applyTheme(preferredTheme());

export function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme);

  useEffect(() => {
    function syncTheme() {
      const current = preferredTheme();
      applyTheme(current);
      setTheme(current);
    }
    function syncStorage(event) {
      if (event.key === preferenceKey || event.key === null) syncTheme();
    }
    systemTheme.addEventListener('change', syncTheme);
    window.addEventListener('storage', syncStorage);
    return () => {
      systemTheme.removeEventListener('change', syncTheme);
      window.removeEventListener('storage', syncStorage);
    };
  }, []);

  function changeTheme(pressed) {
    const next = pressed ? 'dark' : 'light';
    applyTheme(next);
    setTheme(next);
    try {
      localStorage.setItem(preferenceKey, next);
    } catch {
      // The current page can still change themes without storage.
    }
  }

  return <Toggle className="theme-toggle" aria-label="Dark mode" title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} pressed={theme === 'dark'} onPressedChange={changeTheme}>
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {theme === 'dark'
        ? <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42M6.35 17.65l-1.42 1.42M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" />
        : <path d="M20.9 13.35A9 9 0 0 1 10.65 3.1a9 9 0 1 0 10.25 10.25Z" />}
    </svg>
  </Toggle>;
}
