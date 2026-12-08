import { useState, type FormEvent } from 'react';
import { ArrowUp, LoaderCircle, Mic, Sparkles, X } from 'lucide-react';
import { useMediaQuery } from '../../lib/media';
import AssistReply from './AssistReply';
import { useAssist } from './useAssist';
import { micSupported } from './useRecorder';
import VoiceSheet from './VoiceSheet';

/**
 * Type what changed ("supplies are delivered"), ask a question, or tell Clovio what to do with the project; the mic
 * opens voice mode, which listens, answers aloud and keeps the conversation going. Without a project it works across
 * all your projects. Every change can be undone; bigger ones wait for a yes.
 */
export default function AssistBar({ projectId, placeholder = 'Tell Clovio what changed, e.g. supplies are delivered', short = 'What changed?' }: { projectId?: string; placeholder?: string; short?: string }) {
  // The field is about 120px wide on a 320px phone, beside the mic and send buttons.
  const narrow = useMediaQuery('(max-width: 419px)');
  const assist = useAssist(projectId);
  const [text, setText] = useState('');
  const [voice, setVoice] = useState(false);
  const [hidden, setHidden] = useState<string | null>(null); // the reply dismissed with ×

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words) return;
    setText('');
    void assist.send({ text: words }).catch(() => {});
  };

  const last = assist.turns.at(-1);
  const reply = last?.role === 'clovio' && last.id !== hidden ? last : undefined;
  const said = reply ? assist.turns.at(-2) : undefined;
  const mic = micSupported() && !text.trim() && !assist.busy;
  const swap = 'animate-[clv-icon-in_220ms_cubic-bezier(0.22,1,0.36,1)_backwards]';

  return (
    <section className="clv-card gap-3 max-[419px]:px-4" aria-label="Tell Clovio what changed">
      <form onSubmit={onSubmit} className="flex items-center gap-2">
        <Sparkles aria-hidden="true" className="h-4 w-4 shrink-0 text-secondary-text" />
        <input
          aria-label="What changed"
          className="clv-input min-w-0 flex-1 max-[419px]:px-3.5"
          placeholder={assist.busy ? 'Working on it…' : assist.waiting ? 'Say yes, or tell Clovio something else' : narrow ? short : placeholder}
          enterKeyHint="send"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {/* One button: the mic while the field is empty, Send once there's text (as chat apps do),
            so the field keeps room on a 320px phone and focus stays put when it swaps. */}
        {mic ? (
          <button key="action" type="button" onClick={() => setVoice(true)} aria-label="Talk to Clovio" className="clv-icon-btn shrink-0 bg-ground">
            <Mic key="mic" aria-hidden="true" className={swap} />
          </button>
        ) : (
          <button key="action" type="submit" aria-label="Send" className="clv-icon-btn shrink-0 bg-primary text-on-primary hover:text-on-primary" disabled={assist.busy || !text.trim()}>
            {assist.busy ? <LoaderCircle aria-hidden="true" className="animate-spin" /> : <ArrowUp key="send" aria-hidden="true" className={swap} />}
          </button>
        )}
      </form>

      {reply && !voice && (
        <div className="flex items-start gap-3 rounded-2xl bg-surface-sunken px-3.5 py-3 text-[13px] animate-[clv-pop-in_280ms_cubic-bezier(0.22,1,0.36,1)_backwards]" aria-live="polite">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <AssistReply turn={reply} assist={assist} showProjects={!projectId} compact />
            {said?.role === 'you' && said.text !== '…' && <p className="pl-[26px] text-[12px] text-ink-muted">You said “{said.text}”</p>}
          </div>
          <button type="button" aria-label="Dismiss" className="-m-1 flex h-8 w-8 flex-none items-center justify-center rounded-full text-ink-subtle hover:text-ink" onClick={() => setHidden(reply.id)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      <VoiceSheet open={voice} onClose={() => setVoice(false)} assist={assist} projectId={projectId} />
    </section>
  );
}
