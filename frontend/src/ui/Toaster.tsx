import { X } from 'lucide-react';
import { dismiss, pause, resume, useToasts } from './toast';

export default function Toaster() {
  const toasts = useToasts();
  return (
    <div role="status" aria-live="polite" className="clv-toaster clv-float-bottom">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="clv-toast"
          data-state={t.leaving ? 'closed' : 'open'}
          onPointerEnter={() => pause(t.id)}
          onPointerLeave={() => resume(t.id)}
          onFocus={() => pause(t.id)}
          onBlur={() => resume(t.id)}
        >
          <span className="min-w-0">{t.text}</span>
          {t.undo && (
            <button
              type="button"
              className="min-h-9 flex-none rounded-full px-3 font-semibold text-on-inverse underline-offset-2 hover:underline"
              onClick={() => {
                t.undo?.();
                dismiss(t.id, true);
              }}
            >
              Undo
            </button>
          )}
          <button type="button" aria-label="Dismiss" className="flex h-9 w-9 flex-none items-center justify-center rounded-full opacity-70 hover:opacity-100" onClick={() => dismiss(t.id)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
