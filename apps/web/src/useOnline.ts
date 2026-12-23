import { useSyncExternalStore } from 'react';

const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

// Does the browser believe it has a network? True is no promise that our server can be reached.
export const useOnline = (): boolean => useSyncExternalStore(subscribe, () => navigator.onLine);
