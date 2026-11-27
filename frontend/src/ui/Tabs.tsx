import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';

interface TabsProps<T extends string> {
  items: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}

/** Segmented tabs whose dark thumb slides to the chosen one. They scroll sideways when they don't fit, and the
 * arrow keys move between them. */
export default function Tabs<T extends string>({ items, value, onChange, label }: TabsProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    const thumb = thumbRef.current;
    if (!list || !thumb) return;
    const place = () => {
      const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!tab) return list.removeAttribute('data-thumb');
      // The first placement jumps; after that it slides.
      if (!placed.current) thumb.style.transition = 'none';
      thumb.style.width = `${tab.offsetWidth}px`;
      thumb.style.transform = `translateX(${tab.offsetLeft}px)`;
      list.setAttribute('data-thumb', '');
      if (!placed.current) {
        void thumb.offsetWidth;
        thumb.style.transition = '';
        placed.current = true;
      }
    };
    place();
    list.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    // Widths change when the web font arrives or the window resizes.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    observer?.observe(list);
    return () => observer?.disconnect();
  }, [value]);

  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const at = items.findIndex((i) => i.id === value);
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : step ? (at + step + items.length) % items.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(items[to].id);
    listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };

  return (
    <div className="clv-tabs-scroll">
      <div ref={listRef} className="clv-tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
        <span ref={thumbRef} className="clv-tab-thumb" aria-hidden="true" />
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === value}
            tabIndex={item.id === value ? 0 : -1}
            className="clv-tab"
            onClick={() => onChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
