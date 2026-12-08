import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Play, Users } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { Project, Task } from '../../api/types';
import { fmtDate, STATUS_LABEL } from '../../lib/format';
import { DateField, EditableText } from '../../ui/Editable';
import { Row, Section, SwitchRow } from '../../ui/SettingsRows';
import { toast } from '../../ui/toast';
import { keys } from '../projects/queries';

type Status = Project['status'];

const STATUSES: { id: Exclude<Status, 'planning'>; label: string; sub: string; done: string }[] = [
  { id: 'active', label: 'Active', sub: 'Work is under way. People hear about tasks given to them.', done: 'Back to active' },
  { id: 'done', label: 'Done', sub: 'Finished. It stays in Projects, after the active ones, and goes quiet.', done: 'Marked done' },
  { id: 'archived', label: 'Archived', sub: 'Put away: off the sidebar and quiet. Still under Projects.', done: 'Archived' },
];

/** A cell for a CSV file: quoted, with quotes doubled, so commas and line breaks in titles survive. */
const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;

/** The project's own settings: its details, status, your notifications from it, its data, and leaving or deleting it.
 * Managers change the details and status; everyone sees them. */
export default function ProjectSettingsPanel({ project: p, tasks, canManage, onPeople, onDelete }: {
  project: Project;
  tasks: Task[];
  canManage: boolean;
  onPeople: () => void;
  onDelete: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.project(p.id) });
    qc.invalidateQueries({ queryKey: keys.projects });
  };

  // Shown at once; a failure puts it back and says so.
  const patch = useMutation({
    mutationFn: (body: Partial<Pick<Project, 'name' | 'brief' | 'deadline' | 'status'>>) => api.patch(`/api/projects/${p.id}`, body),
    onMutate: (body) => {
      const before = qc.getQueryData<Project>(keys.project(p.id));
      if (before) qc.setQueryData<Project>(keys.project(p.id), { ...before, ...body });
      return { before };
    },
    onSuccess: (_data, body) => {
      if (body.status) toast(body.status === 'active' && p.status === 'planning' ? 'Project started' : STATUSES.find((s) => s.id === body.status)?.done ?? 'Saved');
    },
    onError: (error, _body, context) => {
      if (context?.before) qc.setQueryData(keys.project(p.id), context.before);
      toast(errorMessage(error, "Couldn't save that."));
    },
    onSettled: refresh,
  });
  const mute = useMutation({
    mutationFn: (muted: boolean) => api.patch(`/api/projects/${p.id}/me`, { muted }),
    onMutate: (muted) => {
      const before = qc.getQueryData<Project>(keys.project(p.id));
      if (before) qc.setQueryData<Project>(keys.project(p.id), { ...before, muted });
      return { before };
    },
    onError: (error, _muted, context) => {
      if (context?.before) qc.setQueryData(keys.project(p.id), context.before);
      toast(errorMessage(error, "Couldn't save that."));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.project(p.id) }),
  });
  const leave = useMutation({
    mutationFn: () => api.post(`/api/projects/${p.id}/leave`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: keys.project(p.id) });
      qc.invalidateQueries({ queryKey: keys.projects });
      toast(`You left ${p.name || 'the project'}`);
      navigate('/', { replace: true });
    },
    onError: (error) => toast(errorMessage(error, "Couldn't leave the project.")),
  });
  const [leaving, setLeaving] = useState(false);

  const owners = p.members.filter((m) => m.role === 'owner').length;
  const managers = p.members.filter((m) => m.role === 'manager').length;
  const onlyOwner = p.role === 'owner' && owners === 1;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const download = () => {
    const name = new Map(p.members.map((m) => [m.user_id, m.name]));
    const milestone = new Map(p.milestones.map((m) => [m.id, m]));
    const order = (t: Task) => (t.milestone_id ? p.milestones.findIndex((m) => m.id === t.milestone_id) : p.milestones.length);
    const rows = [
      ['Milestone', 'Task', 'Status', 'Person', 'Due', 'Hours', 'Skills', 'Should be done', 'At risk', 'Description'],
      // In plan order: milestone by milestone (those without one last), then each task's place in it.
      ...[...tasks].sort((a, b) => order(a) - order(b) || a.position - b.position).map((t) => {
        const m = t.milestone_id ? milestone.get(t.milestone_id) : undefined;
        return [
          m?.title, t.title, STATUS_LABEL[t.status], t.assignee_id ? name.get(t.assignee_id) : '', t.due_date ?? m?.due_date ?? '',
          t.estimate_hours ?? '', t.required_skills.join(', '), t.status === 'done' ? '' : t.forecast_finish ?? '', t.at_risk ? 'Yes' : '', t.description,
        ];
      }),
    ];
    // The byte order mark makes Excel read it as UTF-8, so names with accents come through.
    const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${(p.name || 'project').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase()}-tasks.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <Section id="project-details" title="Details" sub={canManage ? 'What the project is and when it has to be done.' : 'Managers can change these.'}>
        <Row title="Name">
          {canManage ? (
            <EditableText ariaLabel="Project name" className="clv-input w-full sm:w-72" placeholder="Untitled project" value={p.name} onSave={(name) => patch.mutate({ name })} />
          ) : (
            <span className="text-[14px]">{p.name || 'Untitled project'}</span>
          )}
        </Row>
        <Row title="Deadline" sub="The event day, or when everything has to be done. Forecasts and risk are measured against it.">
          {canManage ? (
            <DateField ariaLabel="Deadline" className="clv-field clv-field-box" empty="Add a date" value={p.deadline} onSave={(deadline) => patch.mutate({ deadline })} />
          ) : (
            <span className="text-[14px]">{p.deadline ? fmtDate(p.deadline) : 'No deadline'}</span>
          )}
        </Row>
        <Row title="Brief" sub="What Clovio plans from: the goal, the scale and anything fixed." stack>
          {canManage ? (
            <EditableText multiline allowEmpty ariaLabel="Brief" className="clv-input max-h-96 min-h-28 w-full text-[14px] leading-relaxed [field-sizing:content]" placeholder="Describe the project, e.g. a launch evening for 120 guests" value={p.brief} onSave={(brief) => patch.mutate({ brief })} />
          ) : (
            <p className="max-h-60 overflow-auto whitespace-pre-wrap rounded-2xl bg-surface-sunken px-4 py-3 text-[13px] leading-relaxed text-ink-muted">{p.brief || 'No brief yet.'}</p>
          )}
        </Row>
      </Section>

      <Section id="project-status" title="Status" sub="Done and archived projects are quiet: nobody is notified of changes in them.">
        {p.status === 'planning' ? (
          <Row title="Draft plan" sub={tasks.length ? 'Nobody has been told about it yet. Starting it tells each person what’s theirs.' : 'Add tasks or make the plan with Clovio, then start it.'}>
            {canManage && (
              <button type="button" className="clv-btn clv-btn-primary clv-btn-sm" disabled={!tasks.length || patch.isPending} onClick={() => patch.mutate({ status: 'active' })}>
                <Play aria-hidden="true" /> Start the project
              </button>
            )}
          </Row>
        ) : (
          <fieldset className="py-4" disabled={!canManage}>
            <legend className="sr-only">Status</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {STATUSES.map((s) => (
                <label key={s.id} className="clv-choice">
                  <input type="radio" name="project-status" className="sr-only" checked={p.status === s.id} onChange={() => patch.mutate({ status: s.id })} />
                  <span className="text-[14px] font-semibold">{s.label}</span>
                  <span className="text-[12px] leading-snug text-ink-muted">{s.sub}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </Section>

      <Section id="project-notifications" title="Your notifications">
        <SwitchRow
          title={`Notifications from ${p.name || 'this project'}`}
          sub="Turn off to hear nothing from this project under the bell. Only for you; your choices in Settings apply too."
          checked={!p.muted}
          onChange={(on) => mute.mutate(!on)}
        />
      </Section>

      <Section id="project-people" title="People">
        <Row
          title={`${p.members.length} ${p.members.length === 1 ? 'person' : 'people'}`}
          sub={[plural(owners, 'owner'), managers ? plural(managers, 'manager') : ''].filter(Boolean).join(', ') + '. Owners and managers change the plan’s details and people.'}
        >
          <button type="button" className="clv-btn clv-btn-outline clv-btn-sm" onClick={onPeople}>
            <Users aria-hidden="true" /> {canManage ? 'Manage people' : 'See people'}
          </button>
        </Row>
      </Section>

      <Section id="project-data" title="Data">
        <Row title="Download the tasks" sub="A CSV file for Excel or Google Sheets: every task with its milestone, status, person, dates and hours.">
          <button type="button" className="clv-btn clv-btn-outline clv-btn-sm" disabled={!tasks.length} onClick={download}>
            <Download aria-hidden="true" /> Download CSV
          </button>
        </Row>
      </Section>

      <Section id="project-leave" title={p.role === 'owner' ? 'Leave or delete' : 'Leave'}>
        <Row
          title="Leave the project"
          sub={onlyOwner ? 'You’re its only owner. Make someone else an owner in People first, or delete the project.' : 'Your open tasks go back to the team to give to someone else.'}
        >
          {leaving ? (
            <div className="flex items-center gap-2" role="group" aria-label={`Leave ${p.name || 'the project'}?`}>
              <button type="button" autoFocus className="clv-btn clv-btn-sm bg-danger text-on-primary" disabled={leave.isPending} onClick={() => leave.mutate()}>
                {leave.isPending ? 'Leaving…' : 'Leave'}
              </button>
              <button type="button" className="clv-btn clv-btn-sm clv-btn-outline" onClick={() => setLeaving(false)}>Cancel</button>
            </div>
          ) : (
            <button type="button" className="clv-btn clv-btn-outline clv-btn-sm text-danger-text" disabled={onlyOwner} onClick={() => setLeaving(true)}>
              Leave…
            </button>
          )}
        </Row>
        {p.role === 'owner' && (
          <Row title="Delete the project" sub="It goes for everyone, with its tasks, chat and meetings. This can’t be undone.">
            <button type="button" className="clv-btn clv-btn-outline clv-btn-sm text-danger-text" onClick={onDelete}>
              Delete…
            </button>
          </Row>
        )}
      </Section>
    </div>
  );
}
