import { useRef, useState } from 'react';
import type { Project, Task, TaskStatus } from '../../api/types';
import { STATUS_LABEL, STATUSES, fmtDate } from '../../lib/format';
import { useArrivals } from '../../lib/motion';
import Avatar from '../../ui/Avatar';
import { useTaskActions } from '../projects/queries';
import { ArrowRightLeft } from 'lucide-react';
import Menu from '../../ui/Menu';
import { STATUS_OPTIONS } from './options';

/** Columns by status. Drag cards on a computer; every card also has a status menu, for phones and keyboards. */
export default function TaskBoard({ project, tasks, onOpen }: { project: Project; tasks: Task[]; onOpen: (id: string) => void }) {
  const actions = useTaskActions(project.id);
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const board = useRef<HTMLDivElement>(null);
  // Keyed by status too, so a card that changes column eases into its new place.
  useArrivals(board, tasks.map((t) => t.status).join());
  const names = new Map(project.members.map((m) => [m.user_id, m.name]));
  const move = (task: Task, status: TaskStatus) => {
    if (task.status !== status) actions.change(task, { status }, `Moved to ${STATUS_LABEL[status].toLowerCase()}`);
  };

  return (
    // On a phone the columns sit side by side and swipe, snapping one into view, instead of a 25-card column
    // standing between you and "In progress".
    <div ref={board} className="flex items-start gap-3 overflow-x-auto overscroll-x-contain max-md:-mx-[var(--gutter-l)] max-md:snap-x max-md:snap-mandatory max-md:scroll-px-[var(--gutter-l)] max-md:px-[var(--gutter-l)] md:grid md:grid-cols-2 md:overflow-visible xl:grid-cols-4">
      {STATUSES.map((status) => {
        const column = tasks.filter((t) => t.status === status);
        return (
          <section
            key={status}
            aria-label={STATUS_LABEL[status]}
            className={`clv-card min-h-40 w-[85%] flex-none snap-start gap-2 transition-shadow md:w-auto duration-150 ${over === status ? 'shadow-[inset_0_0_0_2px_var(--primary)]' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (over !== status) setOver(status);
            }}
            // Moving over a card inside the column fires dragleave on the column; only a real exit clears it.
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              setDragging(null);
              const task = tasks.find((t) => t.id === e.dataTransfer.getData('text/plain'));
              if (task) move(task, status);
            }}
          >
            <header className="flex items-center justify-between">
              <h2 className="text-[14px] font-bold">{STATUS_LABEL[status]}</h2>
              <span className="clv-chip">{column.length}</span>
            </header>
            {!column.length && <p className="py-2 text-[12px] text-ink-subtle">{over === status ? 'Drop it here' : 'Nothing here'}</p>}
            {column.map((task) => {
              const assignee = task.assignee_id ? names.get(task.assignee_id) : undefined;
              return (
                <article
                  key={task.id}
                  data-arrive={`${task.id}:${task.status}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', task.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDragging(task.id);
                  }}
                  // The whole card opens the task, except its menu.
                  onClick={(e) => !(e.target as HTMLElement).closest('button, [role="menu"]') && onOpen(task.id)}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  className={`flex cursor-grab flex-col gap-2.5 rounded-lg bg-surface-sunken p-3 transition-opacity duration-150 active:cursor-grabbing ${dragging === task.id ? 'opacity-40' : ''}`}
                >
                  <button type="button" onClick={() => onOpen(task.id)} className="text-left text-[13px] font-semibold leading-snug transition-colors hover:text-primary">
                    {task.title}
                  </button>
                  <div className="flex items-center gap-1.5">
                    {assignee ? (
                      <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-muted">
                        <Avatar name={assignee} size="sm" />
                        <span className="truncate">{assignee.split(' ')[0]}</span>
                      </span>
                    ) : (
                      <span className="text-[12px] text-ink-subtle">Unassigned</span>
                    )}
                    {task.due_date && <span className="clv-chip clv-chip-quiet flex-none">{fmtDate(task.due_date)}</span>}
                    {task.at_risk && status !== 'done' && <span className="clv-chip clv-chip-bad flex-none" title={task.assignment_note}>At risk</span>}
                    {/* Dragging is for a mouse; this menu moves the card on a phone or from the keyboard. */}
                    <Menu label={`Move ${task.title}`} value={task.status} options={STATUS_OPTIONS} onChange={(s) => move(task, s)} className="clv-icon-btn ml-auto h-8 w-8 bg-transparent text-ink-subtle">
                      <ArrowRightLeft aria-hidden="true" className="!h-4 !w-4" />
                    </Menu>
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
