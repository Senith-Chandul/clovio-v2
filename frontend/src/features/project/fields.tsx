import { ChevronDown } from 'lucide-react';
import type { Member, TaskStatus } from '../../api/types';
import { STATUS_LABEL } from '../../lib/format';
import Avatar from '../../ui/Avatar';
import Menu from '../../ui/Menu';
import { STATUS_OPTIONS, dot, memberOptions, nobody } from './options';

// `label` names the task, so a screen reader hears "Status of Book the venue", not ten identical "Status" menus.
export function StatusSelect({ value, onChange, label = 'Status', className = '' }: { value: TaskStatus; onChange: (s: TaskStatus) => void; label?: string; className?: string }) {
  return (
    <Menu label={`${label}: ${STATUS_LABEL[value]}`} value={value} options={STATUS_OPTIONS} onChange={onChange} className={`clv-status clv-status-${value} ${className}`}>
      {dot(value)}
      {STATUS_LABEL[value]}
      <ChevronDown aria-hidden="true" className="clv-caret" />
    </Menu>
  );
}

/** Who does it: an avatar and first name, or "Assign" when nobody is. */
export function MemberSelect({ value, members, onChange, label = 'Assignee', className = '' }: { value: string | null; members: Member[]; onChange: (id: string | null) => void; label?: string; className?: string }) {
  const who = members.find((m) => m.user_id === value);
  return (
    <Menu label={`${label}: ${who?.name ?? 'unassigned'}`} value={value} options={memberOptions(members)} onChange={onChange} className={`clv-field ${className}`}>
      {who ? <Avatar name={who.name} size="sm" /> : nobody}
      <span className={`min-w-0 truncate ${who ? '' : 'text-ink-subtle'}`}>{who ? who.name.split(' ')[0] : 'Assign'}</span>
    </Menu>
  );
}
