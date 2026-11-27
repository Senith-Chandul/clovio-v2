import { useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDismiss, useModal, usePresence, useSwipeDown } from '../lib/motion';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  /** Or a function given `close`, which closes with the same animation as Escape (for Cancel, or after saving). */
  children: ReactNode | ((close: () => void) => ReactNode);
  size?: 'sm' | 'md' | 'lg' | 'xl';
}

const SIZE_CLASS = { sm: 'sm:max-w-md', md: 'sm:max-w-2xl', lg: 'sm:max-w-4xl', xl: 'sm:max-w-6xl' };

/** A centred dialog on wide screens and a bottom sheet on phones (drag the grabber down to close it). */
export default function Modal({ isOpen, onClose, title, children, size = 'md' }: ModalProps) {
  const { closing, dismiss } = useDismiss(onClose, isOpen);
  const { mounted, state } = usePresence(isOpen && !closing);
  if (!mounted) return null;
  return (
    <Panel state={state} onDismiss={dismiss} title={title} size={size}>
      {children}
    </Panel>
  );
}

function Panel({ state, onDismiss, title, size, children }: { state: 'open' | 'closed'; onDismiss: () => void; title?: string; size: keyof typeof SIZE_CLASS; children: ModalProps['children'] }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModal(panelRef, onDismiss);
  const swipe = useSwipeDown(panelRef, onDismiss);

  return createPortal(
    <div className="clv-overlay" data-state={state}>
      <div className="clv-scrim" data-state={state} onClick={onDismiss} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        data-state={state}
        className={`clv-dialog ${SIZE_CLASS[size]}`}
      >
        <div className="clv-grabber-zone" {...swipe} aria-hidden="true">
          <span className="clv-grabber" />
        </div>
        {title && (
          <div className="clv-drag-handle flex flex-none items-center justify-between gap-3 border-b border-line px-5 py-3 sm:px-6 sm:py-4" {...swipe}>
            <h2 id={titleId} className="text-title text-ink">{title}</h2>
            <button type="button" onClick={onDismiss} className="clv-icon-btn bg-ground" aria-label="Close">
              <X aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="clv-dialog-body px-5 py-5 sm:px-6 sm:py-6">
          {typeof children === 'function' ? children(onDismiss) : children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
