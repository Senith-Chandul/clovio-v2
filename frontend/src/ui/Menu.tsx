import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { usePresence } from '../lib/motion';

export interface MenuOption<T> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface MenuProps<T> {
  /** The chosen option, ticked in the list; leave undefined for a menu of actions (the bulk bar). */
  value?: T;
  options: MenuOption<T>[];
  onChange: (value: T) => void;
  /** What a screen reader hears for the button, e.g. "Status of Book the venue". */
  label: string;
  /** The button's look and content. */
  className?: string;
  children: ReactNode;
}

const ITEM = '[role="menuitemradio"]';

/**
 * A pill that opens a short list: our own in place of a native select, so rows look the same everywhere and
 * the list shows icons, avatars and a tick. Arrow keys, Home/End and first letters move; Escape and Tab close.
 */
export default function Menu<T>({ value, options, onChange, label, className = '', children }: MenuProps<T>) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ left: 0, top: 0, width: 0, up: false });
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const panel = usePresence(open, 120);

  const show = () => {
    const r = button.current!.getBoundingClientRect();
    const width = Math.max(r.width, 200);
    const height = Math.min(options.length * 40 + 12, 320);
    // Opens upward when there's no room below, e.g. a row near the bottom of the screen or the bulk bar.
    const up = window.innerHeight - r.bottom < height + 12 && r.top > window.innerHeight - r.bottom;
    setPlace({ left: Math.min(Math.max(8, r.left), window.innerWidth - width - 8), top: up ? r.top - 6 : r.bottom + 6, width, up });
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open || !list.current) return;
    const items = [...list.current.querySelectorAll<HTMLElement>(ITEM)];
    const chosen = items.find((i) => i.getAttribute('aria-checked') === 'true') ?? items[0];
    chosen?.focus({ preventScroll: true });
    // In a long list (start times), open with the chosen one in the middle rather than at the top.
    if (chosen) list.current.scrollTop = chosen.offsetTop - list.current.clientHeight / 2 + chosen.offsetHeight / 2;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node);
    const onDown = (e: Event) => outside(e) && close(false);
    // The list is placed once, so it closes when the page under it moves rather than floating off its button.
    const onScroll = (e: Event) => !list.current?.contains(e.target as Node) && close(false);
    const onResize = () => close(false);
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(ITEM)];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault(); // this Escape closes the list; a drawer or sheet around it stays open
      close(true);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      const key = e.key.toLowerCase();
      const order = [...items.slice(at + 1), ...items.slice(0, at + 1)];
      const hit = order.find((i) => i.textContent?.trim().toLowerCase().startsWith(key));
      if (hit) go(items.indexOf(hit));
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={className}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            show();
          }
        }}
      >
        {children}
      </button>
      {panel.mounted &&
        createPortal(
          <div
            ref={list}
            role="menu"
            aria-label={label}
            className="clv-menu"
            data-state={panel.state}
            data-up={place.up || undefined}
            style={{ left: place.left, minWidth: place.width, ...(place.up ? { bottom: window.innerHeight - place.top } : { top: place.top }) }}
            onKeyDown={onListKey}
          >
            {options.map((o) => {
              const chosen = value !== undefined && o.value === value;
              return (
                <button
                  key={String(o.value)}
                  type="button"
                  role="menuitemradio"
                  aria-checked={chosen}
                  tabIndex={-1}
                  className="clv-menu-item"
                  onClick={() => {
                    close(true);
                    if (!chosen) onChange(o.value);
                  }}
                >
                  {o.icon}
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {chosen && <Check aria-hidden="true" className="clv-menu-tick" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
