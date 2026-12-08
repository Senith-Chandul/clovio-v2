import type { MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchPath } from '../api/queries';
import { navigateSmoothly } from './motion';

/** Handlers for a link: its page starts loading when the pointer reaches it, it gets keyboard focus, or a finger
 * touches it (about 100 ms before the tap counts), so the page usually opens with its content already there. */
export function usePrefetch() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return (to: string) => {
    const go = () => prefetchPath(qc, to);
    // A plain click opens the page with a transition; a click with a modifier (new tab) is left to the browser.
    // It follows the link's own address, which may say more than `to` (e.g. ?task=…).
    const onClick = (e: MouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const href = e.currentTarget.getAttribute('href');
      if (!href?.startsWith('/') || href === window.location.pathname + window.location.search) return;
      e.preventDefault();
      navigateSmoothly(() => navigate(href));
    };
    return { onPointerEnter: go, onFocus: go, onPointerDown: go, onClick };
  };
}
