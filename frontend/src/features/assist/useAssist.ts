import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../api/client';
import type { AssistOut } from '../../api/types';
import { newId } from '../../lib/id';
import { toast } from '../../ui/toast';

export interface Turn {
  id: string;
  role: 'you' | 'clovio';
  text: string;
  result?: AssistOut;
  undone?: boolean;
  settled?: boolean; // its question was answered (yes, no, or a new command)
  failed?: boolean;
}

interface Send {
  text?: string;
  audio?: Blob;
  filename?: string;
  taskId?: string;
  /** Make the waiting change now (the Do it button). */
  confirm?: string;
}

const HISTORY = 6;

/**
 * A conversation with Clovio about a project (or, without one, about your own tasks). Each command goes with the
 * last few turns, so "give it to Ravi" knows what "it" is, and with any question still waiting, so a spoken "yes"
 * answers it. Shared by the typed box and voice mode.
 */
export function useAssist(projectId?: string) {
  const qc = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>([]);
  const refresh = () => ['tasks', 'my-tasks', 'projects', 'project', 'events', 'overview', 'dashboard'].forEach((key) => qc.invalidateQueries({ queryKey: [key] }));

  // The question still waiting for a yes: the latest reply's, until something else is said.
  const last = turns.at(-1);
  const waiting = last?.role === 'clovio' && !last.settled ? last.result?.proposal ?? undefined : undefined;

  const mutation = useMutation({
    mutationFn: ({ text, audio, filename, taskId, confirm, pending, history }: Send & { id: string; pending?: string; history: { role: Turn['role']; text: string }[] }) => {
      const form = new FormData();
      if (audio) form.append('audio', audio, filename);
      if (text) form.append('text', text);
      if (projectId) form.append('project_id', projectId);
      if (taskId) form.append('task_id', taskId);
      if (confirm) form.append('confirm', confirm);
      else if (pending) form.append('pending', pending);
      if (history.length) form.append('history', JSON.stringify(history));
      return api.post<AssistOut>('/api/assist', form).then((r) => r.data);
    },
    onMutate: ({ id, text, audio, confirm }) => {
      // What they said shows at once; a recording shows "…" until it's transcribed.
      setTurns((all) => [
        ...all.map((t) => (t.role === 'clovio' ? { ...t, settled: true } : t)),
        { id, role: 'you', text: confirm ? 'Yes, do it.' : text ?? (audio ? '…' : '') },
      ]);
    },
    onSuccess: (result, { id, audio }) => {
      setTurns((all) => [
        ...all.map((t) => (t.id === id && audio ? { ...t, text: result.transcript } : t)),
        { id: newId(), role: 'clovio', text: result.reply, result },
      ]);
      if (result.applied.length) refresh();
    },
    onError: (error, { id }) => {
      const message = errorMessage(error, "Clovio couldn't do that.");
      setTurns((all) => [...all.filter((t) => !(t.id === id && t.text === '…')), { id: newId(), role: 'clovio', text: message, failed: true }]);
    },
  });

  // The waiting question and the conversation are read now, as the person sends: by the time the request is built,
  // their own new line is on screen and the question already shows as answered.
  const send = (input: Send) => {
    const history = turns.filter((t) => !t.failed && t.text && t.text !== '…').slice(-HISTORY).map(({ role, text }) => ({ role, text: text.slice(0, 600) }));
    return mutation.mutateAsync({ ...input, id: newId(), pending: input.confirm ? undefined : waiting?.token, history });
  };

  /** Not now: the question goes away; nothing was changed. */
  const decline = () => setTurns((all) => [...all.map((t) => (t.role === 'clovio' ? { ...t, settled: true } : t)), { id: newId(), role: 'you', text: 'Not now.' }, { id: newId(), role: 'clovio', text: 'Okay, I won’t.' }]);

  const undo = useMutation({
    mutationFn: async (turn: Turn) => {
      // Each step is an ordinary API call with your own sign-in, so undoing can't do more than you could by hand.
      for (const step of turn.result?.applied.flatMap((a) => a.undo ?? []) ?? []) {
        await api.request({ method: step.method, url: step.path, data: step.body ?? undefined });
      }
    },
    onSuccess: (_r, turn) => {
      setTurns((all) => all.map((t) => (t.id === turn.id ? { ...t, undone: true } : t)));
      refresh();
      toast('Undone');
    },
    onError: (error) => toast(errorMessage(error, "Couldn't undo all of that.")),
  });

  return { turns, send, decline, undo, busy: mutation.isPending, waiting, clear: () => setTurns([]) };
}

export type Assist = ReturnType<typeof useAssist>;

// ── Spoken replies ────────────────────────────────────────────────────────────

const SPEAK_KEY = 'clovio.speak';
const speakListeners = new Set<() => void>();
let speakOn = (() => {
  try {
    return localStorage.getItem(SPEAK_KEY) !== 'off';
  } catch {
    return true;
  }
})();

/** Read Clovio's replies aloud in voice mode (the browser's own speech; on by default, remembered per device). */
export function useSpeech() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const enabled = useSyncExternalStore(
    (l) => {
      speakListeners.add(l);
      return () => speakListeners.delete(l);
    },
    () => speakOn,
  );
  const [speaking, setSpeaking] = useState(false);
  const done = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    if (supported) window.speechSynthesis.cancel();
    done.current?.();
  }, [supported]);

  const speak = useCallback(
    (text: string) =>
      new Promise<void>((resolve) => {
        if (!supported || !speakOn || !text) return resolve();
        window.speechSynthesis.cancel();
        const say = new SpeechSynthesisUtterance(text);
        const voices = window.speechSynthesis.getVoices();
        // The most human-sounding English voice the device has: Edge's neural "Online (Natural)" voices first (Ava,
        // Andrew, Emma… sound like people), then Google's, then any English one.
        const score = (v: SpeechSynthesisVoice) =>
          (v.lang.toLowerCase().startsWith('en') ? 10 : 0) + (/natural|online|neural/i.test(v.name) ? 4 : 0) +
          (/\b(ava|andrew|emma|brian|jenny|aria|sonia|libby|samantha)\b/i.test(v.name) ? 2 : 0) + (/google/i.test(v.name) ? 1 : 0);
        say.voice = voices.filter((v) => v.lang.toLowerCase().startsWith('en')).sort((a, b) => score(b) - score(a))[0] ?? null;
        say.rate = 1.08;
        // Some browsers never fire "end" (Chrome on long sentences, or with no voices at all), which would leave voice
        // mode stuck: give up a little after the sentence should have finished.
        const limit = window.setTimeout(() => end(), 2500 + text.split(/\s+/).length * 450);
        const end = () => {
          window.clearTimeout(limit);
          done.current = null;
          setSpeaking(false);
          resolve();
        };
        done.current = end;
        say.onend = end;
        say.onerror = end;
        setSpeaking(true);
        window.speechSynthesis.speak(say);
      }),
    [supported],
  );

  useEffect(() => stop, [stop]); // closing voice mode stops talking

  const setEnabled = (on: boolean) => {
    speakOn = on;
    try {
      localStorage.setItem(SPEAK_KEY, on ? 'on' : 'off');
    } catch {
      // Storage can be refused (private browsing); the choice holds until the page closes.
    }
    if (!on) stop();
    speakListeners.forEach((l) => l());
  };

  return { supported, enabled, setEnabled, speak, stop, speaking };
}
