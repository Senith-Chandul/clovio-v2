import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../api/client';
import { ChevronDown } from 'lucide-react';
import type { Member, Milestone, Project, Task } from '../../api/types';
import { STATUS_LABEL, fmtDate } from '../../lib/format';
import { newId } from '../../lib/id';
import { useArrivals } from '../../lib/motion';
import { DateField, EditableText, HoursField } from '../../ui/Editable';
import Menu from '../../ui/Menu';
import { toast } from '../../ui/toast';
import { keys, useTaskActions } from '../projects/queries';
import { MemberSelect, StatusSelect } from './fields';
import { STATUS_OPTIONS, memberOptions } from './options';

interface Props {
  project: Project;
  tasks: Task[];
  canManage: boolean;
  onOpen: (taskId: string) => void;
}

/** Tasks grouped by milestone. Every field edits in place; tick tasks to change several at once. */
// The bulk bar is dark, so its menus are inverse buttons.
const BAR = 'clv-btn clv-btn-sm clv-btn-inverse gap-1.5 px-3 [&_.clv-field-icon]:text-on-inverse [&_span]:text-on-inverse';

export default function TaskList({ project, tasks, canManage, onOpen }: Props) {
  const actions = useTaskActions(project.id);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const groups: { milestone: Milestone | null; tasks: Task[] }[] = [
    ...project.milestones.map((m) => ({ milestone: m, tasks: tasks.filter((t) => t.milestone_id === m.id) })),
    { milestone: null, tasks: tasks.filter((t) => !t.milestone_id || !project.milestones.some((m) => m.id === t.milestone_id)) },
  ];
  const ids = [...selected].filter((id) => tasks.some((t) => t.id === id));

  const bulk = (patch: Parameters<typeof actions.bulk.mutate>[0]['patch'], message: string) =>
    actions.bulk.mutate({ ids, patch }, { onSuccess: () => toast(message) });

  return (
    <div className="flex flex-col gap-4">
      {groups.map(({ milestone, tasks: group }) =>
        // "No milestone" shows when it has tasks, or when there are no milestones to add tasks to.
        milestone || group.length || !project.milestones.length ? (
          <MilestoneGroup
            key={milestone?.id ?? 'none'}
            project={project}
            milestone={milestone}
            tasks={group}
            canManage={canManage}
            selected={selected}
            onToggle={toggle}
            onOpen={onOpen}
          />
        ) : null,
      )}
      {canManage && <AddMilestone projectId={project.id} />}

      {ids.length > 0 && (
        <div role="toolbar" aria-label="Change the selected tasks" className="clv-float-bottom sticky z-10 flex max-w-full flex-wrap items-center justify-center gap-2 self-center rounded-[22px] bg-inverse px-3 py-2 text-on-inverse shadow-float animate-[clv-toast-in_280ms_cubic-bezier(0.22,1,0.36,1)_backwards] sm:px-4">
          <span className="px-1 text-[13px] font-semibold">{ids.length} selected</span>
          <Menu label="Set the status of the selected tasks" options={STATUS_OPTIONS} className={BAR} onChange={(s) => bulk({ status: s }, `Moved ${ids.length} to ${STATUS_LABEL[s].toLowerCase()}`)}>
            Status <ChevronDown aria-hidden="true" className="clv-caret" />
          </Menu>
          <Menu label="Assign the selected tasks" options={memberOptions(project.members)} className={BAR} onChange={(id) => bulk({ assignee_id: id }, `Reassigned ${ids.length}`)}>
            Assign <ChevronDown aria-hidden="true" className="clv-caret" />
          </Menu>
          <DateField ariaLabel="Due date for the selected tasks" className={BAR} empty="Due date" value={null} onSave={(d) => d && bulk({ due_date: d }, `Moved ${ids.length} to ${fmtDate(d)}`)} />
          {canManage && (
            <button
              type="button"
              className="clv-btn clv-btn-sm bg-danger-soft text-danger-text"
              onClick={() => {
                actions.removeLater(ids, `Deleted ${ids.length} ${ids.length === 1 ? 'task' : 'tasks'}`);
                setSelected(new Set());
              }}
            >
              Delete
            </button>
          )}
          <button type="button" className="clv-btn clv-btn-sm clv-btn-inverse" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}
    </div>
  );
}

function MilestoneGroup({ project, milestone, tasks, canManage, selected, onToggle, onOpen }: {
  project: Project; milestone: Milestone | null; tasks: Task[]; canManage: boolean; selected: Set<string>;
  onToggle: (id: string) => void; onOpen: (id: string) => void;
}) {
  const actions = useTaskActions(project.id);
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const editMilestone = useMutation({
    mutationFn: (patch: { title?: string; due_date?: string | null }) => api.patch(`/api/milestones/${milestone!.id}`, patch),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.project(project.id) }),
    onError: (error) => toast(errorMessage(error, "Couldn't save the milestone.")),
  });
  const done = tasks.filter((t) => t.status === 'done').length;
  const box = useRef<HTMLElement>(null);
  useArrivals(box, tasks);

  const addTask = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    actions.create.mutate({ id: newId(), title: title.trim(), milestone_id: milestone?.id ?? null });
    setTitle('');
  };

  return (
    <section ref={box} className="clv-card gap-1">
      <div className="clv-card-head flex-wrap pb-2">
        <div className="min-w-48 flex-1">
          {milestone && canManage ? (
            <EditableText grow ariaLabel="Milestone title" className="block w-full resize-none rounded-md leading-snug bg-transparent text-title font-bold focus:bg-surface-sunken" value={milestone.title} onSave={(v) => editMilestone.mutate({ title: v })} />
          ) : (
            <h2 className="clv-card-title">{milestone?.title ?? 'No milestone'}</h2>
          )}
          <p className="clv-card-sub">{done}/{tasks.length} done{milestone?.description ? ` · ${milestone.description}` : ''}</p>
        </div>
        {milestone && (canManage ? (
          <DateField ariaLabel="Milestone due date" prefix="Due " empty="Set a date" value={milestone.due_date} onSave={(d) => editMilestone.mutate({ due_date: d })} />
        ) : (
          milestone.due_date && <span className="clv-chip">Due {fmtDate(milestone.due_date)}</span>
        ))}
      </div>

      {tasks.map((t) => (
        <TaskRow key={t.id} task={t} members={project.members} checked={selected.has(t.id)} onToggle={onToggle} onOpen={onOpen} actions={actions} />
      ))}

      <form onSubmit={addTask} className="border-t border-line pt-3">
        <input aria-label={`Add a task to ${milestone?.title ?? 'no milestone'}`} className="clv-select h-9 w-full text-[13px]" enterKeyHint="done" placeholder="Add a task, then press Enter" value={title} onChange={(e) => setTitle(e.target.value)} />
      </form>
    </section>
  );
}

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in the viewer's own time zone

function TaskRow({ task, members, checked, onToggle, onOpen, actions }: {
  task: Task; members: Member[]; checked: boolean; onToggle: (id: string) => void; onOpen: (id: string) => void;
  actions: ReturnType<typeof useTaskActions>;
}) {
  const done = task.status === 'done';
  const overdue = !done && !!task.due_date && task.due_date < today();
  const risk = task.at_risk && !done;
  return (
    <div data-arrive={task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line py-2">
      <input type="checkbox" aria-label={`Select ${task.title}`} className="h-4 w-4 flex-none accent-primary" checked={checked} onChange={() => onToggle(task.id)} />
      <button type="button" onClick={() => onOpen(task.id)} className="group min-h-10 min-w-0 flex-[1_1_12rem] text-left">
        <span className={`block text-[14px] font-semibold line-through transition-[color,text-decoration-color] duration-300 group-hover:text-primary ${done ? 'text-ink-subtle decoration-ink-subtle' : 'decoration-transparent'}`}>{task.title}</span>
        {risk && (
          <span className="block text-[12px] text-danger-text" title={task.assignment_note}>
            {task.forecast_finish ? `At risk: should finish ${fmtDate(task.forecast_finish)}` : "At risk: doesn't fit anyone's time yet"}
          </span>
        )}
      </button>
      {/* Fixed widths on wider screens line the values up in columns, like a table. */}
      <div className="flex w-full items-center gap-1 pl-7 sm:w-auto sm:gap-2 sm:pl-0">
        <span className="sm:w-[7.5rem]">
          <StatusSelect label={`Status of ${task.title}`} value={task.status} onChange={(status) => actions.change(task, { status }, `Marked ${STATUS_LABEL[status].toLowerCase()}`)} />
        </span>
        <span className="sm:w-32">
          <MemberSelect label={`Assignee of ${task.title}`} className="max-w-full" value={task.assignee_id} members={members} onChange={(assignee_id) => actions.change(task, { assignee_id }, 'Reassigned')} />
        </span>
        {/* An empty date only shows on wider screens; a phone sets it in the drawer. */}
        <span className={`sm:block sm:w-28 ${task.due_date ? '' : 'hidden'}`}>
          <DateField ariaLabel={`Due date for ${task.title}`} tone={overdue ? 'text-danger-text font-semibold' : ''} value={task.due_date} onSave={(due_date) => actions.change(task, { due_date }, 'Due date changed')} />
        </span>
        {/* On a phone the hours live in the task drawer (tap the title), so each row stays one line of values. */}
        <span className="hidden w-20 sm:block">
          <HoursField ariaLabel={`Hours for ${task.title}`} value={task.estimate_hours} onSave={(estimate_hours) => actions.change(task, { estimate_hours }, 'Estimate changed')} />
        </span>
      </div>
    </div>
  );
}

function AddMilestone({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const add = useMutation({
    mutationFn: () => api.post(`/api/projects/${projectId}/milestones`, { title: title.trim() }),
    onSuccess: () => {
      setTitle('');
      qc.invalidateQueries({ queryKey: keys.project(projectId) });
    },
    onError: (error) => toast(errorMessage(error, "Couldn't add the milestone.")),
  });
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate(); }}>
      <input aria-label="New milestone" className="clv-input min-w-0 max-w-sm bg-surface" placeholder="Add a milestone" value={title} onChange={(e) => setTitle(e.target.value)} />
      <button type="submit" className="clv-btn clv-btn-secondary" disabled={add.isPending}>Add</button>
    </form>
  );
}
