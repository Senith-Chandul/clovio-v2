import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { FolderKanban, ListChecks, LogOut, MessagesSquare, Settings, WifiOff } from 'lucide-react';
import { signOut } from '../api/client';
import { useMe } from '../features/auth/useMe';
import { useChats } from '../features/chat/queries';
import { useProjects } from '../features/projects/queries';
import { useMediaQuery, useOnline } from '../lib/media';
import { pageRendered } from '../lib/motion';
import { usePrefetch } from '../lib/prefetch';
import ClovioMark from '../brand/ClovioMark';
import Avatar from '../ui/Avatar';
import NotificationBell from './NotificationBell';

const NAV = [
  { to: '/', label: 'Projects', icon: FolderKanban },
  { to: '/my', label: 'My tasks', icon: ListChecks },
  { to: '/chat', label: 'Chat', icon: MessagesSquare },
  { to: '/settings', label: 'Settings', icon: Settings },
];
// Each project keeps one dot colour everywhere, picked from its id.
const DOTS = ['var(--primary)', 'var(--secondary)', 'var(--warning)', 'var(--inverse)'];
const dot = (id: string) => DOTS[parseInt(id.slice(0, 8), 16) % DOTS.length];
const DESKTOP = '(min-width: 1024px)';

interface AppShellProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Header controls on the right: search, icon buttons, then the one primary action. */
  actions?: ReactNode;
  /** The browser tab's title, when `title` isn't plain text (an editable project name). */
  pageTitle?: string;
  children: ReactNode;
}

function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2.5 rounded-xl px-2 py-0.5 no-underline" aria-label="Clovio, your projects">
      <span className="flex h-[34px] w-[34px] items-center justify-center rounded-[11px] bg-primary-soft text-primary">
        <ClovioMark className="h-5 w-5" strokeWidth={10} />
      </span>
      <span className="text-[18px] font-bold leading-tight tracking-tight text-ink">clovio</span>
    </Link>
  );
}

/** The app frame. Desktop: a floating sidebar and a content column. Phones and tablets: a top bar with the bell,
 * and a tab bar at the bottom, in thumb reach. */
export default function AppShell({ title, subtitle, actions, pageTitle, children }: AppShellProps) {
  const { data: me } = useMe();
  const { data: projects } = useProjects();
  const current = projects?.filter((p) => p.status !== 'archived');
  const unread = useChats().data?.chats.reduce((sum, c) => sum + c.unread, 0) ?? 0;
  const desktop = useMediaQuery(DESKTOP);
  const online = useOnline();
  const { pathname, search } = useLocation();
  const inProjects = pathname === '/' || pathname.startsWith('/projects');
  const prefetch = usePrefetch();
  // Ends a page transition (lib/motion.ts) as soon as this page is on screen.
  useLayoutEffect(pageRendered, [pathname, search]);
  // "Lumen Home launch evening · Clovio" in the tab and history, so open tabs and Back can be told apart.
  const tabTitle = pageTitle ?? (typeof title === 'string' ? title : '');
  useEffect(() => {
    document.title = tabTitle ? `${tabTitle} · Clovio` : 'Clovio';
  }, [tabTitle]);

  return (
    <div className="clv-app">
      {desktop ? (
        <aside className="clv-sidebar sticky top-4 h-[calc(100vh-2rem)] w-60 shrink-0 overflow-y-auto overscroll-contain">
          <Brand />
          <nav className="clv-nav" aria-label="Main">
            <div className="clv-nav-label">Main</div>
            {NAV.map(({ to, label, icon: Icon }) => (
              // NavLink sets aria-current="page" on the active item, which the design system styles.
              <NavLink key={to} to={to} end={to === '/'} className="clv-nav-item" {...prefetch(to)}>
                <Icon aria-hidden="true" />
                {label}
                {to === '/chat' && unread > 0 && <span className="clv-nav-count" aria-label={`${unread} unread`}>{unread}</span>}
              </NavLink>
            ))}
          </nav>

          {/* Archived projects are put away: they stay under Projects but leave the sidebar. */}
          {!!current?.length && (
            <nav className="clv-nav" aria-label="Your projects">
              <div className="clv-nav-label">Your projects</div>
              {current.map((p) => (
                <NavLink key={p.id} to={`/projects/${p.id}`} className="clv-nav-item" {...prefetch(`/projects/${p.id}`)}>
                  <span className="clv-nav-dot" style={{ background: dot(p.id) }} />
                  <span className="flex-1 truncate">{p.name || 'Untitled project'}</span>
                </NavLink>
              ))}
            </nav>
          )}

          {me && (
            <div className="mt-auto flex items-center gap-2.5 border-t border-line px-2 pt-3">
              <Avatar name={me.name} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold">{me.name}</div>
                <div className="truncate text-[11px] text-ink-muted">{me.email}</div>
              </div>
              <button type="button" className="clv-icon-btn h-9 w-9" onClick={signOut} aria-label="Sign out" title="Sign out">
                <LogOut aria-hidden="true" />
              </button>
            </div>
          )}
        </aside>
      ) : (
        <div className="clv-topbar">
          <Brand />
          <div className="flex items-center gap-2">
            <NotificationBell />
            {me && (
              <Link to="/settings" aria-label="Settings" className="rounded-full" {...prefetch('/settings')}>
                <Avatar name={me.name} />
              </Link>
            )}
          </div>
        </div>
      )}

      <main className="clv-main">
        {!online && (
          <div className="clv-offline" role="status">
            <WifiOff aria-hidden="true" className="h-4 w-4 flex-none" />
            You're offline. Changes are kept and sent when the connection comes back, so leave this tab open.
          </div>
        )}
        <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 pt-1">
          <div className="min-w-0 flex-[1_1_16rem]">
            <h1 className="clv-page-title">{title}</h1>
            {subtitle && <p className="mt-0.5 text-[13px] text-ink-muted">{subtitle}</p>}
          </div>
          {(actions || desktop) && (
            <div className="flex flex-wrap items-center gap-2">
              {actions}
              {desktop && <NotificationBell />}
            </div>
          )}
        </header>
        <div className="clv-page">{children}</div>
      </main>

      {!desktop && (
        <nav className="clv-tabbar" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon }) => {
            const current = to === '/' ? inProjects : pathname.startsWith(to);
            return (
              <Link key={to} to={to} className="clv-tabbar-item" aria-current={current ? 'page' : undefined} {...prefetch(to)}>
                <span className="clv-tabbar-icon">
                  <Icon aria-hidden="true" strokeWidth={current ? 2.4 : 2} />
                  {to === '/chat' && unread > 0 && <span className="clv-badge" aria-label={`${unread} unread`}>{unread > 99 ? '99+' : unread}</span>}
                </span>
                {label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
