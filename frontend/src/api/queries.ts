import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { isLive } from '../lib/live';
import { api } from './client';
import type { Calendars, ChatMessage, Chats, Dashboard, Meeting, MyTask, Overview, Project, ProjectSummary, Task } from './types';

/** Tasks deleted on screen whose Undo is still showing: a refetch meanwhile mustn't bring them back. */
export const deleting = new Set<string>();

const get = <T>(url: string) => () => api.get<T>(url).then((r) => r.data);

/** Poll every `ms`, as a fallback: while live updates are connected, changes arrive at once and this slows to a
 * minute, a safety net for anything a dropped connection missed. */
export const poll = (ms: number) => () => (isLive() ? Math.max(ms, 60_000) : ms);

/** Every query the pages share, so a page and a prefetch for it ask for exactly the same thing. */
export const q = {
  projects: () => queryOptions({ queryKey: ['projects'], queryFn: get<ProjectSummary[]>('/api/projects') }),
  project: (id: string) => queryOptions({ queryKey: ['project', id], queryFn: get<Project>(`/api/projects/${id}`), refetchInterval: poll(30_000) }),
  // Other people's changes arrive live (lib/live.ts), or by polling where that's off.
  tasks: (id: string) =>
    queryOptions({
      queryKey: ['tasks', id],
      queryFn: () => get<Task[]>(`/api/projects/${id}/tasks`)().then((tasks) => tasks.filter((t) => !deleting.has(t.id))),
      refetchInterval: poll(10_000),
    }),
  // Under the tasks key, so every task change refreshes it too.
  overview: (id: string) => queryOptions({ queryKey: ['tasks', id, 'overview'], queryFn: get<Overview>(`/api/projects/${id}/overview`), refetchInterval: poll(15_000) }),
  meetings: (id: string) => queryOptions({ queryKey: ['meetings', id], queryFn: get<Meeting[]>(`/api/projects/${id}/meetings`), refetchInterval: poll(30_000) }),
  // The sidebar badge reads it too.
  chats: () => queryOptions({ queryKey: ['chats'], queryFn: get<Chats>('/api/chats'), refetchInterval: poll(10_000) }),
  messages: (chatId: string) => queryOptions({ queryKey: ['chat', chatId], queryFn: get<ChatMessage[]>(`/api/chats/${chatId}/messages`), refetchInterval: poll(3_000) }),
  dashboard: () => queryOptions({ queryKey: ['dashboard'], queryFn: get<Dashboard>('/api/dashboard'), refetchInterval: poll(30_000) }),
  myTasks: () => queryOptions({ queryKey: ['my-tasks'], queryFn: get<MyTask[]>('/api/my/tasks'), refetchInterval: poll(15_000) }),
  calendars: () => queryOptions({ queryKey: ['calendars'], queryFn: get<Calendars>('/api/calendars') }),
};

/** Start loading what a page needs before it opens, so it opens with its content. Fresh data isn't fetched again. */
export function prefetchPath(qc: QueryClient, path: string) {
  const [pathname] = path.split('?');
  const project = pathname.match(/^\/projects\/([0-9a-f-]{36})/);
  const chat = pathname.match(/^\/chat\/([0-9a-f-]{36})/);
  if (project) {
    qc.prefetchQuery(q.project(project[1]));
    qc.prefetchQuery(q.tasks(project[1]));
    qc.prefetchQuery(q.overview(project[1])); // a project opens on its overview
  } else if (chat) qc.prefetchQuery(q.messages(chat[1]));
  else if (pathname === '/') {
    qc.prefetchQuery(q.dashboard());
    qc.prefetchQuery(q.projects());
  }
  else if (pathname === '/my') qc.prefetchQuery(q.myTasks());
  else if (pathname === '/chat') qc.prefetchQuery(q.chats());
  else if (pathname === '/settings') qc.prefetchQuery(q.calendars());
}

/** All of a project's views, once the project is open, so switching between them never waits. */
export function prefetchProjectViews(qc: QueryClient, id: string) {
  qc.prefetchQuery(q.overview(id));
  qc.prefetchQuery(q.meetings(id));
  const chat = qc.getQueryData<Chats>(['chats'])?.chats.find((c) => c.project_id === id);
  if (chat) qc.prefetchQuery(q.messages(chat.id));
}
