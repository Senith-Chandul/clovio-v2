import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clock, Tags, UserMinus } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { Member, MemberIn, MemberPatch, Project, Role } from '../../api/types';
import { ROLE_LABEL, splitSkills } from '../../lib/format';
import Avatar from '../../ui/Avatar';
import { EditableText } from '../../ui/Editable';
import Menu from '../../ui/Menu';
import { toast } from '../../ui/toast';
import { useMe } from '../auth/useMe';
import { keys } from '../projects/queries';

const ROLE_OPTIONS = (['member', 'manager', 'owner'] as Role[]).map((r) => ({ value: r, label: ROLE_LABEL[r] }));

/** Who's in the project, their skills and hours (what the scheduler works from), and invites. */
export default function PeoplePanel({ project, canManage }: { project: Project; canManage: boolean }) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.project(project.id) });
    qc.invalidateQueries({ queryKey: ['me'] });
    qc.invalidateQueries({ queryKey: keys.tasks(project.id) });
  };
  const fail = (fallback: string) => (error: unknown) => toast(errorMessage(error, fallback));

  const edit = useMutation({
    // Your own profile goes through /me; an invitee's (until they sign in) through the project.
    mutationFn: ({ member, patch }: { member: Member; patch: MemberPatch }) =>
      member.user_id === me?.id && !patch.role
        ? api.patch('/api/me', patch)
        : api.patch(`/api/projects/${project.id}/members/${member.user_id}`, patch),
    onSuccess: () => toast('Saved'),
    onError: fail("Couldn't save that."),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (member: Member) => api.delete(`/api/projects/${project.id}/members/${member.user_id}`),
    onSuccess: () => toast('Removed. Their open tasks are unassigned.'),
    onError: fail("Couldn't remove them."),
    onSettled: refresh,
  });

  const [confirming, setConfirming] = useState<string | null>(null);
  const [invite, setInvite] = useState({ email: '', name: '', skills: '', hours: '', role: 'member' as Role });
  const add = useMutation({
    mutationFn: (body: MemberIn) => api.post(`/api/projects/${project.id}/members`, body),
    onSuccess: () => {
      setInvite({ email: '', name: '', skills: '', hours: '', role: 'member' });
      toast('Added');
    },
    onError: fail("Couldn't add them."),
    onSettled: refresh,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate({
      email: invite.email.trim(),
      name: invite.name.trim() || null,
      role: invite.role,
      skills: splitSkills(invite.skills),
      weekly_hours: invite.hours ? Number(invite.hours) : null,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="clv-card gap-0">
        <div className="pb-2">
          <h2 className="clv-card-title">People</h2>
          <p className="clv-card-sub">Skills and weekly hours decide who gets which task. People keep their own once they sign in.</p>
        </div>
        {project.members.map((m) => {
          const editable = m.user_id === me?.id || (canManage && m.invited);
          return (
            <div key={m.user_id} className="clv-row flex-wrap">
              <Avatar name={m.name} />
              <div className="min-w-40 flex-1">
                <div className="flex items-center gap-2 text-[14px] font-semibold">
                  {m.name}
                  {m.invited && <span className="clv-chip clv-chip-warn">Not signed in yet</span>}
                </div>
                <div className="text-[12px] text-ink-muted">{m.email}</div>
              </div>
              {editable ? (
                <>
                  <label className="clv-field w-full cursor-text sm:w-56">
                    <Tags aria-hidden="true" className="clv-field-icon" />
                    <EditableText ariaLabel={`Skills for ${m.name}`} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-subtle" placeholder="Add skills, comma-separated" allowEmpty value={m.skills.join(', ')} onSave={(v) => edit.mutate({ member: m, patch: { skills: splitSkills(v) } })} />
                  </label>
                  <label className="clv-field cursor-text">
                    <Clock aria-hidden="true" className="clv-field-icon" />
                    <EditableText ariaLabel={`Hours a week for ${m.name}`} inputMode="decimal" className="w-[3ch] min-w-[1ch] bg-transparent outline-none [field-sizing:content] supports-[field-sizing:content]:w-auto" value={String(m.weekly_hours)} onSave={(v) => Number.isFinite(Number(v)) && edit.mutate({ member: m, patch: { weekly_hours: Number(v) } })} />
                    <span className="text-ink-subtle">h a week</span>
                  </label>
                </>
              ) : (
                <span className="text-[12px] text-ink-muted">{m.skills.join(', ') || 'No skills listed'} · {m.weekly_hours} h a week</span>
              )}
              {canManage && m.user_id !== me?.id ? (
                <>
                  <Menu label={`Role for ${m.name}: ${ROLE_LABEL[m.role]}`} value={m.role} options={ROLE_OPTIONS} onChange={(role) => edit.mutate({ member: m, patch: { role } })} className="clv-field pl-3">
                    {ROLE_LABEL[m.role]}
                    <ChevronDown aria-hidden="true" className="clv-caret" />
                  </Menu>
                  {/* Removing can't be undone (their tasks lose their assignee), so it asks once, in place. */}
                  {confirming === m.user_id ? (
                    <button type="button" autoFocus className="clv-btn clv-btn-sm bg-danger text-on-primary" onBlur={() => setConfirming(null)} onClick={() => { setConfirming(null); remove.mutate(m); }}>
                      Remove {m.name.split(' ')[0]}?
                    </button>
                  ) : (
                    <button type="button" className="clv-icon-btn h-9 w-9 bg-ground" aria-label={`Remove ${m.name}`} title="Remove from the project" onClick={() => setConfirming(m.user_id)}>
                      <UserMinus aria-hidden="true" />
                    </button>
                  )}
                </>
              ) : (
                <span className="clv-chip">{ROLE_LABEL[m.role]}</span>
              )}
            </div>
          );
        })}
      </section>

      {canManage && (
        <form onSubmit={submit} className="clv-card gap-3">
          <h2 className="clv-card-title">Add someone</h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1.4fr_8rem_8rem]">
            <input aria-label="Email" type="email" required className="clv-input" placeholder="Email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} />
            <input aria-label="Name" className="clv-input" placeholder="Name" value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} />
            <input aria-label="Skills" className="clv-input" placeholder="Skills, comma-separated" value={invite.skills} onChange={(e) => setInvite({ ...invite, skills: e.target.value })} />
            <input aria-label="Hours a week" type="number" min={0} max={100} className="clv-input" placeholder="Hours" value={invite.hours} onChange={(e) => setInvite({ ...invite, hours: e.target.value })} />
            <Menu label={`Role: ${ROLE_LABEL[invite.role]}`} value={invite.role} options={ROLE_OPTIONS} onChange={(role) => setInvite({ ...invite, role })} className="clv-input flex cursor-pointer items-center justify-between text-left">
              {ROLE_LABEL[invite.role]}
              <ChevronDown aria-hidden="true" className="clv-caret" />
            </Menu>
          </div>
          <p className="text-caption text-ink-muted">They sign in with this email to join. You can give them work before they do.</p>
          <button type="submit" className="clv-btn clv-btn-primary self-start" disabled={add.isPending}>Add to the project</button>
        </form>
      )}
    </div>
  );
}
