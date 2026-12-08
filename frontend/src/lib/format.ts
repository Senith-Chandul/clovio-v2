import type { Role, TaskStatus } from '../api/types';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  blocked: 'Blocked',
  done: 'Done',
};
export const STATUSES = Object.keys(STATUS_LABEL) as TaskStatus[];

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Manager', member: 'Member' };

// One date style everywhere, the same as the server's notes ("finishes Wed 2 Dec"): weekday, day, month, and a
// 24-hour clock. The year shows only when it isn't this year.
// Fixed names rather than the browser's locale, which writes "Sept" or "Fri, 8 Jan" depending on the year.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Thu 3 Dec" from an ISO date. Read as local midnight, so it never shows the day before. */
export const fmtDate = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${year}`;
};

/** "14:30" from a timestamp, in the viewer's time zone. */
export const fmtTime = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** "Thu 3 Dec, 14:30" from a timestamp. */
export const fmtWhen = (iso: string): string => `${fmtDate(new Date(iso).toLocaleDateString('en-CA'))}, ${fmtTime(iso)}`;

/** "Just now", "5 min ago", "3 h ago", "Yesterday, 14:30", else fmtWhen: for history and messages. */
export const fmtAgo = (iso: string): string => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 6 * 60) return `${Math.round(minutes / 60)} h ago`;
  const day = (d: Date) => d.toLocaleDateString('en-CA');
  const yesterday = new Date(Date.now() - 86_400_000);
  if (day(new Date(iso)) === day(new Date())) return `Today, ${fmtTime(iso)}`;
  if (day(new Date(iso)) === day(yesterday)) return `Yesterday, ${fmtTime(iso)}`;
  return fmtWhen(iso);
};

export const splitSkills = (text: string): string[] =>
  text.split(',').map((s) => s.trim()).filter(Boolean);

export const isManager = (role?: Role) => role === 'owner' || role === 'manager';
