import { useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, Clock } from 'lucide-react';
import { fmtDate } from '../lib/format';

interface EditableProps {
  value: string;
  onSave: (value: string) => void;
  ariaLabel: string;
  className?: string;
  placeholder?: string;
  /** Allow saving an empty value (otherwise empty input puts the old value back). */
  allowEmpty?: boolean;
  multiline?: boolean;
  /** One paragraph that wraps and grows instead of scrolling sideways (titles); Enter still saves. */
  grow?: boolean;
  inputMode?: 'text' | 'decimal';
}

/**
 * Text that saves on Enter or when focus leaves, and Escape cancels. While focused it shows what you typed,
 * so a background refetch can't overwrite it mid-edit.
 */
export function EditableText({ value, onSave, ariaLabel, className = '', placeholder, allowEmpty = false, multiline = false, grow = false, inputMode }: EditableProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  const commit = () => {
    const next = draft?.trim();
    if (!cancelled.current && draft !== null && next !== value.trim() && (allowEmpty || next)) onSave(next ?? '');
    cancelled.current = false;
    setDraft(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault(); // no line break in a title
      e.currentTarget.blur();
    }
    if (e.key === 'Escape' && draft !== null) {
      e.preventDefault(); // this Escape cancels the edit; the sheet around it stays open
      cancelled.current = true;
      e.currentTarget.blur();
    }
  };
  const shared = {
    'aria-label': ariaLabel,
    className,
    placeholder,
    value: draft ?? value,
    onFocus: () => setDraft(value),
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown,
  };
  // pb-0.5: a textarea clips at its line box, which cut the descenders off a tightly set last line.
  if (grow) return <textarea rows={1} {...shared} className={`[field-sizing:content] pb-0.5 ${className}`} />;
  return multiline ? <textarea rows={3} {...shared} /> : <input inputMode={inputMode} enterKeyHint="done" {...shared} />;
}

/**
 * A date as a chip ("Fri 18 Dec", or "Add date") that opens the browser's own date picker. An unseen date input
 * lies over the chip for mouse and touch, so a tap opens the phone's picker. It's out of the Tab order (Tab would
 * walk its hidden day, month and year parts), so the keyboard gets the button underneath: Enter or Space opens
 * the picker, Delete clears the date.
 */
export function DateField({ value, onSave, ariaLabel, className = 'clv-field', prefix = '', empty = 'Add date', tone = '' }: {
  value: string | null; onSave: (v: string | null) => void; ariaLabel: string; className?: string;
  /** Put before the date, e.g. "Due ". */ prefix?: string;
  /** Shown when there's no date. */ empty?: string;
  /** Extra classes for the text, e.g. red when overdue. */ tone?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus(); // older browsers: the field itself, which opens its picker on click
    }
  };
  return (
    <span className={`relative ${className}`}>
      <button
        type="button"
        aria-label={value ? `${ariaLabel}: ${fmtDate(value)}` : ariaLabel}
        className="inline-flex items-center gap-[inherit] outline-none"
        onClick={open}
        onKeyDown={(e) => {
          if ((e.key === 'Delete' || e.key === 'Backspace') && value) {
            e.preventDefault();
            onSave(null);
          }
        }}
      >
        <CalendarDays aria-hidden="true" className="clv-field-icon" />
        {/* An empty date is just the icon until a pointer or focus finds it, so a list isn't "Add date" on every row. */}
        <span className={value ? tone : 'clv-field-hint text-ink-subtle'}>{value ? `${prefix}${fmtDate(value)}` : empty}</span>
      </button>
      <input
        ref={input}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        value={value ?? ''}
        onChange={(e) => e.target.value !== (value ?? '') && onSave(e.target.value || null)}
        onClick={open}
        onKeyDown={(e) => e.preventDefault()}
      />
    </span>
  );
}

/** Hours of work as "3 h": the number edits in place, saved like EditableText. Empty clears it. */
export function HoursField({ value, onSave, ariaLabel, className = 'clv-field' }: { value: number | null; onSave: (v: number | null) => void; ariaLabel: string; className?: string }) {
  return (
    <label className={`${className} cursor-text`}>
      <Clock aria-hidden="true" className="clv-field-icon" />
      <EditableText
        ariaLabel={ariaLabel}
        className="w-[3ch] min-w-[1ch] bg-transparent outline-none [field-sizing:content] placeholder:text-ink-subtle supports-[field-sizing:content]:w-auto"
        placeholder="–"
        inputMode="decimal"
        allowEmpty
        value={value == null ? '' : String(value)}
        onSave={(text) => {
          const hours = Number(text.replace(',', '.'));
          if (text === '') onSave(null);
          else if (Number.isFinite(hours) && hours > 0) onSave(hours);
        }}
      />
      <span className="text-ink-subtle">h</span>
    </label>
  );
}
