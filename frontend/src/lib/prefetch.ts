import { useQueryClient } from '@tanstack/react-query';
import { prefetchPath } from '../api/queries';

/** Handlers for a link: its page starts loading when the pointer reaches it, it gets keyboard focus, or a finger
 * touches it (about 100 ms before the tap counts), so the page usually opens with its content already there. */
export function usePrefetch() {
  const qc = useQueryClient();
  return (to: string) => {
    const go = () => prefetchPath(qc, to);
    return { onPointerEnter: go, onFocus: go, onPointerDown: go };
  };
}
