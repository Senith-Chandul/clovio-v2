import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../api/client';
import type { Project, ScheduleOut } from '../../api/types';
import { fmtDate } from '../../lib/format';
import Modal from '../../ui/Modal';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { keys } from '../projects/queries';

/** Preview what a rebalance would move, then apply it. */
/** `before` is the forecast now, so the preview reads as a change ("Tue 22 Dec → Mon 21 Dec"). */
export default function RebalanceModal({ project, before, onClose }: { project: Project; before: { finish?: string; atRisk: number }; onClose: () => void }) {
  const qc = useQueryClient();
  const names = new Map(project.members.map((m) => [m.user_id, m.name]));
  const preview = useQuery({
    queryKey: ['schedule-preview', project.id],
    queryFn: () => api.post<ScheduleOut>(`/api/projects/${project.id}/schedule`, { apply: false }).then((r) => r.data),
    gcTime: 0,
  });
  const apply = useMutation({
    mutationFn: () => api.post<ScheduleOut>(`/api/projects/${project.id}/schedule`, { apply: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.tasks(project.id) });
      toast('Work rebalanced');
    },
    onError: (error) => toast(errorMessage(error, "Couldn't rebalance.")),
  });
  const result = preview.data;

  return (
    <Modal isOpen title="Rebalance the work" onClose={onClose} size="lg">
      {(close) => (
      <div className="flex flex-col gap-4">
        <p className="text-[13px] text-ink-muted">
          Tasks nobody has started, and nobody assigned by hand, go to whoever can finish them soonest with the right skills.
        </p>
        {preview.isPending && (
          <div className="flex flex-col gap-2" role="status" aria-label="Working it out">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
        {preview.isError && <p className="text-sm text-danger-text">{errorMessage(preview.error, "Couldn't work it out.")}</p>}
        {result && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Change label="Predicted finish" from={before.finish ? fmtDate(before.finish) : '–'} to={result.predicted_finish ? fmtDate(result.predicted_finish) : '–'} better={!!before.finish && !!result.predicted_finish && result.predicted_finish < before.finish} />
              <Change label="Tasks at risk" from={String(before.atRisk)} to={String(result.at_risk)} better={result.at_risk < before.atRisk} />
            </div>
            {result.moves.length === 0 ? (
              <p className="text-[13px] text-ink-muted">Moving work around wouldn't finish any sooner right now, so nothing needs to change.</p>
            ) : (
              <div className="max-h-[50vh] overflow-y-auto overscroll-contain">
                {result.moves.map((m) => (
                  <div key={m.task_id} className="clv-row flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold">{m.title}</div>
                      <div className="text-[12px] text-ink-muted">{m.note}</div>
                    </div>
                    <span className="text-[12px]">
                      {(m.from_assignee_id && names.get(m.from_assignee_id)) || 'Unassigned'} → <b>{(m.to_assignee_id && names.get(m.to_assignee_id)) || 'Unassigned'}</b>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="clv-btn clv-btn-primary" disabled={apply.isPending || result.moves.length === 0} onClick={() => apply.mutate(undefined, { onSuccess: close })}>
                {apply.isPending ? 'Moving…' : result.moves.length === 0 ? 'Nothing to move' : `Move ${result.moves.length} ${result.moves.length === 1 ? 'task' : 'tasks'}`}
              </button>
              <button type="button" className="clv-btn clv-btn-secondary bg-ground" onClick={close}>Cancel</button>
            </div>
          </>
        )}
      </div>
      )}
    </Modal>
  );
}

function Change({ label, from, to, better }: { label: string; from: string; to: string; better: boolean }) {
  return (
    <div className="rounded-2xl bg-surface-sunken px-4 py-3">
      <div className="text-[12px] text-ink-muted">{label}</div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-[15px] font-bold">
        {from === to ? (
          <span>{to} <span className="text-[12px] font-medium text-ink-muted">(no change)</span></span>
        ) : (
          <>
            <span className="text-ink-subtle line-through decoration-1">{from}</span>
            <span aria-hidden="true" className="text-ink-subtle">→</span>
            <span className={better ? 'text-secondary-text' : 'text-danger-text'}>{to}</span>
          </>
        )}
      </div>
    </div>
  );
}
