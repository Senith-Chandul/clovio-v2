import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Play, Settings2, Shuffle, Sparkles, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import { prefetchProjectViews } from '../../api/queries';
import AppShell from '../../layout/AppShell';
import AssistBar from '../assist/AssistBar';
import { ProjectChat } from '../chat/ChatThread';
import { fmtDate, isManager } from '../../lib/format';
import { viewTransition } from '../../lib/motion';
import { EditableText } from '../../ui/Editable';
import { Skeleton, SkeletonCards } from '../../ui/Skeleton';
import Menu from '../../ui/Menu';
import Modal from '../../ui/Modal';
import Tabs from '../../ui/Tabs';
import { toast } from '../../ui/toast';
import { keys, useProject, useTasks } from '../projects/queries';
import MeetingsPanel from './MeetingsPanel';
import OverviewPanel, { OverviewSkeleton } from './OverviewPanel';
import PeoplePanel from './PeoplePanel';
import ProjectSettingsPanel from './ProjectSettingsPanel';
import RebalanceModal from './RebalanceModal';
import TaskBoard from './TaskBoard';
import TaskDrawer from './TaskDrawer';
import TaskList from './TaskList';
import TaskTimeline from './TaskTimeline';

// Overview first: it's where a project opens.
const VIEWS = [
  { id: 'overview', label: 'Overview' },
  { id: 'list', label: 'List' },
  { id: 'board', label: 'Board' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'meetings', label: 'Meetings' },
  { id: 'chat', label: 'Chat' },
  { id: 'people', label: 'People' },
  { id: 'settings', label: 'Settings' },
] as const;
type View = (typeof VIEWS)[number]['id'];

export default function ProjectPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const urlView: View = VIEWS.find((v) => v.id === params.get('view'))?.id ?? 'overview';
  // The view lives here as well as in the URL: the router updates the URL in a React transition, which a view
  // transition can't wait for, so the switch itself is a plain state change (and Back/links still set it).
  const [view, setView] = useState<View>(urlView);
  const [shown, setShown] = useState<View>(urlView);
  if (shown !== urlView) {
    setShown(urlView);
    setView(urlView);
  }
  const taskId = params.get('task');
  const project = useProject(id);
  const tasks = useTasks(id);
  const qc = useQueryClient();
  const [rebalancing, setRebalancing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Opening a task is a step Back undoes; switching views replaces the entry, so Back leaves the project.
  const setParam = (key: string, value: string | null) =>
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: key === 'view' },
    );

  const switchTo = (next: View) => {
    if (next === view) return;
    const order = (v: View) => VIEWS.findIndex((x) => x.id === v);
    viewTransition(() => flushSync(() => setView(next)), order(next) > order(view) ? 'forward' : 'back');
    setParam('view', next === 'overview' ? null : next);
  };

  // Once the project is in, load its other views in the background so switching between them never waits.
  const ready = Boolean(project.data && tasks.data);
  useEffect(() => {
    if (ready) prefetchProjectViews(qc, id);
  }, [ready, id, qc]);

  const rename = useMutation({
    mutationFn: (name: string) => api.patch(`/api/projects/${id}`, { name }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.project(id) });
      qc.invalidateQueries({ queryKey: keys.projects });
    },
    onError: (error) => toast(errorMessage(error, "Couldn't rename the project.")),
  });

  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/projects/${id}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: keys.project(id) });
      qc.invalidateQueries({ queryKey: keys.projects });
      toast(`Deleted ${project.data?.name || 'the project'}`);
      navigate('/', { replace: true });
    },
    onError: (error) => toast(errorMessage(error, "Couldn't delete the project.")),
  });

  const start = useMutation({
    mutationFn: () => api.patch(`/api/projects/${id}`, { status: 'active' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.project(id) });
      qc.invalidateQueries({ queryKey: keys.projects });
      toast('Project started');
    },
    onError: (error) => toast(errorMessage(error, "Couldn't start the project.")),
  });

  if (project.isError) {
    return (
      <AppShell title="Project not found">
        <section className="clv-card">
          <p className="text-[13px] text-ink-muted">{errorMessage(project.error, "This project doesn't exist, or you're not in it.")}</p>
          <Link to="/" className="clv-btn clv-btn-secondary self-start bg-ground">Back to projects</Link>
        </section>
      </AppShell>
    );
  }
  if (tasks.isError) {
    return (
      <AppShell title={project.data?.name || 'Project'}>
        <section className="clv-card">
          <p className="text-[13px] text-danger-text">{errorMessage(tasks.error, "Couldn't load the project tasks.")}</p>
          <button type="button" className="clv-btn clv-btn-secondary self-start bg-ground" onClick={() => tasks.refetch()}>
            Try again
          </button>
        </section>
      </AppShell>
    );
  }
  if (!project.data || !tasks.data) {
    return (
      <AppShell title={project.data?.name || <Skeleton className="h-7 w-56 max-w-full align-middle" />}>
        <Skeleton className="h-11 w-full max-w-xl rounded-full" />
        {view === 'overview' ? <OverviewSkeleton /> : <SkeletonCards rows={6} label="Loading the project" />}
      </AppShell>
    );
  }

  const p = project.data;
  const all = tasks.data;
  const canManage = isManager(p.role);
  const open = all.filter((t) => t.status !== 'done');
  const atRisk = open.filter((t) => t.at_risk).length;
  const finishes = open.map((t) => t.forecast_finish).filter((d): d is string => Boolean(d)).sort();
  const predicted = finishes.at(-1);
  const late = Boolean(predicted && p.deadline && predicted > p.deadline);
  const openTask = all.find((t) => t.id === taskId);
  const empty = all.length === 0 && p.milestones.length === 0;

  const subtitle = [
    p.status === 'planning' ? 'Draft plan' : p.status === 'active' ? 'Active' : p.status === 'done' ? 'Done' : 'Archived',
    p.deadline && `due ${fmtDate(p.deadline)}`,
    predicted && `predicted finish ${fmtDate(predicted)}${late ? ', after the deadline' : ''}`,
    atRisk > 0 && `${atRisk} at risk`,
  ].filter(Boolean).join(' · ');

  return (
    <AppShell
      pageTitle={p.name || 'Untitled project'}
      title={
        canManage ? (
          <EditableText grow ariaLabel="Project name" className="block w-full min-w-0 resize-none rounded-md bg-transparent focus:bg-surface" placeholder="Untitled project" value={p.name} onSave={(name) => rename.mutate(name)} />
        ) : (
          p.name || 'Untitled project'
        )
      }
      subtitle={subtitle}
      actions={
        canManage ? (
          <>
            <Menu
              label="More for this project"
              options={[
                { value: 'settings', label: 'Project settings', icon: <Settings2 aria-hidden="true" className="h-4 w-4" /> },
                ...(p.role === 'owner' ? [{ value: 'delete', label: 'Delete project', icon: <Trash2 aria-hidden="true" className="h-4 w-4 text-danger-text" /> }] : []),
              ]}
              onChange={(choice) => (choice === 'delete' ? setDeleting(true) : switchTo('settings'))}
              className="clv-icon-btn"
            >
              <MoreHorizontal aria-hidden="true" />
            </Menu>
            {all.length > 0 && (
              <button type="button" className="clv-btn clv-btn-secondary" onClick={() => setRebalancing(true)}>
                <Shuffle aria-hidden="true" /> Rebalance
              </button>
            )}
            {p.status === 'planning' && all.length > 0 && (
              <button type="button" className="clv-btn clv-btn-primary" disabled={start.isPending} onClick={() => start.mutate()}>
                <Play aria-hidden="true" /> {start.isPending ? 'Starting…' : 'Start the project'}
              </button>
            )}
          </>
        ) : undefined
      }
    >
      <div className="clv-view-tabs">
        <Tabs items={VIEWS} value={view} label="Views" onChange={switchTo} />
      </div>

      {/* A new project with nothing in it: the next step is the whole page, not a dashboard of zeros. */}
      {empty ? view === 'overview' && (
        <section className="clv-card items-center gap-3 py-14 text-center">
          <span className="clv-stat-icon h-12 w-12"><Sparkles aria-hidden="true" className="!h-5 !w-5" /></span>
          <h2 className="clv-card-title text-[20px]">{p.name || 'This project'} has no plan yet</h2>
          <p className="max-w-md text-[13px] text-ink-muted">
            {canManage
              ? 'Clovio can turn the brief into milestones and tasks and give each one to whoever finishes it soonest. Or add the tasks yourself.'
              : 'A manager makes the plan. It shows here once they do.'}
          </p>
          {canManage && (
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <Link to={`/projects/${id}/plan`} className="clv-btn clv-btn-primary">
                <Sparkles aria-hidden="true" /> Make the plan with Clovio
              </Link>
              <button type="button" className="clv-btn clv-btn-secondary bg-ground" onClick={() => switchTo('list')}>Add tasks myself</button>
            </div>
          )}
        </section>
      ) : p.status === 'planning' && (
        <section className="clv-card gap-2">
          <p className="text-[13px] text-ink-muted">
            This plan is a draft. Change anything you like: rename, re-date, reassign, add or delete tasks.
            {canManage ? ' When it looks right, start the project.' : ' A manager starts the project when it looks right.'}
          </p>
        </section>
      )}

      <div className="clv-view">
      {(view === 'list' || view === 'board' || view === 'timeline') && (
        <AssistBar
          projectId={id}
          placeholder={p.status === 'planning' ? 'Ask Clovio to change the plan, e.g. add a task to book a photographer' : 'Tell Clovio what changed, e.g. supplies are delivered'}
          short={p.status === 'planning' ? 'Ask Clovio…' : 'What changed?'}
        />
      )}

      {view === 'board' ? (
        <TaskBoard project={p} tasks={all} onOpen={(t) => setParam('task', t)} />
      ) : view === 'timeline' ? (
        <TaskTimeline project={p} tasks={all} onOpen={(t) => setParam('task', t)} />
      ) : view === 'people' ? (
        <PeoplePanel project={p} canManage={canManage} />
      ) : view === 'overview' ? (
        empty ? null : <OverviewPanel projectId={id} onRebalance={canManage && all.length > 0 ? () => setRebalancing(true) : undefined} />
      ) : view === 'meetings' ? (
        <MeetingsPanel project={p} />
      ) : view === 'chat' ? (
        <ProjectChat projectId={id} />
      ) : view === 'settings' ? (
        <ProjectSettingsPanel project={p} tasks={all} canManage={canManage} onPeople={() => switchTo('people')} onDelete={() => setDeleting(true)} />
      ) : (
        <TaskList project={p} tasks={all} canManage={canManage} onOpen={(t) => setParam('task', t)} />
      )}
      </div>

      {openTask && <TaskDrawer task={openTask} project={p} tasks={all} canManage={canManage} onClose={() => setParam('task', null)} />}
      <Modal isOpen={deleting} onClose={() => setDeleting(false)} title="Delete this project?" size="sm">
        {(close) => (
          <div className="flex flex-col gap-4">
            <p className="text-[14px] text-ink">
              <strong>{p.name || 'This project'}</strong> goes for everyone in it,{' '}
              {all.length ? `with its ${all.length} ${all.length === 1 ? 'task' : 'tasks'}, its team chat and its meetings` : 'with its team chat and meetings'}. This
              can't be undone.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="clv-btn bg-danger text-on-primary" disabled={remove.isPending} onClick={() => remove.mutate()}>
                {remove.isPending ? 'Deleting…' : 'Delete project'}
              </button>
              <button type="button" className="clv-btn clv-btn-secondary bg-ground" onClick={close}>Keep it</button>
            </div>
          </div>
        )}
      </Modal>
      {rebalancing && <RebalanceModal project={p} before={{ finish: predicted, atRisk }} onClose={() => setRebalancing(false)} />}
    </AppShell>
  );
}
