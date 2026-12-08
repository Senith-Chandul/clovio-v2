import { useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { api, errorMessage, getToken } from './api/client';
import { prefetchPath, q } from './api/queries';
import AuthCallback from './features/auth/AuthCallback';
import AuthPage from './features/auth/AuthPage';
import ChatPage from './features/chat/ChatPage';
import { useMe } from './features/auth/useMe';
import MyTasksPage from './features/my/MyTasksPage';
import ProjectPage from './features/project/ProjectPage';
import ProjectsPage from './features/projects/ProjectsPage';
import NewProjectPage from './features/wizard/NewProjectPage';
import PlanPage from './features/wizard/PlanPage';
import SettingsPage from './features/settings/SettingsPage';
import ClovioMark from './brand/ClovioMark';
import { useLive } from './lib/live';
import Toaster from './ui/Toaster';

/** Pages behind sign-in. An expired session is sent back to /login by the API client. */
function RequireAuth() {
  const me = useMe();
  const qc = useQueryClient();
  // Working hours and meeting times are worked out in the person's own zone, which the browser knows.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const stored = me.data?.timezone;
  // Warm the main pages once signed in, so the first visit to each opens with its content.
  const signedIn = Boolean(me.data);
  useLive(signedIn);
  useEffect(() => {
    if (!signedIn) return;
    ['/my', '/chat', '/settings'].forEach((path) => prefetchPath(qc, path));
    // People are in a handful of projects at most: load the first few whole, so opening one never waits.
    qc.fetchQuery(q.projects()).then((list) => list.slice(0, 5).forEach((p) => prefetchPath(qc, `/projects/${p.id}`)), () => {});
  }, [signedIn, qc]);
  // The server is down or out of reach: keep trying every few seconds, and at once when the device is back online,
  // so the app carries on by itself when it returns.
  const failed = me.isError;
  const { refetch } = me;
  useEffect(() => {
    if (!failed) return;
    const timer = window.setInterval(() => refetch(), 5000);
    const online = () => refetch();
    window.addEventListener('online', online);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
  }, [failed, refetch]);
  useEffect(() => {
    if (stored && zone && stored !== zone) {
      api.patch('/api/me', { timezone: zone }).then(() => qc.invalidateQueries({ queryKey: ['me'] }), () => {});
    }
  }, [stored, zone, qc]);

  if (!getToken()) return <Navigate to="/login" replace />;
  if (me.isPending) {
    // Only appears if the account takes a moment, so quick loads don't flash.
    return (
      <div className="flex min-h-screen items-center justify-center bg-ground" role="status" aria-label="Loading Clovio">
        <span className="flex h-14 w-14 animate-[clv-fade-in_300ms_400ms_backwards] items-center justify-center rounded-2xl bg-primary-soft text-primary">
          <ClovioMark className="h-8 w-8 animate-[clv-breathe_1.6s_ease-in-out_infinite]" strokeWidth={10} />
        </span>
      </div>
    );
  }
  if (me.isError) return <CantReach error={me.error} retrying={me.isFetching} retry={() => me.refetch()} />;
  return <Outlet />;
}

/** Clovio couldn't load your account: the server is down, or this device is offline. It retries by itself. */
function CantReach({ error, retrying, retry }: { error: unknown; retrying: boolean; retry: () => void }) {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return (
    <div className="flex min-h-screen items-center justify-center bg-ground p-4">
      <div className="clv-card max-w-sm items-center gap-4 py-8 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
          <ClovioMark className="h-7 w-7" strokeWidth={10} />
        </span>
        <div>
          <h1 className="clv-card-title">{offline ? "You're offline" : "Clovio can't reach its server"}</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            {offline ? 'Clovio opens as soon as this device is back online.' : errorMessage(error, "Couldn't load your account.")}
          </p>
        </div>
        <p className="flex items-center gap-2 text-[12px] text-ink-subtle" role="status">
          <LoaderCircle aria-hidden="true" className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`} />
          {retrying ? 'Trying again…' : 'Trying again every few seconds'}
        </p>
        <button type="button" className="clv-btn clv-btn-secondary bg-ground" disabled={retrying} onClick={retry}>Try now</button>
      </div>
    </div>
  );
}

/** A new page starts at its top; Back and Forward keep where the browser had it. */
function ScrollToTop() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  useEffect(() => {
    if (type !== 'POP') window.scrollTo(0, 0);
  }, [pathname, type]);
  return null;
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route path="/login" element={<AuthPage key="login" mode="login" />} />
        <Route path="/signup" element={<AuthPage key="signup" mode="signup" />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route element={<RequireAuth />}>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/my" element={<MyTasksPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/chat/:id" element={<ChatPage />} />
          <Route path="/projects/new" element={<NewProjectPage />} />
          <Route path="/projects/:id" element={<ProjectPage />} />
          <Route path="/projects/:id/plan" element={<PlanPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster />
    </>
  );
}
