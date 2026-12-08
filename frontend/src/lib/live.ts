import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { API_URL, getToken } from '../api/client';

// Whether the live stream is connected. While it is, polling slows to a safety net (see poll() in api/queries.ts).
let connected = false;
export const isLive = () => connected;

// A browser keeps at most six connections to a server open over HTTP/1.1, shared by every tab, and each stream holds
// one for good. Streams left open by hidden tabs or pages kept for Back used them all up and every other request
// queued (seen in development, through Vite). So only a visible tab keeps a stream; coming back opens a new one.
const onVisibility = (change: () => void) => {
  document.addEventListener('visibilitychange', change);
  return () => document.removeEventListener('visibilitychange', change);
};
const useVisible = () => useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible', () => true);
// A stream has been open before, so a new one may have missed events and reloads everything once it's in.
let opened = false;

type LiveEvent = { t: 'project' | 'chat'; id: string } | { t: 'notifications' };

/** What to reload for each event. The event only names what changed; the data comes from the normal routes. */
function reload(qc: QueryClient, e: LiveEvent) {
  const keys: unknown[][] =
    e.t === 'project'
      ? [['project', e.id], ['tasks', e.id], ['meetings', e.id], ['projects'], ['my-tasks'], ['events'], ['dashboard']]
      : e.t === 'chat'
        ? [['chat', e.id], ['chats']]
        : [['notifications']];
  keys.forEach((queryKey) => qc.invalidateQueries({ queryKey }));
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Keeps a stream of server-sent events open while signed in (GET /api/live). Each event refreshes what it names,
 * gathered for 150 ms so a burst of changes reloads once. It reconnects with a growing pause after a failure, and
 * reloads everything open after a reconnect, since events may have been missed meanwhile. fetch rather than
 * EventSource, because only fetch can send the sign-in header.
 */
export function useLive(enabled: boolean) {
  const qc = useQueryClient();
  const visible = useVisible();
  const on = enabled && visible;
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    const pending = new Map<string, LiveEvent>();
    let flushTimer = 0;
    const flush = () => {
      flushTimer = 0;
      pending.forEach((e) => reload(qc, e));
      pending.clear();
    };

    (async () => {
      let pause = 1000;
      let first = !opened;
      while (!stop.signal.aborted) {
        try {
          const res = await fetch(`${API_URL}/api/live`, {
            headers: { Authorization: `Bearer ${getToken()}`, Accept: 'text/event-stream' },
            signal: stop.signal,
            cache: 'no-store',
          });
          // Off on this server (404), or signed out (401, which the next normal request handles): keep polling.
          if (res.status === 404 || res.status === 401) return;
          if (!res.ok || !res.body) throw new Error(`live ${res.status}`);
          connected = true;
          pause = 1000;
          if (!first) qc.invalidateQueries();
          first = false;
          opened = true;

          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              const data = block.split('\n').find((line) => line.startsWith('data: '));
              if (!data) continue; // a ping or the opening comment
              const e = JSON.parse(data.slice(6)) as LiveEvent;
              pending.set(JSON.stringify(e), e);
              if (!flushTimer) flushTimer = window.setTimeout(flush, 150);
            }
          }
          // The server ends each stream after a while; reconnect at once.
          connected = false;
          continue;
        } catch {
          if (stop.signal.aborted) break;
        }
        connected = false;
        await sleep(pause + Math.random() * 500, stop.signal);
        pause = Math.min(pause * 2, 30_000);
      }
    })();

    return () => {
      stop.abort();
      connected = false;
      window.clearTimeout(flushTimer);
    };
  }, [on, qc]);
}
