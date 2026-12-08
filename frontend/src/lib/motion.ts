import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** How long things take to leave: a little shorter than they take to arrive (index.css --dur-slide). */
export const EXIT_MS = 260;
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

// The device's setting, or Clovio's own (Settings, lib/appearance.ts).
export const reducedMotion = () =>
  typeof window !== 'undefined' &&
  (document.documentElement.dataset.motion === 'reduce' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches));

const exitMs = (ms: number) => (reducedMotion() ? 0 : ms);

type TransitionDoc = Document & { startViewTransition?: (update: () => void | Promise<void>) => { finished: Promise<void> } };

/**
 * Change the page inside the browser's view transition: it captures the old look, applies `update`, then animates
 * old and new together, so there's never a blank frame. `kind` goes on <html data-nav>, where index.css picks the
 * motion (a view sliding left or right, a page rising in). Instant where unsupported or with Reduce Motion.
 */
export function viewTransition(update: () => void | Promise<void>, kind: string) {
  const doc = document as TransitionDoc;
  if (!doc.startViewTransition || reducedMotion()) {
    void update();
    return;
  }
  const root = document.documentElement;
  root.dataset.nav = kind;
  doc.startViewTransition(update).finished.finally(() => {
    if (root.dataset.nav === kind) delete root.dataset.nav;
  });
}

// The router renders a new page in a React transition, so it can't be flushed: the page tells us when it's in.
let settle: (() => void) | null = null;
/** Called by each page (AppShell) once it has rendered. */
export const pageRendered = () => {
  settle?.();
  settle = null;
};

/** Go to another page with a short rise-in; the old page stays on screen until the new one has rendered. */
export function navigateSmoothly(go: () => void) {
  viewTransition(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve;
        go();
        window.setTimeout(resolve, 600); // never hold the screen longer than this
      }),
    'page',
  );
}

/** Keeps something mounted while it plays its exit animation after `open` turns false. */
export function usePresence(open: boolean, ms = EXIT_MS) {
  const [mounted, setMounted] = useState(open);
  const [was, setWas] = useState(open);
  if (was !== open) {
    setWas(open);
    if (open) setMounted(true);
  }
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => setMounted(false), exitMs(ms));
    return () => window.clearTimeout(timer);
  }, [open, ms]);
  return { mounted: open || mounted, state: open ? ('open' as const) : ('closed' as const) };
}

/** For a panel the parent unmounts on close: play the exit, then call `onClose`. `open` resets it on reopen. */
export function useDismiss(onClose: () => void, open = true, ms = EXIT_MS) {
  const [closing, setClosing] = useState(false);
  const [was, setWas] = useState(open);
  if (was !== open) {
    setWas(open);
    if (open) setClosing(false);
  }
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  const timer = useRef(0);
  const dismiss = useCallback(() => {
    if (timer.current) return;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      latest.current();
    }, exitMs(ms));
  }, [ms]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { closing, dismiss };
}

// Open overlays, innermost last, so Escape closes only the top one, and one scroll lock for all of them.
const stack: symbol[] = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A modal layer: Escape closes the top one, Tab stays inside, the page behind doesn't scroll, and focus goes
 * back to whatever opened it. */
export function useModal(panelRef: RefObject<HTMLElement | null>, onDismiss: () => void) {
  const latest = useRef(onDismiss);
  useEffect(() => {
    latest.current = onDismiss;
  });

  useEffect(() => {
    const me = Symbol('modal');
    stack.push(me);
    const html = document.documentElement;
    html.classList.add('clv-locked');
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    // Something inside may already have taken focus (autoFocus); otherwise the panel itself takes it.
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        latest.current();
      } else if (e.key === 'Tab' && panel) {
        const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (!items.length) {
          e.preventDefault();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      stack.splice(stack.indexOf(me), 1);
      if (!stack.length) html.classList.remove('clv-locked');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [panelRef]);
}

const PHONE = '(max-width: 639.98px)';

/** Drag a bottom sheet down to close it (phones only). Spread the handlers on the grabber and the header. */
export function useSwipeDown(panelRef: RefObject<HTMLElement | null>, onDismiss: () => void) {
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);

  const reset = (panel: HTMLElement) => {
    panel.style.transition = `transform 280ms ${EASE_OUT}`;
    panel.style.transform = '';
    window.setTimeout(() => (panel.style.transition = ''), 300);
  };

  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const panel = panelRef.current;
      if (!panel || !window.matchMedia(PHONE).matches) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button, a, input, select, textarea, [contenteditable="true"]')) return;
      drag.current = { y: e.clientY, t: e.timeStamp, dy: 0 };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      panel.style.transition = 'none';
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const panel = panelRef.current;
      if (!drag.current || !panel) return;
      // Pulling up past the top resists, so it feels attached rather than stuck.
      const raw = e.clientY - drag.current.y;
      drag.current.dy = raw > 0 ? raw : raw / 6;
      panel.style.transform = `translateY(${drag.current.dy}px)`;
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const panel = panelRef.current;
      const d = drag.current;
      drag.current = null;
      if (!d || !panel) return;
      const speed = d.dy / Math.max(1, e.timeStamp - d.t);
      if (d.dy > Math.min(160, panel.offsetHeight / 3) || (speed > 0.5 && d.dy > 24)) {
        panel.style.transition = '';
        onDismiss(); // the closing animation carries on from where the finger let go
      } else reset(panel);
    },
    onPointerCancel: () => {
      drag.current = null;
      if (panelRef.current) reset(panelRef.current);
    },
  };
}

/** Animates items that weren't there before (a new task, a card moved to another column, a new message).
 * Mark each item with data-arrive="<stable key>". The first batch doesn't animate, so pages don't flicker in. */
export function useArrivals(ref: RefObject<HTMLElement | null>, signal: unknown) {
  const seen = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const next = new Set<string>();
    const baseline = !seen.current || seen.current.size === 0;
    const animate = !baseline && !reducedMotion();
    root.querySelectorAll<HTMLElement>('[data-arrive]').forEach((el) => {
      const key = el.dataset.arrive ?? '';
      next.add(key);
      if (animate && !seen.current!.has(key) && typeof el.animate === 'function') {
        el.animate(
          [
            { opacity: 0, transform: 'translateY(6px) scale(0.98)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 320, easing: EASE_OUT },
        );
      }
    });
    seen.current = next;
  }, [ref, signal]);
}
