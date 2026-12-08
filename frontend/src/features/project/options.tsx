/* eslint-disable react-refresh/only-export-components -- no components here, only the menus' choices */
import { UserRound } from 'lucide-react';
import type { Member, TaskStatus } from '../../api/types';
import { STATUS_LABEL, STATUSES } from '../../lib/format';
import Avatar from '../../ui/Avatar';

// The choices in the status and assignee menus, shared by the rows, the board, the drawer and the bulk bar.
export const dot = (s: TaskStatus) => <span aria-hidden="true" className="clv-status-dot" data-status={s} />;
export const STATUS_OPTIONS = STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s], icon: dot(s) }));

export const nobody = <span aria-hidden="true" className="clv-avatar clv-avatar-sm clv-avatar-empty"><UserRound /></span>;

export const memberOptions = (members: Member[]) => [
  { value: null as string | null, label: 'Unassigned', icon: nobody },
  ...members.map((m) => ({ value: m.user_id as string | null, label: m.name, icon: <Avatar name={m.name} size="sm" /> })),
];
