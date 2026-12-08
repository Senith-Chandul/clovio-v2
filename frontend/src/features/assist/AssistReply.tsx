import { Check, CheckCircle2, HelpCircle, MessageCircle, TriangleAlert, Undo2 } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Assist, Turn } from './useAssist';

/** One of Clovio's replies: what it did (with Undo), what it's asking (with the answers as buttons), or its answer. */
export default function AssistReply({ turn, assist, showProjects, compact = false }: { turn: Turn; assist: Assist; showProjects: boolean; compact?: boolean }) {
  const result = turn.result;
  const proposal = result?.proposal;
  const open = !turn.settled;
  const undoable = !turn.undone && (result?.applied ?? []).some((a) => (a.undo ?? []).length > 0);
  const Icon = turn.failed ? TriangleAlert : proposal || result?.choices.length ? HelpCircle : result?.applied.length ? CheckCircle2 : MessageCircle;
  const busy = assist.busy;

  return (
    <div className="flex min-w-0 items-start gap-2.5">
      {compact && <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 flex-none ${turn.failed ? 'text-danger-text' : result?.applied.length && !proposal ? 'text-secondary-text' : 'text-ink-muted'}`} />}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className={`text-[14px] leading-snug ${turn.failed ? 'text-danger-text' : 'text-ink clv-words'} ${turn.undone ? 'line-through decoration-ink-subtle' : ''}`}>
          {turn.failed ? turn.text : <Words text={turn.text} />}
        </p>

        {/* Clovio says it in its own words; the changes themselves, as the server made them, sit underneath. */}
        {!proposal && (result?.applied.length ?? 0) > 0 && (
          <ul className={`flex flex-col gap-1 text-[12px] text-ink-muted ${turn.undone ? 'line-through decoration-ink-subtle' : ''}`}>
            {result!.applied.map((a, i) => (
              <li key={`${a.title}-${i}`} className="flex items-start gap-1.5">
                <Check aria-hidden="true" className="mt-px h-3.5 w-3.5 flex-none text-secondary-text" />
                <span className="min-w-0"><span className="font-semibold text-ink">{a.title}</span> {a.summary}</span>
              </li>
            ))}
          </ul>
        )}

        {proposal && proposal.details.length > 0 && (
          <ul className="flex flex-col gap-1 rounded-xl bg-surface px-3 py-2 text-[12px] text-ink-muted">
            {proposal.details.map((d) => (
              <li key={d} className="flex gap-2"><span aria-hidden="true">·</span><span className="min-w-0">{d}</span></li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap gap-2 empty:hidden">
          {proposal && open && (
            <>
              <button type="button" className="clv-btn clv-btn-sm clv-btn-primary" disabled={busy} onClick={() => assist.send({ confirm: proposal.token })}>
                <Check aria-hidden="true" /> Do it
              </button>
              <button type="button" className="clv-btn clv-btn-sm bg-surface text-ink" disabled={busy} onClick={assist.decline}>Not now</button>
            </>
          )}
          {open && result?.choices.map((c) => (
            <button key={c.task_id} type="button" className="clv-btn clv-btn-sm bg-surface text-ink" disabled={busy} onClick={() => assist.send({ text: result.transcript, taskId: c.task_id })}>
              {c.title}{showProjects && <span className="font-medium text-ink-subtle"> · {c.project_name}</span>}
            </button>
          ))}
          {undoable && (
            <button type="button" className="clv-btn clv-btn-sm bg-surface text-ink" disabled={assist.undo.isPending} onClick={() => assist.undo.mutate(turn)}>
              <Undo2 aria-hidden="true" /> Undo
            </button>
          )}
          {turn.undone && <span className="text-[12px] text-ink-muted">Undone</span>}
        </div>
      </div>
    </div>
  );
}

/** The reply, one word at a time (CSS staggers them in; Reduce Motion shows them at once). */
function Words({ text }: { text: string }) {
  return text.split(/(\s+)/).map((part, i) =>
    /^\s+$/.test(part) ? part : <span key={i} style={{ '--i': Math.min(i / 2, 40) } as CSSProperties}>{part}</span>,
  );
}
