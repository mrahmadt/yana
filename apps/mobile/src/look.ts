import { clarity } from '@app/design/native';
import { createContext, use } from 'react';

export type Theme = 'light' | 'dark';
export const ThemeContext = createContext<Theme>('light');
export const FONT = 'Rethink Sans';
// For Arabic letters, which Rethink Sans lacks.
export const FONT_ARABIC = 'IBM Plex Sans Arabic';

export function useLook() {
  const theme = use(ThemeContext);
  return { theme, colors: clarity.colors[theme], buttons: clarity.buttons[theme] };
}
