import axios from 'axios';

const TOKEN_KEY = 'clovio_token';

// Storage can throw (Safari private windows, blocked site data); keep the session in memory then.
// shortcut: a memory-only session is lost on reload, which sign-in does; fine until someone reports it.
const memory = new Map<string, string>();
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return memory.get(k) ?? null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      memory.set(k, v);
    }
  },
  remove: (k: string) => {
    memory.delete(k);
    try {
      localStorage.removeItem(k);
    } catch {
      /* nothing stored */
    }
  },
};

export const getToken = () => store.get(TOKEN_KEY);

// Unset in development: /api on the dev server, which passes it to the API (vite.config.ts).
export const API_URL = import.meta.env.VITE_API_URL || '';

/** Store the session and reload, so no earlier user's data stays in memory. */
export const signIn = (token: string, next = '/') => {
  store.set(TOKEN_KEY, token);
  window.location.assign(next);
};

export const signOut = () => {
  store.remove(TOKEN_KEY);
  window.location.assign('/login');
};

// Calls the AI answers (planning, briefs, voice) can take a minute; everything else should be quick.
const SLOW = /\/api\/(assist|briefs\/|projects\/[^/]+\/plan\/|milestones\/[^/]+\/generate)/;

export const api = axios.create({ baseURL: API_URL, timeout: 30_000 });

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  if (config.url && SLOW.test(config.url)) config.timeout = 120_000;
  return config;
});

api.interceptors.response.use(undefined, (error) => {
  // The session expired or was revoked: back to the sign-in page.
  if (axios.isAxiosError(error) && error.response?.status === 401 && getToken()) signOut();
  return Promise.reject(error);
});

/** The server's own message (FastAPI's `detail`), or the fallback. */
export const errorMessage = (error: unknown, fallback: string): string => {
  if (!axios.isAxiosError(error)) return fallback;
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return 'The server took too long to answer. Try again.';
  if (!error.response) {
    return navigator.onLine === false ? "You're offline. Try again when you're back online." : "Can't reach the server. Check your connection and try again.";
  }
  const detail = error.response.data?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) return detail.map((d: { msg?: string }) => d.msg).filter(Boolean).join(', ') || fallback;
  if (error.response.status >= 500) return `${fallback} The server had a problem; try again in a moment.`;
  return fallback;
};
