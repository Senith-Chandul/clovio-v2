import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { ArrowUp, LoaderCircle, Mic, Sparkles, Volume2, VolumeX } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useMe } from '../auth/useMe';
import Modal from '../../ui/Modal';
import { toast } from '../../ui/toast';
import AssistReply from './AssistReply';
import type { Assist } from './useAssist';
import { useSpeech } from './useAssist';
import { useRecorder, type Ending } from './useRecorder';

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

function greeting(name?: string) {
  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Hey' : hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : hour < 22 ? 'Evening' : 'Hey';
  return name ? `${hello}, ${name.split(' ')[0]}.` : `${hello}.`;
}

const SUGGESTIONS = {
  project: ['What’s at risk this week?', 'Who has the most work?', 'Rebalance the work', 'What’s left in the next milestone?'],
  mine: ['What’s due this week?', 'What should I do next?', 'Which of my tasks are late?'],
};

/** Voice mode: talk to Clovio hands-free. It hears when you've finished, answers out loud, and listens again. */
export default function VoiceSheet({ open, onClose, assist, projectId, taskId }: { open: boolean; onClose: () => void; assist: Assist; projectId?: string; taskId?: string }) {
  return (
    <Modal isOpen={open} onClose={onClose} title="Talk to Clovio" size="sm">
      <VoiceMode assist={assist} projectId={projectId} taskId={taskId} />
    </Modal>
  );
}

function VoiceMode({ assist, projectId, taskId }: { assist: Assist; projectId?: string; taskId?: string }) {
  const speech = useSpeech();
  const me = useMe().data;
  const [phase, setPhase] = useState<Phase>('idle');
  const [typed, setTyped] = useState('');
  const alive = useRef(true);
  const noMic = useRef(false); // the mic was refused: don't ask again after every reply, only when they tap
  const orb = useRef<HTMLButtonElement>(null);
  const log = useRef<HTMLDivElement>(null);

  // Say the reply (if replies are read aloud), then listen for what comes next: it's a conversation.
  const answer = async (send: Promise<{ reply: string }>) => {
    setPhase('thinking');
    let reply: string;
    try {
      reply = (await send).reply;
    } catch (error) {
      reply = errorMessage(error, "Clovio couldn't do that.");
      if (alive.current && speech.enabled) {
        setPhase('speaking');
        await speech.speak(reply);
      }
      if (alive.current) setPhase('idle');
      return;
    }
    if (!alive.current) return;
    if (speech.enabled) {
      setPhase('speaking');
      await speech.speak(reply);
    }
    if (alive.current) {
      if (noMic.current) setPhase('idle');
      else listen();
    }
  };

  const recorder = useRecorder(
    (audio, filename) => void answer(assist.send({ audio, filename, taskId })),
    (ending: Ending) => {
      if (ending === 'silent' && alive.current) setPhase('idle'); // nothing said: wait for a tap
    },
  );

  const listen = () => {
    speech.stop();
    recorder
      .start()
      .then(() => {
        noMic.current = false;
        if (alive.current) setPhase('listening');
      })
      .catch(() => {
        if (!noMic.current) toast('Clovio needs your microphone. Allow it in the browser, or type instead.');
        noMic.current = true;
        setPhase('idle');
      });
  };

  // Opening voice mode starts listening; closing it stops listening and talking. The halo around the mic moves
  // with your voice.
  useEffect(() => {
    alive.current = true;
    recorder.onLevel((level) => orb.current?.style.setProperty('--level', level.toFixed(3)));
    if (recorder.supported) listen();
    return () => {
      alive.current = false;
      recorder.onLevel(null);
      recorder.cancel();
      speech.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);

  // Keep the newest turn in view.
  useLayoutEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' });
  }, [assist.turns.length, phase]);

  const tapOrb = () => {
    if (phase === 'listening') return recorder.stop(); // finished talking: send it now
    if (phase === 'speaking') return speech.stop(); // interrupt; it carries on to listening
    if (phase === 'idle') {
      noMic.current = false; // they asked: say so again if it's still refused
      listen();
    }
  };

  const onType = (e: FormEvent) => {
    e.preventDefault();
    const text = typed.trim();
    if (!text || phase === 'thinking') return;
    recorder.cancel();
    setTyped('');
    void answer(assist.send({ text, taskId }));
  };

  const status = {
    idle: recorder.supported ? 'Tap to talk' : 'Voice needs a browser with microphone access. Type instead.',
    listening: recorder.heard ? 'Go on, I’m listening…' : 'I’m listening…',
    thinking: 'Thinking…',
    speaking: 'Tap to cut in',
  }[phase];

  return (
    <div className="flex flex-col gap-4">
      <div ref={log} className="-mx-1 flex max-h-[42vh] min-h-24 flex-col gap-3 overflow-y-auto px-1" aria-live="polite">
        {assist.turns.length === 0 ? (
          <div className="flex flex-col gap-3 py-1">
            <p className="max-w-[92%] self-start rounded-2xl rounded-bl-md bg-surface-sunken px-3.5 py-2.5 text-[14px] text-ink clv-words">
              {`${greeting(me?.name)} ${projectId ? 'What’s new with the project?' : 'What are you working on?'}`.split(' ').map((w, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{w} </span>)}
            </p>
            <p className="text-[12px] text-ink-muted">
              {projectId
                ? 'Just talk normally: “the venue’s booked”, “give catering to Ravi”, or “how are we doing?”.'
                : 'Just talk normally: “the supplies came in”, “I’ve started the guest list”, or “what’s next?”.'}
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS[projectId ? 'project' : 'mine'].map((s) => (
                <button key={s} type="button" className="clv-btn clv-btn-sm bg-surface-sunken text-ink" disabled={phase === 'thinking'} onClick={() => { recorder.cancel(); void answer(assist.send({ text: s, taskId })); }}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          assist.turns.map((turn) =>
            turn.role === 'you' ? (
              <p key={turn.id} className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-primary-soft px-3.5 py-2 text-[14px] text-primary-strong animate-[clv-pop-in_240ms_cubic-bezier(0.22,1,0.36,1)_backwards]">
                {turn.text === '…' ? <LoaderCircle aria-label="Working out what you said" className="h-4 w-4 animate-spin" /> : turn.text}
              </p>
            ) : (
              <div key={turn.id} className="max-w-[92%] self-start rounded-2xl rounded-bl-md bg-surface-sunken px-3.5 py-2.5 animate-[clv-pop-in_240ms_cubic-bezier(0.22,1,0.36,1)_backwards]">
                <AssistReply turn={turn} assist={assist} showProjects={!projectId} />
              </div>
            ),
          )
        )}
        {phase === 'thinking' && assist.busy && (
          <div className="self-start rounded-2xl rounded-bl-md bg-surface-sunken px-3.5 py-2 animate-[clv-pop-in_240ms_cubic-bezier(0.22,1,0.36,1)_backwards]" aria-label="Clovio is thinking">
            <span className="clv-typing" aria-hidden="true"><span /><span /><span /></span>
          </div>
        )}
      </div>

      <div className="flex flex-col items-center gap-2 pt-1">
        <button
          ref={orb}
          type="button"
          className="clv-orb"
          data-phase={phase}
          data-heard={recorder.heard || undefined}
          aria-label={phase === 'listening' ? 'Done talking' : phase === 'speaking' ? 'Stop reading the reply' : 'Talk'}
          disabled={phase === 'thinking' || !recorder.supported}
          onClick={tapOrb}
        >
          {phase === 'thinking' ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : phase === 'speaking' ? <Sparkles aria-hidden="true" /> : <Mic aria-hidden="true" />}
        </button>
        <p className="min-h-5 text-center text-[13px] font-medium text-ink-muted" role="status">{status}</p>
      </div>

      <div className="flex items-center gap-2">
        <form onSubmit={onType} className="flex min-w-0 flex-1 items-center gap-2">
          <input aria-label="Type to Clovio" className="clv-input h-10 min-w-0 flex-1 text-[14px]" placeholder="Or type here" value={typed} onChange={(e) => setTyped(e.target.value)} />
          {typed.trim() && (
            <button type="submit" aria-label="Send" className="clv-icon-btn h-10 w-10 shrink-0 bg-primary text-on-primary" disabled={phase === 'thinking'}>
              <ArrowUp aria-hidden="true" />
            </button>
          )}
        </form>
        {speech.supported && (
          <button
            type="button"
            className="clv-icon-btn h-10 w-10 shrink-0 bg-surface-sunken"
            aria-pressed={speech.enabled}
            aria-label="Read replies aloud"
            title={speech.enabled ? 'Replies are read aloud' : 'Replies are silent'}
            onClick={() => speech.setEnabled(!speech.enabled)}
          >
            {speech.enabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
}
