import { useSyncExternalStore } from 'react';

/** How Clovio looks on this device. Kept in the browser, not the account: a phone and a laptop can differ.
 * index.html applies the stored choice before the first paint (same key and attributes), so nothing flashes. */
export type Theme = 'system' | 'light' | 'dark';
export interface Appearance {
  theme: Theme;
  reduceMotion: boolean; // on top of the device's own setting, which always applies
  moreContrast: boolean;
}

const KEY = 'clovio.appearance';
const DEFAULT: Appearance = { theme: 'system', reduceMotion: false, moreContrast: false };
const BAR = { light: '#f1f5f9', dark: '#0f172a' }; // the browser's bar, matching --ground

function read(): Appearance {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return DEFAULT;
  }
}

let current = read();
const listeners = new Set<() => void>();

function apply(a: Appearance) {
  const root = document.documentElement;
  const dark = a.theme === 'dark' || (a.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.appearance = a.theme; // index.html follows the system's changes only while this is "system"
  if (a.reduceMotion) root.dataset.motion = 'reduce';
  else delete root.dataset.motion;
  if (a.moreContrast) root.dataset.contrast = 'more';
  else delete root.dataset.contrast;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    const own = meta.media.includes('dark') ? BAR.dark : BAR.light;
    meta.content = a.theme === 'system' ? own : BAR[a.theme];
  });
}

export function setAppearance(patch: Partial<Appearance>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Private browsing can refuse storage; the choice still holds until the page closes.
  }
  apply(current);
  listeners.forEach((l) => l());
}

export const useAppearance = () =>
  useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => current,
  );
