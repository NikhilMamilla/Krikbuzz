// The inline script in index.html applies the stored choice before the first paint; the key and the colours there are the same.
export type Theme = 'light' | 'dark';
const KEY = 'krikbuzz.theme';
const BROWSER_BAR: Record<Theme, string> = { light: '#F3EFE6', dark: '#151515' };

export const currentTheme = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content = BROWSER_BAR[theme];
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage is blocked: the choice lasts for this visit
  }
}
