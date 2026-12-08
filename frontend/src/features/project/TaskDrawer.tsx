import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Flag, Plus, Trash2, X } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { Project, Task, TaskEvent } from '../../api/types';
import { STATUS_LABEL, fmtAgo, fmtDate, splitSkills } from '../../lib/format';
import { useArrivals, useDismiss, useModal, useSwipeDown } from '../../lib/motion';
import { DateField, EditableText, HoursField } from '../../ui/Editable';
import Menu from '../../ui/Menu';
import { toast } from '../../ui/toast';
import { keys, useTaskActions, useTaskEvents } from '../projects/queries';
import { MemberSelect, StatusSelect } from './fields';

const FIELD_LABEL: Record<string, string> = {
  title: 'the title', description: 'the description', estimate_hours: 'the estimate', due_date: 'the due date',
  required_skills: 'the skills', milestone_id: 'the milestone', position: 'the order', depends_on: 'what it waits on',
};

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${wide ? 'col-span-2' : ''}`}>
      <span className="text-[12px] font-semibold text-ink-muted">{label}</span>
      {children}
    </div>
  );
}

/** One line of history, in words. */
function describe(event: TaskEvent, names: Map<string, string>): string {
  const who = event.source === 'ai' ? 'Clovio' : event.actor_name ?? 'Someone';
  const data = event.data as Record<string, unknown>;
  switch (event.kind) {
    case 'created':
      return event.source === 'ai' ? 'Added by the AI plan' : `${who} added it`;
    case 'status':
      return `${who} moved it to ${STATUS_LABEL[data.to as Task['status']]?.toLowerCase() ?? data.to}`;
    case 'assigned':
      return data.to ? `${who} gave it to ${names.get(data.to as string) ?? 'someone who left'}` : `${who} unassigned it`;
    case 'edited':
      return `${who} changed ${Object.keys(data.fields as object).map((f) => FIELD_LABEL[f] ?? f).join(', ')}`;
    case 'deleted':
      return `${who} deleted it`;
    default:
      return '';
  }
}

export default function TaskDrawer({ task, project, tasks, canManage, onClose }: {
  task: Task; project: Project; tasks: Task[]; canManage: boolean; onClose: () => void;
}) {
  const actions = useTaskActions(project.id);
  const events = useTaskEvents(task.id);
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const names = new Map(project.members.map((m) => [m.user_id, m.name]));
  const others = tasks.filter((t) => t.id !== task.id && !task.depends_on.includes(t.id));
  const change = actions.change.bind(null, task);
  const due = task.due_date ?? project.milestones.find((m) => m.id === task.milestone_id)?.due_date;

  const { closing, dismiss } = useDismiss(onClose);
  const panelRef = useRef<HTMLElement>(null);
  const historyRef = useRef<HTMLElement>(null);
  useModal(panelRef, dismiss);
  const swipe = useSwipeDown(panelRef, dismiss);
  useArrivals(historyRef, events.data);
  const state = closing ? 'closed' : 'open';

  const addNote = useMutation({
    mutationFn: (text: string) => api.post(`/api/tasks/${task.id}/notes`, { text }),
    onSuccess: () => {
      setNote('');
      qc.invalidateQueries({ queryKey: keys.events(task.id) });
    },
    onError: (error) => toast(errorMessage(error, "Couldn't add the note.")),
  });
  const submitNote = (e: FormEvent) => {
    e.preventDefault();
    if (note.trim()) addNote.mutate(note.trim());
  };

  return createPortal(
    <div className="clv-overlay" data-state={state}>
      <div className="clv-scrim" data-state={state} onClick={dismiss} aria-hidden="true" />
      <aside ref={panelRef} role="dialog" aria-modal="true" aria-label={task.title} tabIndex={-1} data-state={state} className="clv-drawer">
        <div className="clv-grabber-zone" {...swipe} aria-hidden="true">
          <span className="clv-grabber" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-5 sm:p-6">
        <div className="clv-drag-handle flex items-start gap-2" {...swipe}>
          <EditableText grow ariaLabel="Title" className="min-w-0 flex-1 resize-none rounded-md bg-transparent text-title font-bold leading-snug focus:bg-surface-sunken" value={task.title} onSave={(title) => change({ title }, 'Renamed')} />
          {canManage && (
            <button
              type="button"
              className="clv-icon-btn h-9 w-9 bg-ground"
              aria-label="Delete this task"
              onClick={() => {
                actions.removeLater([task.id], 'Task deleted');
                dismiss();
              }}
            >
              <Trash2 aria-hidden="true" />
            </button>
          )}
          <button type="button" className="clv-icon-btn h-9 w-9 bg-ground" aria-label="Close" onClick={dismiss}>
            <X aria-hidden="true" />
          </button>
        </div>

        {/* A task without its own date is due with its milestone; say which, so the red makes sense. */}
        {task.status !== 'done' && (task.at_risk || task.forecast_finish) && (
          <p className={`rounded-lg px-3 py-2 text-[12px] ${task.at_risk ? 'bg-danger-soft text-danger-text' : 'bg-surface-sunken text-ink-muted'}`}>
            {task.forecast_finish ? `Should be done ${fmtDate(task.forecast_finish)}` : "Doesn't fit in anyone's time yet"}
            {task.at_risk && due && `, after ${task.due_date ? 'its due date' : "its milestone's date"} (${fmtDate(due)})`}.
          </p>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Status"><StatusSelect className="h-10 w-full px-3 [&_.clv-caret]:ml-auto" value={task.status} onChange={(status) => change({ status }, `Marked ${STATUS_LABEL[status].toLowerCase()}`)} /></Field>
          <Field label="Assignee"><MemberSelect className="clv-field-box w-full" value={task.assignee_id} members={project.members} onChange={(assignee_id) => change({ assignee_id }, 'Reassigned')} /></Field>
          <Field label="Due"><DateField ariaLabel="Due date" className="clv-field clv-field-box w-full" value={task.due_date} onSave={(due_date) => change({ due_date }, 'Due date changed')} /></Field>
          <Field label="Hours of work"><HoursField ariaLabel="Hours of work" className="clv-field clv-field-box w-full" value={task.estimate_hours} onSave={(estimate_hours) => change({ estimate_hours }, 'Estimate changed')} /></Field>
          <Field label="Milestone" wide>
            <Menu
              label="Milestone"
              value={task.milestone_id}
              options={[{ value: null as string | null, label: 'No milestone' }, ...project.milestones.map((m) => ({ value: m.id as string | null, label: m.title }))]}
              onChange={(milestone_id) => change({ milestone_id }, 'Moved')}
              className="clv-field clv-field-box w-full"
            >
              <Flag aria-hidden="true" className="clv-field-icon" />
              <span className="min-w-0 truncate">{project.milestones.find((m) => m.id === task.milestone_id)?.title ?? 'No milestone'}</span>
            </Menu>
          </Field>
          <Field label="Skills" wide>
            <EditableText ariaLabel="Skills, comma-separated" className="clv-input h-10 px-3 text-[13px]" placeholder="e.g. catering" allowEmpty value={task.required_skills.join(', ')} onSave={(v) => change({ required_skills: splitSkills(v) }, 'Skills changed')} />
          </Field>
        </div>

        {/* Notes stored before Mon 7 Dec 2026 carry dates after " · " that have since gone stale; the forecast is above. */}
        {task.assignment_note && task.assignee_id && (
          <p className="text-[12px] text-ink-muted">
            Why {names.get(task.assignee_id)?.split(' ')[0] ?? 'this person'}: {task.assignment_note.split(' · ')[0]}
          </p>
        )}

        <Field label="Description">
          <EditableText multiline allowEmpty ariaLabel="Description" className="clv-input" placeholder="What does done look like?" value={task.description} onSave={(description) => change({ description }, 'Description saved')} />
        </Field>

        <Field label="Waits on">
          <div className="flex flex-wrap gap-1.5">
            {task.depends_on.map((id) => (
              <span key={id} className="clv-chip">
                {tasks.find((t) => t.id === id)?.title ?? 'A deleted task'}
                <button type="button" aria-label="Stop waiting on this" onClick={() => change({ depends_on: task.depends_on.filter((d) => d !== id) }, 'Updated')}>
                  <X aria-hidden="true" />
                </button>
              </span>
            ))}
            {!task.depends_on.length && <span className="text-[12px] text-ink-muted">Nothing; it can start any time.</span>}
          </div>
          {others.length > 0 && (
            <Menu
              label="Add a task this one waits on"
              options={others.map((t) => ({ value: t.id, label: t.title }))}
              onChange={(id) => change({ depends_on: [...task.depends_on, id] }, 'Updated')}
              className="clv-field mt-1 self-start text-ink-muted"
            >
              <Plus aria-hidden="true" className="clv-field-icon" />
              Add a task it waits on
            </Menu>
          )}
        </Field>

        <section ref={historyRef} className="flex flex-col gap-3 border-t border-line pt-4">
          <h3 className="text-[14px] font-bold">Notes and history</h3>
          <form onSubmit={submitNote} className="flex gap-2">
            <input aria-label="Add a note" enterKeyHint="send" className="clv-input" placeholder="Add a note, e.g. supplies are delivered" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="submit" className="clv-btn clv-btn-secondary bg-ground" disabled={addNote.isPending || !note.trim()}>{addNote.isPending ? 'Adding…' : 'Add'}</button>
          </form>
          {events.data?.map((event) => (
            <div key={event.id} data-arrive={event.id} className="text-[12px]">
              {event.kind === 'note' ? (
                <div className="rounded-lg bg-surface-sunken px-3 py-2">
                  <div className="font-semibold">{event.actor_name ?? 'Someone'}{event.source === 'voice' && ' (by voice)'}</div>
                  <div className="whitespace-pre-wrap text-[13px]">{String((event.data as { text?: string }).text ?? '')}</div>
                </div>
              ) : (
                <span className="text-ink-muted">{describe(event, names)}{event.source === 'voice' && ' (by voice)'}</span>
              )}
              <span className="ml-2 text-ink-subtle">{fmtAgo(event.created_at)}</span>
            </div>
          ))}
        </section>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
