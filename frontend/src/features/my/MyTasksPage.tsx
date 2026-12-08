import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Check, CheckCircle2 } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { MyTask, TaskStatus } from '../../api/types';
import AppShell from '../../layout/AppShell';
import { STATUS_LABEL, fmtDate } from '../../lib/format';
import { SkeletonCards } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { q } from '../../api/queries';
import { reducedMotion } from '../../lib/motion';
import { usePrefetch } from '../../lib/prefetch';
import AssistBar from '../assist/AssistBar';
import { StatusSelect } from '../project/fields';

const NBSP = ' '; // keeps "3 h" and "Fri 4 Dec" from breaking across lines

const isoDay = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Your open work across every started project, by when it's due. Built for a phone: the mic is at the top. */
export default function MyTasksPage() {
  const qc = useQueryClient();
  const tasks = useQuery(q.myTasks());
  const prefetch = usePrefetch();
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) => api.patch(`/api/tasks/${id}`, { status }),
    // Shown at once; put back if the server refuses.
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ['my-tasks'] });
      const before = qc.getQueryData<MyTask[]>(['my-tasks']);
      qc.setQueryData<MyTask[]>(['my-tasks'], (list) => list?.map((t) => (t.id === id ? { ...t, status } : t)));
      return { before };
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (error, _vars, context) => {
      qc.setQueryData(['my-tasks'], context?.before);
      toast(errorMessage(error, "Couldn't save that change."));
    },
  });
  const setStatus = (task: MyTask, status: TaskStatus) =>
    update.mutate(
      { id: task.id, status },
      { onSuccess: () => toast(`Marked ${STATUS_LABEL[status].toLowerCase()}`, { undo: () => update.mutate({ id: task.id, status: task.status }) }) },
    );

  // Ticking a task off: the circle fills, the row folds away, then it's saved (with Undo). Rows stay folded until
  // the refreshed list no longer has them, so nothing jumps back in between.
  const [finishing, setFinishing] = useState<Set<string>>(new Set());
  const finish = (task: MyTask) => {
    setFinishing((s) => new Set(s).add(task.id));
    window.setTimeout(
      () =>
        update.mutate(
          { id: task.id, status: 'done' },
          {
            onSuccess: () =>
              toast('Marked done', {
                undo: () => {
                  setFinishing((s) => {
                    const next = new Set(s);
                    next.delete(task.id);
                    return next;
                  });
                  update.mutate({ id: task.id, status: task.status });
                },
              }),
            onError: () => setFinishing((s) => {
              const next = new Set(s);
              next.delete(task.id);
              return next;
            }),
          },
        ),
      reducedMotion() ? 0 : 650,
    );
  };

  // Forget a ticked task once the list no longer has it, so if it ever comes back it shows.
  const [seen, setSeen] = useState(tasks.data);
  if (seen !== tasks.data) {
    setSeen(tasks.data);
    const ids = new Set(tasks.data?.map((t) => t.id));
    if ([...finishing].some((id) => !ids.has(id))) setFinishing(new Set([...finishing].filter((id) => ids.has(id))));
  }

  const today = isoDay();
  const weekEnd = isoDay(7);
  const all = tasks.data ?? [];
  const groups: [string, MyTask[]][] = [
    ['Overdue', all.filter((t) => t.due && t.due < today)],
    ['Due today', all.filter((t) => t.due === today)],
    ['This week', all.filter((t) => t.due && t.due > today && t.due <= weekEnd)],
    ['Later', all.filter((t) => t.due && t.due > weekEnd)],
    ['No date', all.filter((t) => !t.due)],
  ];

  return (
    <AppShell title="My tasks" subtitle="Your open work in every project. Say what changed and Clovio updates it.">
      <AssistBar />
      {tasks.isError && <p className="text-sm text-danger-text">{errorMessage(tasks.error, "Couldn't load your tasks.")}</p>}
      {tasks.isPending && <SkeletonCards rows={4} cards={2} label="Loading your tasks" />}
      {tasks.data && all.length === 0 && (
        <section className="clv-card items-center py-12 text-center">
          <CheckCircle2 aria-hidden="true" className="h-6 w-6 text-secondary-text" />
          <h2 className="clv-card-title">Nothing on your plate</h2>
          <p className="text-[13px] text-ink-muted">Tasks given to you in started projects show up here.</p>
        </section>
      )}
      {groups.map(([label, group]) =>
        group.length ? (
          <section key={label} className="clv-card gap-0">
            <h2 className={`pb-2 text-[14px] font-bold ${label === 'Overdue' ? 'text-danger-text' : ''}`}>{label} · {group.length}</h2>
            {group.map((t) => (
              <div key={t.id} className="clv-collapse" data-gone={finishing.has(t.id) || undefined}>
              <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 border-t border-line py-3">
                <button type="button" className="clv-check" aria-pressed={finishing.has(t.id)} aria-label={`Mark ${t.title} done`} disabled={finishing.has(t.id)} onClick={() => finish(t)}>
                  <Check aria-hidden="true" />
                </button>
                <div className="min-w-0 flex-1 leading-snug">
                  <Link to={`/projects/${t.project_id}?task=${t.id}`} {...prefetch(`/projects/${t.project_id}`)} className={`text-[14px] font-semibold line-through transition-[color,text-decoration-color] duration-300 hover:text-primary ${finishing.has(t.id) ? 'text-ink-subtle decoration-ink-subtle' : 'decoration-transparent'}`}>{t.title}</Link>
                  <div className="text-[12px] text-ink-muted">
                    {t.project_name}
                    {t.due && ` · due${NBSP}${fmtDate(t.due).replaceAll(' ', NBSP)}`}
                    {t.estimate_hours ? ` · ${t.estimate_hours}${NBSP}h` : ''}
                  </div>
                </div>
                {/* Under the title on the narrowest phones, where beside it the title wrapped to four lines. */}
                <div className="max-[399px]:col-start-2 max-[399px]:justify-self-start">
                  <StatusSelect label={`Status of ${t.title}`} value={t.status} onChange={(s) => setStatus(t, s)} />
                </div>
              </div>
              </div>
            ))}
          </section>
        ) : null,
      )}
    </AppShell>
  );
}
