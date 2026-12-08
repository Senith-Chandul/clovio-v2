import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SendHorizontal } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { q } from '../../api/queries';
import type { ChatMessage } from '../../api/types';
import { fmtAgo } from '../../lib/format';
import { newId } from '../../lib/id';
import { reducedMotion, useArrivals } from '../../lib/motion';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { useMe } from '../auth/useMe';
import { useChats } from './queries';

const stamp = fmtAgo;

/** One chat: its messages (polled every few seconds, which also marks them read) and a box to write in. */
export default function ChatThread({ chatId, className = 'h-[60vh]' }: { chatId: string; className?: string }) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const key = ['chat', chatId];
  const messages = useQuery(q.messages(chatId));
  // On a phone or tablet the page scrolls the box you type in to just above the tab bar when a chat opens, so the
  // newest messages and the field are in view, as in a messaging app. Once per chat.
  const composer = useRef<HTMLFormElement>(null);
  const loaded = messages.isSuccess;
  useEffect(() => {
    if (!loaded || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    // After the view's slide-in (a scroll during a view transition is undone) and the browser's own scroll restore.
    const timer = window.setTimeout(
      () => composer.current?.scrollIntoView({ block: 'end', behavior: reducedMotion() ? 'auto' : 'smooth' }),
      reducedMotion() ? 0 : 320,
    );
    return () => window.clearTimeout(timer);
  }, [loaded, chatId]);
  // The message shows at once with the id the browser chose; the server keeps that id, so nothing jumps.
  const send = useMutation({
    mutationFn: (m: ChatMessage) => api.post<ChatMessage>(`/api/chats/${chatId}/messages`, { id: m.id, body: m.body }).then((r) => r.data),
    onMutate: () => {
      setText('');
      atBottom.current = true;
    },
    onSuccess: (sent) => qc.setQueryData<ChatMessage[]>(key, (old) => (old?.some((x) => x.id === sent.id) ? old : [...(old ?? []), sent])),
    onError: (error, m) => {
      setText((t) => t || m.body);
      toast(errorMessage(error, "Couldn't send that."));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  // Until the server has it, the message being sent is shown from the mutation (a poll can't drop it).
  const sending = send.isPending ? send.variables : undefined;
  const items = messages.data && sending && !messages.data.some((m) => m.id === sending.id) ? [...messages.data, sending] : messages.data;

  // New message: keep the latest in view if you were reading the latest, and refresh the unread counts.
  const lastId = items?.at(-1)?.id;
  const first = useRef(true);
  useEffect(() => {
    const el = list.current;
    if (el && lastId && (first.current || atBottom.current)) {
      el.scrollTo({ top: el.scrollHeight, behavior: first.current || reducedMotion() ? 'auto' : 'smooth' });
      first.current = false;
    }
    qc.invalidateQueries({ queryKey: ['chats'] });
  }, [lastId, qc]);
  useArrivals(list, lastId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || !me) return;
    send.mutate({ id: newId(), body, sender_id: me.id, sender_name: me.name, created_at: new Date().toISOString() });
  };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div
        ref={list}
        className={`flex flex-col gap-3 overflow-y-auto overscroll-contain pr-1 ${className}`}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {messages.isError && <p className="text-sm text-danger-text">{errorMessage(messages.error, "Couldn't load the messages.")}</p>}
        {messages.isPending && (
          <div className="mt-auto flex flex-col gap-3" role="status" aria-label="Loading messages">
            <Skeleton className="h-9 w-2/3 rounded-2xl" />
            <Skeleton className="h-9 w-1/2 self-end rounded-2xl" />
            <Skeleton className="h-14 w-3/5 rounded-2xl" />
          </div>
        )}
        {items?.length === 0 && <p className="m-auto text-[13px] text-ink-muted">No messages yet. Say hello.</p>}
        {items?.map((m, i) => {
          const mine = m.sender_id === me?.id;
          return (
            <div
              key={m.id}
              data-arrive={m.id}
              className={`flex max-w-[85%] flex-col gap-1 sm:max-w-[75%] ${mine ? 'items-end self-end' : 'items-start'} ${i === 0 ? 'mt-auto' : ''} ${m.id === sending?.id ? 'clv-pending' : ''}`}
            >
              <span className="text-[11px] text-ink-muted">
                {mine ? 'You' : m.sender_name ?? 'Someone who left'} · {m.id === sending?.id ? 'Sending…' : stamp(m.created_at)}
              </span>
              <p className={`whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-[14px] ${mine ? 'bg-primary-soft' : 'bg-ground'}`}>{m.body}</p>
            </div>
          );
        })}
      </div>
      <form ref={composer} className="flex scroll-mb-[calc(var(--tabbar-h)+16px+var(--safe-b))] items-center gap-2" onSubmit={submit}>
        <input aria-label="Message" className="clv-input min-w-0 flex-1" placeholder="Write a message" enterKeyHint="send" autoComplete="off" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="clv-icon-btn shrink-0 bg-primary text-on-primary hover:text-on-primary" aria-label="Send" disabled={!text.trim()}>
          <SendHorizontal aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}

/** The project's team chat, for the project page. */
export function ProjectChat({ projectId }: { projectId: string }) {
  const chats = useChats();
  const chat = chats.data?.chats.find((c) => c.project_id === projectId);
  return (
    <section className="clv-card">
      <div>
        <h2 className="clv-card-title">Team chat</h2>
        <p className="clv-card-sub">Everyone in the project can read and write here.</p>
      </div>
      {chats.isError && <p className="text-sm text-danger-text">{errorMessage(chats.error, "Couldn't load the chat.")}</p>}
      {chat && <ChatThread chatId={chat.id} className="h-[60vh] min-h-64" />}
      {chats.data && !chat && <p className="text-[13px] text-ink-muted">This project has no chat.</p>}
    </section>
  );
}
