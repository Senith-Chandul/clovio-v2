import { Link } from 'react-router';
import { AlertTriangle, Flag, FolderKanban, Plus } from 'lucide-react';
import { errorMessage } from '../../api/client';
import type { ProjectSummary } from '../../api/types';
import AppShell from '../../layout/AppShell';
import { ROLE_LABEL, fmtDate } from '../../lib/format';
import { usePrefetch } from '../../lib/prefetch';
import Avatar from '../../ui/Avatar';
import { Skeleton } from '../../ui/Skeleton';
import { useProjects } from './queries';

const STATUS: Record<ProjectSummary['status'], [string, string] | null> = {
  planning: ['Draft plan', 'clv-chip clv-chip-warn'],
  active: null, // the usual case needs no label
  done: ['Done', 'clv-chip clv-chip-good'],
  archived: ['Archived', 'clv-chip clv-chip-quiet'],
};

const newProject = (
  <Link to="/projects/new" className="clv-btn clv-btn-primary">
    <Plus aria-hidden="true" /> New project
  </Link>
);

/** Whole days from today to an ISO date, in the viewer's own time zone. */
const daysUntil = (iso: string) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((new Date(`${iso}T00:00:00`).getTime() - today.getTime()) / 86_400_000);
};

/** The countdown on the right of a project: what an event organiser checks first. */
function Countdown({ project }: { project: ProjectSummary }) {
  if (project.status === 'done' || project.status === 'archived' || !project.deadline) {
    return <div className="clv-countdown"><span className="clv-countdown-label">{project.deadline ? `Due ${fmtDate(project.deadline)}` : 'No deadline'}</span></div>;
  }
  const days = daysUntil(project.deadline);
  const late = days < 0;
  return (
    <div className="clv-countdown" data-tone={late ? 'bad' : days <= 7 ? 'soon' : undefined}>
      <span className="clv-countdown-number">{days === 0 ? 'Today' : Math.abs(days)}</span>
      <span className="clv-countdown-label">
        {days === 0 ? `due ${fmtDate(project.deadline)}` : late ? `${Math.abs(days) === 1 ? 'day' : 'days'} late` : `${days === 1 ? 'day' : 'days'} to ${fmtDate(project.deadline)}`}
      </span>
    </div>
  );
}

function ProjectRow({ project: p }: { project: ProjectSummary }) {
  const prefetch = usePrefetch();
  const percent = p.tasks_total ? Math.round((p.tasks_done / p.tasks_total) * 100) : 0;
  const status = STATUS[p.status];
  const extra = (p.member_count ?? 0) - (p.members?.length ?? 0);
  return (
    <Link to={`/projects/${p.id}`} className="clv-card clv-project" {...prefetch(`/projects/${p.id}`)}>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="clv-project-name">{p.name || 'Untitled project'}</h2>
            {status && <span className={status[1]}>{status[0]}</span>}
          </div>
          <p className="clv-card-sub">
            {ROLE_LABEL[p.role]} · {p.member_count ?? 1} {p.member_count === 1 ? 'person' : 'people'}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-[12px]">
            <span className="text-ink-muted">{p.tasks_total ? `${p.tasks_done} of ${p.tasks_total} tasks done` : 'No tasks yet'}</span>
            <span className="font-semibold tabular-nums">{percent}%</span>
          </div>
          <div className="clv-progress" role="progressbar" aria-label="Tasks done" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px]">
          {!!p.members?.length && (
            <span className="clv-avatar-stack" aria-label={`${p.member_count} people`}>
              {p.members.map((name) => <Avatar key={name} name={name} size="sm" />)}
              {extra > 0 && <span className="clv-avatar clv-avatar-sm bg-ground text-ink-muted">+{extra}</span>}
            </span>
          )}
          {p.next_milestone && (
            <span className="flex min-w-0 items-center gap-1.5 text-ink-muted">
              <Flag aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
              <span className="truncate">
                Next: <span className="font-semibold text-ink">{p.next_milestone}</span>
                {p.next_milestone_due && (daysUntil(p.next_milestone_due) < 0 ? `, was due ${fmtDate(p.next_milestone_due)}` : `, ${fmtDate(p.next_milestone_due)}`)}
              </span>
            </span>
          )}
          {!!p.overdue && (
            <span className="clv-chip clv-chip-bad">
              <AlertTriangle aria-hidden="true" /> {p.overdue} overdue
            </span>
          )}
        </div>
      </div>
      <Countdown project={p} />
    </Link>
  );
}

export default function ProjectsPage() {
  const projects = useProjects();
  const sorted = projects.data ?? [];

  return (
    <AppShell title="Projects" subtitle="Everything you're working on, soonest first" actions={newProject}>
      {projects.isError && <p className="text-sm text-danger-text">{errorMessage(projects.error, "Couldn't load your projects.")}</p>}
      {projects.isPending && (
        <div className="flex flex-col gap-3" role="status" aria-label="Loading your projects">
          {[0, 1].map((i) => <Skeleton key={i} className="h-44 w-full rounded-[var(--radius-xl)]" />)}
        </div>
      )}
      {projects.data?.length === 0 && (
        <section className="clv-card items-center py-16 text-center">
          <span className="clv-stat-icon">
            <FolderKanban aria-hidden="true" />
          </span>
          <h2 className="clv-card-title">No projects yet</h2>
          <p className="max-w-sm text-[13px] text-ink-muted">Start one from a brief, or wait for someone to add you to theirs.</p>
          {newProject}
        </section>
      )}
      {sorted.length > 0 && (
        <div className="flex flex-col gap-3">
          {sorted.map((p) => <ProjectRow key={p.id} project={p} />)}
        </div>
      )}
    </AppShell>
  );
}
