import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from '../index.html?raw';
import { currentTheme, setTheme } from './theme';

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8'); // the test runner hands out CSS imports empty
const screens = import.meta.glob<string>('./*.tsx', { query: '?raw', import: 'default', eager: true });

describe('colours come from the palette only', () => {
  it.each(Object.keys(screens))('%s names no colour of its own', (file) => {
    const found = screens[file]!.match(/\b(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+|\b(?:bg|text|border|divide|outline|accent|fill|stroke)-(?:white|black)\b|#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(|\bshadow(?:-\w+)?\b|\bbg-(?:linear|gradient)\S*|\bopacity-\d+/g);
    expect(found ?? []).toEqual([]);
  });
});

const block = (selector: string) => {
  const body = css.slice(css.indexOf(`${selector} {`)).split('}')[0]!;
  return Object.fromEntries([...body.matchAll(/--([a-z]+):\s*(#[0-9A-F]{6})/g)].map((m) => [m[1]!, m[2]!]));
};
const themes = { light: block(':root'), dark: block('[data-theme="dark"]') };

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

// Every pair the screens use: [colour, what it lies on].
const TEXT: [string, string][] = [
  ...['page', 'card', 'sunk', 'field'].flatMap((on): [string, string][] => [['text', on], ['muted', on]]),
  ...['pass', 'warn', 'stop'].flatMap((c): [string, string][] => [[c, 'page'], [c, 'card'], [c, `${c}bg`]]),
  ['text', 'stopbg'], ['text', 'warnbg'], ['atext', 'card'], ['ev', 'evbg'], ['model', 'modelbg'], ['onsolid', 'solid'], ['onbtn', 'btn'],
];
// Input borders, the line of the active tab and of the key box and focus rings.
const SHAPES: [string, string][] = [['edge', 'field'], ['edge', 'card'], ['stop', 'field'], ['stop', 'card'], ['accent', 'page'], ['accent', 'card'], ['text', 'page'], ['text', 'card']];

describe.each(Object.entries(themes))('contrast in the %s theme', (_name, c) => {
  it('has the whole palette', () => expect(Object.keys(c)).toHaveLength(24));
  it.each(TEXT)('text: %s on %s is at least 4.5', (a, b) => expect(contrast(c[a]!, c[b]!)).toBeGreaterThanOrEqual(4.5));
  it.each(SHAPES)('shape: %s on %s is at least 3', (a, b) => expect(contrast(c[a]!, c[b]!)).toBeGreaterThanOrEqual(3));
});

describe('theme switch', () => {
  const store = new Map<string, string>();
  const root = { dataset: {} as Record<string, string> };
  const meta = { content: '' };
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  beforeEach(() => {
    store.clear();
    root.dataset = {};
    meta.content = themes.light.page!;
    vi.stubGlobal('document', { documentElement: root, querySelector: () => meta });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is light until the visitor chooses dark, and the choice is there before the first paint of the next visit', () => {
    new Function(script)();
    expect(currentTheme()).toBe('light');
    setTheme('dark');
    expect([currentTheme(), meta.content]).toEqual(['dark', themes.dark.page]);
    root.dataset = {}; // a reload
    meta.content = themes.light.page!;
    new Function(script)();
    expect([currentTheme(), meta.content]).toEqual(['dark', themes.dark.page]);
    setTheme('light');
    expect([currentTheme(), meta.content, store.get('krikbuzz.theme')]).toEqual(['light', themes.light.page, 'light']);
  });

  it('works, for this visit only, where storage is blocked', () => {
    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    new Function(script)();
    setTheme('dark');
    expect(currentTheme()).toBe('dark');
  });

  it('keeps the page and the server policy in step: one inline script, on one line', () => {
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(script).not.toMatch(/[\r\n]/); // the policy holds its hash, and browsers change line ends before they check it
  });
});
