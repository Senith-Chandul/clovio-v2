import { useSyncExternalStore } from 'react';

export interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  /** Runs when the toast goes without Undo being pressed: a delete waits for it. */
  then?: () => void;
  leaving?: boolean;
}

const SHOW_MS = 6000;
const LEAVE_MS = 180; // index.css --dur-quick, the exit animation

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const timers = new Map<number, { left: number; started: number; handle: number }>();

function schedule(id: number, ms: number) {
  timers.set(id, { left: ms, started: Date.now(), handle: window.setTimeout(() => dismiss(id), ms) });
}

export function dismiss(id: number, undone = false) {
  const t = toasts.find((x) => x.id === id);
  if (!t || t.leaving) return;
  if (!undone) t.then?.();
  window.clearTimeout(timers.get(id)?.handle);
  timers.delete(id);
  toasts = toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x));
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== id);
    emit();
  }, LEAVE_MS);
}

/** Hovering or focusing a toast stops its clock, so there's time to reach Undo. */
export function pause(id: number) {
  const t = timers.get(id);
  if (!t) return;
  window.clearTimeout(t.handle);
  t.left -= Date.now() - t.started;
}

export function resume(id: number) {
  const t = timers.get(id);
  if (!t) return;
  t.started = Date.now();
  t.handle = window.setTimeout(() => dismiss(id), Math.max(1500, t.left));
}

/** A short message at the bottom of the screen, with an optional Undo. At most three at once. */
export function toast(text: string, options: { undo?: () => void; then?: () => void } = {}) {
  const shown = toasts.filter((t) => !t.leaving);
  if (shown.length >= 3) dismiss(shown[0].id);
  const id = nextId++;
  toasts = [...toasts, { id, text, ...options }];
  emit();
  schedule(id, SHOW_MS);
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toasts,
  );
}
