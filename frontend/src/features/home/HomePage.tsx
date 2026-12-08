import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { ReactNode } from 'react';
import {
  AlertTriangle, CalendarClock, CalendarDays, CheckCircle2, ChevronRight, CircleSlash, Flag, FolderKanban, Hourglass,
  ListChecks, Plus, Rocket, TrendingUp, UserX,
} from 'lucide-react';
import { errorMessage } from '../../api/client';
import { q } from '../../api/queries';
import type { MyTask, ProjectHealth, ProjectSummary, UpcomingMeeting } from '../../api/types';
import AppShell from '../../layout/AppShell';
import { STATUS_LABEL, fmtDate, fmtTime, isManager } from '../../lib/format';
import { usePrefetch } from '../../lib/prefetch';
import { Skeleton } from '../../ui/Skeleton';
import { useMe } from '../auth/useMe';
import { useProjects } from '../projects/queries';

const WEEK = 7;
const ATTENTION_MAX = 6;

/** Whole days from today to an ISO date, in the viewer's own time zone. */
const daysUntil = (iso: string) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((new Date(`${iso.slice(0, 10)}T00:00:00`).getTime() - today.getTime()) / 86_400_000);
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const daysLate = (p: ProjectHealth) =>
  p.predicted_finish && p.deadline ? Math.round((Date.parse(p.predicted_finish) - Date.parse(p.deadline)) / 86_400_000) : 0;

function greeting(name?: string) {
  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Hello' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return name ? `${hello}, ${name.split(' ')[0]}` : hello;
}

const newProject = (
  <Link to="/projects/new" className="clv-btn clv-btn-primary">
    <Plus aria-hidden="true" /> New project
  </Link>
);

/** The home page: how every project stands, what needs someone now, and your own week. */
export default function HomePage() {
  const me = useMe().data;
  const dashboard = useQuery(q.dashboard());
  const projects = useProjects();
  const myTasks = useQuery(q.myTasks());

  const health = dashboard.data?.projects ?? [];
  const closed = (projects.data ?? []).filter((p) => p.status === 'done' || p.status === 'archived');
  const active = health.filter((p) => p.status === 'active');
  const late = active.filter((p) => daysLate(p) > 0);
  const week = (myTasks.data ?? []).filter((t) => t.due && daysUntil(t.due) <= WEEK);
  const overdue = week.filter((t) => t.due && daysUntil(t.due) < 0);
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const loading = dashboard.isPending || projects.isPending;
  const empty = !loading && projects.data?.length === 0;

  const state = active.length === 0
    ? 'Nothing has started yet.'
    : late.length === 0
      ? active.length === 1 ? `${active[0].name} is on track.` : `All ${active.length} projects are on track.`
      : active.length === 1 ? `${late[0].name} is heading past its deadline.` : `${late.length} of ${active.length} projects are heading past their deadline.`;
  const subtitle = loading || empty ? today : `${today}. ${state}`;

  return (
    <AppShell title={greeting(me?.name)} pageTitle="Home" subtitle={subtitle} actions={newProject}>
      {(dashboard.isError || projects.isError) && (
        <p className="text-sm text-danger-text">{errorMessage(dashboard.error ?? projects.error, "Couldn't load your projects.")}</p>
      )}
      {loading && <HomeSkeleton />}
      {empty && (
        <section className="clv-card items-center py-16 text-center">
          <span className="clv-stat-icon">
            <FolderKanban aria-hidden="true" />
          </span>
          <h2 className="clv-card-title">No projects yet</h2>
          <p className="max-w-sm text-[13px] text-ink-muted">Start one from a brief, or wait for someone to add you to theirs.</p>
          {newProject}
        </section>
      )}
      {!loading && !empty && (
        <div className="flex flex-col gap-5">
          <div className="clv-stat-grid">
            <Stat label="Projects" icon={<Rocket />} value={active.length}
              sub={health.length > active.length ? `started, ${plural(health.length - active.length, 'draft')}` : 'started'} />
            <Stat label="On track" icon={<TrendingUp />} value={active.length ? `${active.length - late.length} of ${active.length}` : '–'}
              sub="by their deadline" tone={active.length > 0 && late.length === 0 ? 'positive' : undefined} />
            <Stat label="Heading late" icon={<Hourglass />} value={late.length}
              sub={late.length ? `${plural(daysLate(late[0]), 'day')} over: ${late[0].name}` : 'none predicted'} tone={late.length ? 'spotlight' : undefined} />
            <Stat label="Your week" icon={<ListChecks />} value={plural(week.length, 'task')}
              sub={overdue.length ? `${overdue.length} already overdue` : 'due in the next 7 days'} />
          </div>

          {/* Wide screens: attention and projects on the left, your week and meetings as a sticky sidebar, so neither
              column leaves a hole beside the other. Phones: attention, your week, meetings, then projects. */}
          <div className="clv-home-grid">
            <div className="clv-home-attention min-w-0"><Attention health={health} overdue={overdue} /></div>
            <aside className="clv-home-aside flex min-w-0 flex-col gap-4">
              <YourWeek tasks={week} loading={myTasks.isPending} />
              <ComingUp meetings={dashboard.data?.meetings ?? []} />
            </aside>
            <div className="clv-home-projects flex min-w-0 flex-col gap-5">
              {health.length > 0 && (
                <section className="flex flex-col gap-3" aria-labelledby="home-projects">
                  <h2 id="home-projects" className="clv-section-title">Projects</h2>
                  <div className="clv-card clv-proj-list gap-0 p-2">
                    {health.map((p) => <ProjectRow key={p.id} project={p} />)}
                  </div>
                </section>
              )}
              {closed.length > 0 && <Closed projects={closed} />}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

function Stat({ label, icon, value, sub, tone }: { label: string; icon: ReactNode; value: ReactNode; sub: string; tone?: 'spotlight' | 'positive' }) {
  return (
    <div className={`clv-stat ${tone ? `clv-stat-${tone}` : ''}`}>
      <div className="clv-stat-label">
        {label}
        <span className="clv-stat-icon" aria-hidden="true">{icon}</span>
      </div>
      <div className="clv-stat-value">{value}</div>
      <p className="truncate text-[12px] text-ink-muted">{sub}</p>
    </div>
  );
}

// ── Needs attention ──────────────────────────────────────────────────────────

interface Item {
  key: string;
  rank: number; // lower comes first
  tone: 'bad' | 'warn' | 'info';
  icon: ReactNode;
  title: string;
  detail: string;
  to: string;
  action: string;
}

/** What someone should act on now, most urgent first: worked out from the same numbers as each project's Overview. */
function needs(health: ProjectHealth[], overdue: MyTask[]): Item[] {
  const items: Item[] = [];
  if (overdue.length) {
    items.push({
      key: 'mine-overdue', rank: 1, tone: 'bad', icon: <AlertTriangle />, to: '/my', action: 'Open My tasks',
      title: `${plural(overdue.length, 'of your tasks is', 'of your tasks are')} overdue`,
      detail: overdue.slice(0, 2).map((t) => t.title).join(', ') + (overdue.length > 2 ? ` and ${overdue.length - 2} more` : ''),
    });
  }
  for (const p of health) {
    const manager = isManager(p.role);
    const to = `/projects/${p.id}`;
    if (p.status === 'planning') {
      if (manager) items.push({ key: `${p.id}-draft`, rank: 4, tone: 'info', icon: <Rocket />, to, action: 'Review and start it', title: `${p.name} is still a draft`, detail: "Nobody has been told about it yet. Start it when the plan looks right." });
      continue;
    }
    const over = daysLate(p);
    if (over > 0) {
      items.push({
        key: `${p.id}-late`, rank: 0, tone: 'bad', icon: <Hourglass />, to, action: manager ? 'See what rebalancing moves' : 'See the forecast',
        title: `${p.name} is heading ${plural(over, 'day')} past its deadline`,
        detail: `Predicted finish ${fmtDate(p.predicted_finish)}, due ${fmtDate(p.deadline)}. ${plural(p.at_risk, 'task')} at risk.`,
      });
    } else if (p.late_milestones && p.next_milestone) {
      items.push({
        key: `${p.id}-milestone`, rank: 2, tone: 'warn', icon: <Flag />, to, action: 'Open the project',
        title: `${plural(p.late_milestones, 'milestone')} behind in ${p.name}`,
        detail: `Next up: ${p.next_milestone.title}, ${p.next_milestone.done} of ${p.next_milestone.total} done${p.next_milestone.due_date ? `, due ${fmtDate(p.next_milestone.due_date)}` : ''}.`,
      });
    }
    if (manager && p.blocked) {
      items.push({ key: `${p.id}-blocked`, rank: 2, tone: 'warn', icon: <CircleSlash />, to: `${to}?view=board`, action: 'See them on the board', title: `${plural(p.blocked, 'task is', 'tasks are')} blocked in ${p.name}`, detail: 'Someone is waiting on something. A quick word can unblock it.' });
    }
    if (manager && p.overdue) {
      items.push({ key: `${p.id}-overdue`, rank: 3, tone: 'warn', icon: <CalendarClock />, to: `${to}?view=list`, action: 'Open the list', title: `${plural(p.overdue, 'task')} past ${p.overdue === 1 ? 'its' : 'their'} date in ${p.name}`, detail: 'Move the dates, or check in with whoever has them.' });
    }
    if (manager && p.unassigned) {
      items.push({ key: `${p.id}-unassigned`, rank: 3, tone: 'info', icon: <UserX />, to, action: 'Rebalance to hand them out', title: `${plural(p.unassigned, 'task has', 'tasks have')} nobody in ${p.name}`, detail: 'A rebalance gives each one to whoever can finish it soonest.' });
    }
  }
  return items.sort((a, b) => a.rank - b.rank);
}

function Attention({ health, overdue }: { health: ProjectHealth[]; overdue: MyTask[] }) {
  const prefetch = usePrefetch();
  const items = needs(health, overdue);
  const shown = items.slice(0, ATTENTION_MAX);
  return (
    <section className="clv-card gap-3" aria-labelledby="home-attention">
      <div className="flex items-center justify-between gap-3">
        <h2 id="home-attention" className="clv-card-title">Needs attention</h2>
        {items.length > 0 && <span className="clv-chip">{items.length}</span>}
      </div>
      {shown.length === 0 ? (
        <p className="flex items-center gap-2 py-2 text-[14px] text-ink-muted">
          <CheckCircle2 aria-hidden="true" className="h-5 w-5 flex-none text-secondary-text" /> Nothing needs you right now. Every project is on track.
        </p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {shown.map((item) => (
            <li key={item.key}>
              <Link to={item.to} className="clv-attention" data-tone={item.tone} {...prefetch(item.to)}>
                <span className="clv-attention-icon" aria-hidden="true">{item.icon}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-[14px] font-semibold text-ink">{item.title}</span>
                  <span className="text-[12px] text-ink-muted">{item.detail}</span>
                  <span className="text-[12px] font-semibold text-primary">{item.action}</span>
                </span>
                <ChevronRight aria-hidden="true" className="mt-1 h-4 w-4 flex-none text-ink-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items.length > shown.length && <p className="text-[12px] text-ink-muted">And {plural(items.length - shown.length, 'more thing')} in your projects.</p>}
    </section>
  );
}

// ── Your week and meetings ──────────────────────────────────────────────────

function dueWords(iso: string) {
  const days = daysUntil(iso);
  if (days < 0) return { text: `${plural(-days, 'day')} overdue`, tone: 'bad' as const };
  if (days === 0) return { text: 'Today', tone: 'warn' as const };
  if (days === 1) return { text: 'Tomorrow', tone: undefined };
  return { text: fmtDate(iso), tone: undefined };
}

function YourWeek({ tasks, loading }: { tasks: MyTask[]; loading: boolean }) {
  const prefetch = usePrefetch();
  return (
    <section className="clv-card gap-3" aria-labelledby="home-week">
      <div className="flex items-center justify-between gap-3">
        <h2 id="home-week" className="clv-card-title">Your week</h2>
        <Link to="/my" className="text-[13px] font-semibold text-primary" {...prefetch('/my')}>All your tasks</Link>
      </div>
      {loading ? (
        <div className="flex flex-col gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
      ) : tasks.length === 0 ? (
        <p className="py-1 text-[13px] text-ink-muted">Nothing of yours is due in the next 7 days.</p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {tasks.slice(0, 6).map((t) => {
            const due = dueWords(t.due!);
            const to = `/projects/${t.project_id}?task=${t.id}`;
            return (
              <li key={t.id}>
                <Link to={to} className="clv-week-row" {...prefetch(to)}>
                  <span className="clv-status-dot" data-status={t.status} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px] font-medium text-ink">{t.title}</span>
                    <span className="truncate text-[12px] text-ink-muted">{t.project_name} · {STATUS_LABEL[t.status]}</span>
                  </span>
                  <span className={`flex-none text-[12px] font-semibold ${due.tone === 'bad' ? 'text-danger-text' : due.tone === 'warn' ? 'text-warning-text' : 'text-ink-muted'}`}>{due.text}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {tasks.length > 6 && <p className="text-[12px] text-ink-muted">And {plural(tasks.length - 6, 'more task')} this week.</p>}
    </section>
  );
}

function ComingUp({ meetings }: { meetings: UpcomingMeeting[] }) {
  const prefetch = usePrefetch();
  return (
    <section className="clv-card gap-3" aria-labelledby="home-meetings">
      <h2 id="home-meetings" className="clv-card-title">Coming up</h2>
      {meetings.length === 0 ? (
        <p className="py-1 text-[13px] text-ink-muted">No meetings for you in the next 7 days.</p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {meetings.slice(0, 4).map((m) => {
            const day = new Date(m.starts_at).toLocaleDateString('en-CA');
            const days = daysUntil(day);
            const to = `/projects/${m.project_id}?view=meetings`;
            return (
              <li key={m.id}>
                <Link to={to} className="clv-week-row" {...prefetch(to)}>
                  <span className="clv-date-tile" aria-hidden="true">
                    <span>{new Date(m.starts_at).toLocaleDateString('en-GB', { weekday: 'short' })}</span>
                    <strong>{new Date(m.starts_at).getDate()}</strong>
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px] font-medium text-ink">{m.title}</span>
                    <span className="truncate text-[12px] text-ink-muted">
                      {days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : fmtDate(day)}, {fmtTime(m.starts_at)}–{fmtTime(m.ends_at)} · {m.project_name}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ── Projects ─────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const isoToday = () => new Date().toLocaleDateString('en-CA');

/**
 * The runway: from today to the deadline, with the predicted finish as a dot. Work running over shows as a red
 * stretch past the deadline, time to spare as a green one before it, so "will we make it?" reads at a glance.
 */
function Runway({ p }: { p: ProjectHealth }) {
  const today = isoToday();
  const marks = [today, p.deadline, p.predicted_finish].filter((d): d is string => Boolean(d));
  const t = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00`);
  const lo = Math.min(...marks.map(t));
  const span = Math.max(Math.max(...marks.map(t)) - lo, DAY);
  const x = (iso: string) => `${((t(iso) - lo) / span) * 100}%`;
  const over = daysLate(p);
  const finish = p.predicted_finish;
  return (
    <div className="clv-runway" aria-hidden="true">
      <span className="clv-runway-track" />
      {p.deadline && finish && over !== 0 && (
        <span className="clv-runway-gap" data-tone={over > 0 ? 'bad' : 'good'}
          style={{ left: x(over > 0 ? p.deadline : finish), width: `${(Math.abs(t(finish) - t(p.deadline)) / span) * 100}%` }} />
      )}
      <span className="clv-runway-today" style={{ left: x(today) }} />
      {p.deadline && <span className="clv-runway-deadline" style={{ left: x(p.deadline) }} />}
      {finish && <span className="clv-runway-finish" data-tone={p.deadline ? (over > 0 ? 'bad' : 'good') : undefined} style={{ left: x(finish) }} />}
    </div>
  );
}

/** One plain sentence for the runway, which is also what a screen reader hears. */
function runwayWords(p: ProjectHealth) {
  if (!p.predicted_finish) return p.tasks_total ? 'All the work is done' : 'No tasks yet';
  const finish = fmtDate(p.predicted_finish);
  if (!p.deadline) return `Finishes ${finish}, no deadline set`;
  const over = daysLate(p);
  if (over > 0) return `Finishes ${finish}, ${plural(over, 'day')} after the ${fmtDate(p.deadline)} deadline`;
  if (over === 0) return `Finishes on the day, ${finish}`;
  return `Finishes ${finish}, ${plural(-over, 'day')} before ${fmtDate(p.deadline)}`;
}

function Status({ p }: { p: ProjectHealth }) {
  if (p.status === 'planning') return <span className="clv-chip clv-chip-warn">Draft plan</span>;
  const over = daysLate(p);
  if (over > 0) return <span className="clv-chip clv-chip-bad">{plural(over, 'day')} late</span>;
  if (!p.deadline) return <span className="clv-chip">No deadline</span>;
  return <span className="clv-chip clv-chip-good">On track</span>;
}

function ProjectRow({ project: p }: { project: ProjectHealth }) {
  const prefetch = usePrefetch();
  const percent = Math.round(p.progress * 100);
  const left = p.deadline ? daysUntil(p.deadline) : null;
  const issues = [p.at_risk && `${p.at_risk} at risk`, p.overdue && `${p.overdue} overdue`, p.blocked && `${p.blocked} blocked`].filter(Boolean).join(' · ');
  return (
    <Link to={`/projects/${p.id}`} className="clv-proj-row" {...prefetch(`/projects/${p.id}`)}>
      <div className="clv-proj-row-name min-w-0">
        <h3 className="text-[15px] font-semibold leading-snug text-ink">{p.name || 'Untitled project'}</h3>
        <p className="mt-0.5 text-[12px] text-ink-muted">
          {p.tasks_total ? `${percent}% done, ${p.tasks_done} of ${p.tasks_total} tasks` : 'No tasks yet'}
          {left !== null && ` · ${left < 0 ? `${plural(-left, 'day')} past the deadline` : left === 0 ? 'due today' : `${plural(left, 'day')} left`}`}
        </p>
        {issues && <p className="mt-0.5 text-[12px] font-medium text-warning-text">{issues}</p>}
      </div>
      <div className="clv-proj-row-runway min-w-0">
        <Runway p={p} />
        <p className="mt-2 text-[12px] text-ink-muted">{runwayWords(p)}</p>
      </div>
      <div className="clv-proj-row-status">
        <Status p={p} />
      </div>
    </Link>
  );
}

function Closed({ projects }: { projects: ProjectSummary[] }) {
  const prefetch = usePrefetch();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="home-closed">
      <h2 id="home-closed" className="clv-section-title">Finished and archived</h2>
      <div className="clv-card gap-0 p-2">
        {projects.map((p) => (
          <Link key={p.id} to={`/projects/${p.id}`} className="clv-week-row" {...prefetch(`/projects/${p.id}`)}>
            <CalendarDays aria-hidden="true" className="h-4 w-4 flex-none text-ink-subtle" />
            <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{p.name}</span>
            <span className="hidden text-[12px] text-ink-muted sm:inline">{p.tasks_done} of {p.tasks_total} tasks{p.deadline ? ` · ${fmtDate(p.deadline)}` : ''}</span>
            <span className={`clv-chip ${p.status === 'done' ? 'clv-chip-good' : ''}`}>{p.status === 'done' ? 'Done' : 'Archived'}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-5" role="status" aria-label="Loading your projects">
      <div className="clv-stat-grid">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="clv-stat">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Skeleton className="h-64 w-full rounded-[var(--radius-xl)]" />
        <Skeleton className="h-64 w-full rounded-[var(--radius-xl)]" />
      </div>
      <Skeleton className="h-44 w-full rounded-[var(--radius-xl)]" />
    </div>
  );
}
