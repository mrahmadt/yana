// Light, dark, or the system's choice. Kept in this browser; index.html applies it before the first paint.
export type Theme = 'light' | 'dark' | 'auto';

export const THEME_KEY = 'yana.theme';

export function savedTheme(): Theme {
  const value = localStorage.getItem(THEME_KEY);
  return value === 'light' || value === 'dark' ? value : 'auto';
}

export function chooseTheme(theme: Theme) {
  if (theme === 'auto') {
    localStorage.removeItem(THEME_KEY);
    document.documentElement.removeAttribute('data-theme');
  } else {
    localStorage.setItem(THEME_KEY, theme);
    document.documentElement.setAttribute('data-theme', theme);
  }
}
