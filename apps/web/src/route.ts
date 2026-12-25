// The open screen lives in the hash (#chat, or #chat/login for the login form on top of it), so a refresh, Back and Forward
// keep working. A hash never reaches the server or the service worker, so the offline page needs nothing extra.
export const TABS = ['Live', 'Scorecard', 'Predict', 'Chat', 'Ask'] as const;
export type Tab = (typeof TABS)[number];
export interface Route { tab: Tab; login: boolean }

export const hashOf = ({ tab, login }: Route): string => `#${tab.toLowerCase()}${login ? '/login' : ''}`;

export function readRoute(hash: string): Route {
  const [name, rest] = hash.slice(1).split('/');
  const tab = TABS.find((t) => t.toLowerCase() === name);
  return tab ? { tab, login: rest === 'login' } : { tab: 'Live', login: false };
}
