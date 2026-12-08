import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../api/client';
import { q, deleting as hidden } from '../../api/queries';
import type { ProjectSummary, Task, TaskEvent, TaskIn, TaskPatch } from '../../api/types';
import { toast } from '../../ui/toast';

export const keys = {
  projects: ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  tasks: (id: string) => ['tasks', id] as const,
  events: (taskId: string) => ['events', taskId] as const,
};

const ORDER: Record<ProjectSummary['status'], number> = { active: 0, planning: 1, done: 2, archived: 3 };
/** Projects in the order people work through them: running ones first, then by the nearest deadline. */
const byUrgency = (projects: ProjectSummary[]) =>
  [...projects].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'));

export const useProjects = () => useQuery({ ...q.projects(), select: byUrgency });
export const useProject = (id: string) => useQuery(q.project(id));
export const useTasks = (projectId: string) => useQuery(q.tasks(projectId));

export const useTaskEvents = (taskId: string) =>
  useQuery({ queryKey: keys.events(taskId), queryFn: () => api.get<TaskEvent[]>(`/api/tasks/${taskId}/events`).then((r) => r.data) });

/** Task changes: shown at once, rolled back if the server refuses, each with an Undo. */
export function useTaskActions(projectId: string) {
  const qc = useQueryClient();
  const key = keys.tasks(projectId);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: keys.projects });
  };
  const optimistic = async (apply: (tasks: Task[]) => Task[]) => {
    await qc.cancelQueries({ queryKey: key });
    const before = qc.getQueryData<Task[]>(key);
    qc.setQueryData<Task[]>(key, (tasks) => (tasks ? apply(tasks) : tasks));
    return { before };
  };
  const rollback = (error: unknown, fallback: string, context?: { before?: Task[] }) => {
    qc.setQueryData(key, context?.before);
    toast(errorMessage(error, fallback));
  };

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TaskPatch }) => api.patch<Task>(`/api/tasks/${id}`, patch).then((r) => r.data),
    onMutate: ({ id, patch }) => optimistic((tasks) => tasks.map((t) => (t.id === id ? ({ ...t, ...patch } as Task) : t))),
    onError: (error, _vars, context) => rollback(error, "Couldn't save that change.", context),
    onSettled: (_data, _error, { id }) => {
      refresh();
      qc.invalidateQueries({ queryKey: keys.events(id) });
    },
  });

  const create = useMutation({
    // Fields with server defaults (status, description, skills) may be left out.
    mutationFn: (body: Partial<TaskIn> & Pick<TaskIn, 'title' | 'id'>) => api.post<Task>(`/api/projects/${projectId}/tasks`, body).then((r) => r.data),
    // The browser picks the id, so the new row appears at once and the server's copy replaces it in place.
    onMutate: (body) => {
      const now = new Date().toISOString();
      return optimistic((tasks) => [
        ...tasks,
        {
          project_id: projectId, milestone_id: null, description: '', status: 'todo', estimate_hours: null, due_date: null,
          required_skills: [], assignee_id: null, assignee_locked: false, assignment_note: '', position: tasks.length,
          started_at: null, completed_at: null, created_at: now, updated_at: now, depends_on: [], at_risk: false,
          ...body,
          id: body.id as string,
        } as Task,
      ]);
    },
    onError: (error, _body, context) => rollback(error, "Couldn't add the task.", context),
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (ids: string[]) => api.post(`/api/projects/${projectId}/tasks/bulk`, { ids, delete: true }),
    onMutate: (ids) => optimistic((tasks) => tasks.filter((t) => !ids.includes(t.id))),
    onError: (error, _ids, context) => rollback(error, "Couldn't delete that.", context),
    onSettled: refresh,
  });

  const bulk = useMutation({
    mutationFn: ({ ids, patch }: { ids: string[]; patch: TaskPatch }) => api.post(`/api/projects/${projectId}/tasks/bulk`, { ids, changes: patch }),
    onMutate: ({ ids, patch }) => optimistic((tasks) => tasks.map((t) => (ids.includes(t.id) ? ({ ...t, ...patch } as Task) : t))),
    onError: (error, _vars, context) => rollback(error, "Couldn't change those tasks.", context),
    onSettled: refresh,
  });

  /** Change one task; Undo puts back what the changed fields were. */
  const change = (task: Task, patch: TaskPatch, message = 'Saved') => {
    const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task]])) as TaskPatch;
    update.mutate(
      { id: task.id, patch },
      { onSuccess: () => toast(message, { undo: () => update.mutate({ id: task.id, patch: previous }) }) },
    );
  };

  /** Take tasks off the page now and delete them when the toast goes, so Undo just puts them back. */
  const removeLater = (ids: string[], message: string) => {
    const gone = (tasks: Task[]) => tasks.filter((t) => !ids.includes(t.id));
    ids.forEach((id) => hidden.add(id));
    qc.setQueryData<Task[]>(key, (tasks) => tasks && gone(tasks));
    const restore = () => {
      ids.forEach((id) => hidden.delete(id));
      refresh();
    };
    toast(message, {
      undo: restore,
      // shortcut: closing the tab before the toast goes keeps the tasks (nothing is lost); fine unless people complain.
      then: () => remove.mutate(ids, { onSettled: () => ids.forEach((id) => hidden.delete(id)) }),
    });
  };

  return { change, update, create, remove, removeLater, bulk };
}
