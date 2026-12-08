import { useEffect, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CalendarDays, ChevronDown, Clock, LogOut, Minus, Monitor, Plus, ShieldCheck, SunMoon, UserRound, X } from 'lucide-react';
import { api, errorMessage, signOut } from '../../api/client';
import type { MeIn, Provider, User } from '../../api/types';
import { q } from '../../api/queries';
import ProviderMark from '../../brand/ProviderMark';
import AppShell from '../../layout/AppShell';
import { setAppearance, useAppearance, type Theme } from '../../lib/appearance';
import { viewTransition } from '../../lib/motion';
import Avatar from '../../ui/Avatar';
import Badge from '../../ui/Badge';
import { EditableText } from '../../ui/Editable';
import Menu from '../../ui/Menu';
import { Skeleton } from '../../ui/Skeleton';
import { Row, Section, SwitchRow } from '../../ui/SettingsRows';
import { toast } from '../../ui/toast';
import { useMe } from '../auth/useMe';

const LABEL: Record<Provider, string> = { google: 'Google Calendar', microsoft: 'Outlook calendar' };
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAILY_CAP = 8; // the scheduler's most hours in one day (services/scheduler.py)

const SECTIONS = [
  { id: 'profile', label: 'Profile', icon: UserRound },
  { id: 'work', label: 'Working time', icon: Clock },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'calendars', label: 'Calendars', icon: CalendarDays },
  { id: 'appearance', label: 'Appearance', icon: SunMoon },
  { id: 'account', label: 'Account', icon: ShieldCheck },
] as const;

const NOTIFICATIONS = [
  { kind: 'assigned', title: 'Tasks given to you', sub: 'When someone, or rebalancing, gives you a task.' },
  { kind: 'blocked', title: 'Blocked tasks', sub: 'When a task is marked blocked in a project you manage.' },
  { kind: 'started', title: 'Projects starting', sub: 'One note with your tasks when a project starts.' },
  { kind: 'meeting', title: 'Meeting invites', sub: 'When you’re invited to a meeting. Your calendar still sends its own invite.' },
] as const;

type NotifyKind = NonNullable<MeIn['notify_off']>[number];

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'Automatic' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const HALF_HOURS = Array.from({ length: 49 }, (_, i) => i * 30); // 00:00 to 24:00

/** "Mon to Fri", "Mon, Wed and Fri", "every day". */
function describeDays(days: number[]) {
  if (days.length === 7) return 'every day';
  const runs: number[][] = [];
  for (const d of [...days].sort()) {
    const last = runs.at(-1);
    if (last && d === last.at(-1)! + 1) last.push(d);
    else runs.push([d]);
  }
  const parts = runs.flatMap((r) => (r.length >= 3 ? [`${DAYS[r[0]].slice(0, 3)} to ${DAYS[r.at(-1)!].slice(0, 3)}`] : r.map((d) => DAYS[d].slice(0, 3))));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
}

/** Your profile and working time (what the scheduler plans with), notifications, calendars, and how Clovio looks. */
export default function SettingsPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const cals = useQuery(q.calendars());

  // Every control saves at once, shown straight away; a failure puts the old value back and says so.
  const save = useMutation({
    mutationKey: ['save-me'],
    mutationFn: (patch: MeIn) => api.patch<User>('/api/me', patch).then((r) => r.data),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: ['me'] });
      const before = qc.getQueryData<User>(['me']);
      if (before) qc.setQueryData<User>(['me'], { ...before, ...(patch as Partial<User>) });
      return { before };
    },
    onError: (error, _patch, context) => {
      if (context?.before) qc.setQueryData(['me'], context.before);
      toast(errorMessage(error, "Couldn't save that."));
    },
    // Only the last of several quick changes reloads, so an earlier answer can't undo a later change on screen.
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ['save-me'] }) <= 1) qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const connect = useMutation({
    mutationFn: (provider: Provider) => api.post<{ url: string }>(`/api/calendars/${provider}/connect`).then((r) => r.data.url),
    onSuccess: (url) => window.location.assign(url),
    onError: (error) => toast(errorMessage(error, "Couldn't start connecting.")),
  });
  const disconnect = useMutation({
    mutationFn: (provider: Provider) => api.delete(`/api/calendars/${provider}`),
    onSuccess: () => toast('Disconnected'),
    onError: (error) => toast(errorMessage(error, "Couldn't disconnect it.")),
    onSettled: () => qc.invalidateQueries({ queryKey: ['calendars'] }),
  });

  // Coming back from Google or Microsoft: say how it went, then tidy the URL.
  useEffect(() => {
    const back = new URLSearchParams(window.location.hash.slice(1));
    const connected = back.get('connected') as Provider | null;
    if (connected) toast(`${LABEL[connected] ?? 'Calendar'} connected`);
    if (back.get('error')) toast(back.get('error')!);
    if (connected || back.get('error')) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const active = useActiveSection();

  return (
    <AppShell title="Settings" subtitle="Your profile, working time, notifications and how Clovio looks">
      <div className="lg:grid lg:grid-cols-[11rem_minmax(0,44rem)] lg:items-start lg:gap-10">
        <nav aria-label="Settings sections" className="sticky top-6 hidden flex-col gap-1 lg:flex">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={active === id ? 'true' : undefined}
              onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              className="flex h-10 items-center gap-3 rounded-full px-3.5 text-left text-[14px] font-medium text-ink-muted transition-colors aria-[current=true]:bg-surface aria-[current=true]:font-semibold aria-[current=true]:text-ink [@media(hover:hover)]:hover:text-ink"
            >
              <Icon aria-hidden="true" className="h-4 w-4 flex-none" />
              {label}
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-8">
          <Section id="profile" title="Profile" sub="Your name as your team sees it, and the skills Clovio matches tasks to.">
            {me ? (
              <>
                <div className="flex items-center gap-4 py-4">
                  <Avatar name={me.name} size="lg" className="h-16 w-16 flex-none text-[20px]" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <EditableText
                      ariaLabel="Your name"
                      className="-mx-2 w-full min-w-0 rounded-lg bg-transparent px-2 py-1 text-[20px] font-bold leading-tight focus:bg-surface-sunken [@media(hover:hover)]:hover:bg-surface-sunken"
                      value={me.name}
                      onSave={(name) => save.mutate({ name })}
                    />
                    <span className="truncate text-[13px] text-ink-muted">{me.email}</span>
                  </div>
                </div>
                <Row title="Skills" sub="Tasks that need these come to you first. Use the words your team uses." stack>
                  <SkillsField skills={me.skills} onChange={(skills) => save.mutate({ skills })} />
                </Row>
              </>
            ) : (
              <ProfileSkeleton />
            )}
          </Section>

          <Section id="work" title="Working time" sub="Clovio plans your tasks inside this time, across all your projects.">
            {me ? <WorkTime me={me} onSave={(patch) => save.mutate(patch)} /> : <ProfileSkeleton />}
          </Section>

          <Section id="notifications" title="Notifications" sub="What appears under the bell. Turning one off stops new ones; your calendar’s own emails aren’t affected.">
            {NOTIFICATIONS.map(({ kind, title, sub }) => (
              <SwitchRow
                key={kind}
                title={title}
                sub={sub}
                checked={me ? !me.notify_off.includes(kind) : true}
                onChange={(on) => {
                  if (!me) return;
                  const off = me.notify_off as NotifyKind[];
                  save.mutate({ notify_off: on ? off.filter((k) => k !== kind) : [...off, kind] });
                }}
              />
            ))}
          </Section>

          <Section id="calendars" title="Calendars" sub="Clovio reads only when you’re busy, never what your events are. Meetings you set up in Clovio go into your calendar, which sends the invites.">
            {cals.isPending && (
              <div role="status" aria-label="Loading your calendars">
                {[0, 1].map((i) => (
                  <div key={i} className="flex items-center gap-3 border-t border-line py-4 first:border-t-0">
                    <Skeleton className="h-10 w-10 rounded-full" />
                    <div className="flex flex-1 flex-col gap-1.5"><Skeleton className="h-3.5 w-32" /><Skeleton className="h-3 w-48" /></div>
                  </div>
                ))}
              </div>
            )}
            {cals.isError && <p className="py-4 text-sm text-danger-text">{errorMessage(cals.error, "Couldn't load your calendars.")}</p>}
            {cals.data && cals.data.available.length === 0 && (
              <p className="py-4 text-[13px] text-ink-muted">Calendar connections aren’t set up on this server yet.</p>
            )}
            {cals.data?.available.map((provider) => {
              const account = cals.data.accounts.find((a) => a.provider === provider);
              return (
                <div key={provider} className="flex flex-wrap items-center gap-3 border-t border-line py-4 first:border-t-0">
                  <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-surface-sunken shadow-[inset_0_0_0_1px_var(--line)]">
                    <ProviderMark provider={provider} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                      {LABEL[provider]}
                      {account?.needs_reconnect && <Badge variant="warning">Needs reconnecting</Badge>}
                      {account && !account.needs_reconnect && <Badge variant="good">Connected</Badge>}
                    </div>
                    <div className="truncate text-[12px] text-ink-muted">{account ? account.email : 'Not connected'}</div>
                  </div>
                  <div className="flex gap-2">
                    {(!account || account.needs_reconnect) && (
                      <button type="button" className="clv-btn clv-btn-primary clv-btn-sm" disabled={connect.isPending} onClick={() => connect.mutate(provider)}>
                        {account ? 'Reconnect' : 'Connect'}
                      </button>
                    )}
                    {account && (
                      <button type="button" className="clv-btn clv-btn-outline clv-btn-sm" disabled={disconnect.isPending} onClick={() => disconnect.mutate(provider)}>
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </Section>

          <Section id="appearance" title="Appearance" sub="Only on this device.">
            <Appearance />
          </Section>

          <Section id="account" title="Account">
            <Account email={me?.email} />
          </Section>
        </div>
      </div>
    </AppShell>
  );
}

/** Which section is in view, for the desktop list beside them. */
function useActiveSection() {
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  useEffect(() => {
    if (typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (seen) setActive(seen.target.id);
      },
      { rootMargin: '-15% 0px -70% 0px' },
    );
    SECTIONS.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);
  return active;
}

function ProfileSkeleton() {
  return (
    <div role="status" aria-label="Loading your settings" className="flex items-center gap-4 py-4">
      <Skeleton className="h-16 w-16 rounded-full" />
      <div className="flex flex-1 flex-col gap-2"><Skeleton className="h-5 w-40" /><Skeleton className="h-3 w-56" /></div>
    </div>
  );
}

/** Skills as chips: type one and press Enter (or a comma) to add it; Backspace in the empty field takes the last off. */
function SkillsField({ skills, onChange }: { skills: string[]; onChange: (skills: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const skill = draft.trim().toLowerCase().replace(/\s+/g, ' ');
    setDraft('');
    if (skill && !skills.includes(skill)) onChange([...skills, skill]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !draft && skills.length) {
      onChange(skills.slice(0, -1));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {skills.map((skill) => (
        <span key={skill} className="inline-flex h-8 items-center gap-1 rounded-full bg-primary-soft pl-3 pr-1 text-[13px] font-semibold text-primary-strong">
          {skill}
          <button type="button" aria-label={`Remove ${skill}`} className="flex h-6 w-6 items-center justify-center rounded-full [@media(hover:hover)]:hover:bg-surface/60" onClick={() => onChange(skills.filter((s) => s !== skill))}>
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
      <input
        aria-label="Add a skill"
        className="h-8 min-w-36 flex-1 rounded-full bg-transparent px-3 text-[13px] shadow-[inset_0_0_0_1px_var(--line)] focus:bg-surface-sunken focus:outline-none focus-visible:shadow-[var(--focus-ring)]"
        placeholder={skills.length ? 'Add another' : 'Add a skill, e.g. catering'}
        enterKeyHint="done"
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(',', ''))}
        onKeyDown={onKeyDown}
        onBlur={add}
      />
    </div>
  );
}

function WorkTime({ me, onSave }: { me: User; onSave: (patch: MeIn) => void }) {
  const dayHours = (me.work_end - me.work_start) / 60;
  const most = me.work_days.length * Math.min(DAILY_CAP, dayHours);
  const toggleDay = (d: number) => {
    const days = me.work_days.includes(d) ? me.work_days.filter((x) => x !== d) : [...me.work_days, d].sort();
    if (days.length === 0) return toast('Keep at least one working day.');
    onSave({ work_days: days });
  };
  const setHours = (hours: number) => onSave({ weekly_hours: Math.max(0, Math.min(100, Math.round(hours))) });

  return (
    <>
      {/* What all of this adds up to, in one sentence, so the settings below read as one thing. */}
      <p className="mt-3 mb-1 flex gap-3 rounded-2xl bg-surface-sunken px-4 py-3 text-[13px] leading-relaxed text-ink-muted">
        <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none text-ink-subtle" />
        <span>
          Clovio plans up to <strong className="text-ink">{me.weekly_hours} h a week</strong> for you, on{' '}
          <strong className="text-ink">{describeDays(me.work_days)}</strong> between{' '}
          <strong className="text-ink">{hhmm(me.work_start)} and {hhmm(me.work_end)}</strong> ({me.timezone.replace('_', ' ')}, from this browser).
        </span>
      </p>

      <Row title="Hours a week" sub={me.weekly_hours > most ? `Your days hold at most ${most} h a week, so that's what Clovio plans.` : 'The time you can give, in all your projects together.'}>
        <div className="flex items-center gap-1 rounded-full bg-surface-sunken p-1 shadow-[inset_0_0_0_1px_var(--line)]">
          <button type="button" aria-label="One hour less" className="clv-icon-btn h-9 w-9 bg-surface" disabled={me.weekly_hours <= 0} onClick={() => setHours(me.weekly_hours - 1)}>
            <Minus aria-hidden="true" />
          </button>
          <label className="flex w-20 items-baseline justify-center gap-1">
            <EditableText
              ariaLabel="Hours a week"
              inputMode="decimal"
              className="w-10 bg-transparent text-center text-[17px] font-bold tabular-nums focus:outline-none"
              value={String(me.weekly_hours)}
              onSave={(v) => Number.isFinite(Number(v)) && v.trim() !== '' && setHours(Number(v))}
            />
            <span className="text-[12px] text-ink-muted">h</span>
          </label>
          <button type="button" aria-label="One hour more" className="clv-icon-btn h-9 w-9 bg-surface" disabled={me.weekly_hours >= 100} onClick={() => setHours(me.weekly_hours + 1)}>
            <Plus aria-hidden="true" />
          </button>
        </div>
      </Row>

      <Row title="Working days" sub="Clovio plans nothing for you on the other days." stack>
        <div role="group" aria-label="Working days" className="grid grid-cols-7 gap-1.5 sm:max-w-md">
          {DAYS.map((name, d) => (
            <button key={name} type="button" className="clv-day" aria-pressed={me.work_days.includes(d)} aria-label={name} onClick={() => toggleDay(d)}>
              {name.slice(0, 3)}
            </button>
          ))}
        </div>
      </Row>

      <Row title="Working hours" sub="Calendar events inside these hours come off your day, and meetings are suggested in them.">
        <div className="flex items-center gap-2">
          <Menu
            label="Day starts"
            value={me.work_start}
            options={HALF_HOURS.filter((m) => m < me.work_end).map((m) => ({ value: m, label: hhmm(m) }))}
            onChange={(work_start) => onSave({ work_start })}
            className="clv-field clv-field-box tabular-nums"
          >
            {hhmm(me.work_start)}
            <ChevronDown aria-hidden="true" className="clv-caret" />
          </Menu>
          <span className="text-[13px] text-ink-muted">to</span>
          <Menu
            label="Day ends"
            value={me.work_end}
            options={HALF_HOURS.filter((m) => m > me.work_start).map((m) => ({ value: m, label: hhmm(m) }))}
            onChange={(work_end) => onSave({ work_end })}
            className="clv-field clv-field-box tabular-nums"
          >
            {hhmm(me.work_end)}
            <ChevronDown aria-hidden="true" className="clv-caret" />
          </Menu>
        </div>
      </Row>
    </>
  );
}

const look = (dark: boolean) => ({
  ground: dark ? '#0f172a' : '#f1f5f9',
  panel: dark ? '#1e293b' : '#ffffff',
  bar: dark ? '#334155' : '#e2e8f0',
  accent: dark ? '#818cf8' : '#4f46e5',
});

/** A tiny Clovio window: sidebar, two panels. */
function Mock({ dark }: { dark: boolean }) {
  const c = look(dark);
  return (
    <div className="absolute inset-0 flex gap-[6%] p-[8%]" style={{ background: c.ground }}>
      <div className="flex w-[22%] flex-col gap-[10%] rounded-md p-[5%]" style={{ background: c.panel }}>
        <span className="h-[8%] w-3/4 rounded-full" style={{ background: c.accent }} />
        <span className="h-[6%] w-full rounded-full" style={{ background: c.bar }} />
        <span className="h-[6%] w-2/3 rounded-full" style={{ background: c.bar }} />
      </div>
      <div className="flex flex-1 flex-col gap-[8%]">
        <div className="flex-1 rounded-md p-[7%]" style={{ background: c.panel }}>
          <span className="block h-[22%] w-1/2 rounded-full" style={{ background: c.bar }} />
          <span className="mt-[10%] block h-[16%] w-1/3 rounded-full" style={{ background: c.accent }} />
        </div>
        <div className="flex-1 rounded-md" style={{ background: c.panel }} />
      </div>
    </div>
  );
}

/** A small picture of each theme; Automatic is split light and dark. Fixed colours on purpose: they show the
 * themes, whichever one is on. */
function ThemePreview({ theme }: { theme: Theme }) {
  return (
    <span className="clv-theme-preview" aria-hidden="true">
      <Mock dark={theme === 'dark'} />
      {theme === 'system' && (
        <span className="absolute inset-0" style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' }}>
          <Mock dark />
        </span>
      )}
    </span>
  );
}

function Appearance() {
  const appearance = useAppearance();
  const pick = (theme: Theme) => viewTransition(() => setAppearance({ theme }), 'theme');
  return (
    <>
      <fieldset className="py-4">
        <legend className="sr-only">Theme</legend>
        <div className="grid grid-cols-3 gap-3 sm:max-w-md">
          {THEMES.map(({ id, label }) => (
            <label key={id} className="clv-theme">
              <input type="radio" name="theme" className="sr-only" checked={appearance.theme === id} onChange={() => pick(id)} />
              <ThemePreview theme={id} />
              <span className="flex items-center gap-1.5">
                {id === 'system' && <Monitor aria-hidden="true" className="h-3.5 w-3.5" />}
                {label}
              </span>
            </label>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-ink-muted">Automatic follows your device’s light or dark setting.</p>
      </fieldset>
      <SwitchRow
        title="Reduce motion"
        sub="Things appear and disappear without sliding or scaling. Your device’s own setting applies too."
        checked={appearance.reduceMotion}
        onChange={(reduceMotion) => setAppearance({ reduceMotion })}
      />
      <SwitchRow
        title="Increase contrast"
        sub="Darker lines and secondary text, so everything is easier to tell apart."
        checked={appearance.moreContrast}
        onChange={(moreContrast) => setAppearance({ moreContrast })}
      />
    </>
  );
}

function Account({ email }: { email?: string }) {
  const [asking, setAsking] = useState(false);
  const everywhere = useMutation({
    mutationFn: () => api.post('/api/me/sign-out-everywhere'),
    onSuccess: signOut,
    onError: (error) => toast(errorMessage(error, "Couldn't sign you out everywhere.")),
  });
  return (
    <>
      <Row title="Signed in" sub={email ?? '…'}>
        {/* Phones have no sidebar, so signing out lives here too. */}
        <button type="button" className="clv-btn clv-btn-outline clv-btn-sm" onClick={signOut}>
          <LogOut aria-hidden="true" /> Sign out
        </button>
      </Row>
      <Row title="Sign out on all devices" sub="Ends every session, this one included. Use it if a phone or laptop is lost.">
        {asking ? (
          <div className="flex items-center gap-2" role="group" aria-label="Sign out on all devices?">
            <button type="button" className="clv-btn clv-btn-sm bg-danger text-on-primary" disabled={everywhere.isPending} onClick={() => everywhere.mutate()} autoFocus>
              Sign out everywhere
            </button>
            <button type="button" className="clv-btn clv-btn-sm clv-btn-outline" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="clv-btn clv-btn-outline clv-btn-sm text-danger-text" onClick={() => setAsking(true)}>
            Sign out everywhere…
          </button>
        )}
      </Row>
    </>
  );
}
