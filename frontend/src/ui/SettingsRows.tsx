import { useId, type ReactNode } from 'react';
import Switch from './Switch';

/** The parts of a settings screen (your Settings, a project's Settings tab): a section is a heading over a white
 * card of rows; a row says what a setting is and does, with its control beside it or below. */
export function Section({ id, title, sub, children }: { id: string; title: string; sub?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-6 flex-col gap-3">
      <div className="px-1">
        <h2 id={`${id}-title`} className="text-[17px] font-bold">{title}</h2>
        {sub && <p className="mt-0.5 max-w-xl text-[13px] text-ink-muted">{sub}</p>}
      </div>
      <div className="clv-card gap-0 py-1">{children}</div>
    </section>
  );
}

/** A setting: what it is and what it does on the left, its control on the right (or below, with `stack`). */
export function Row({ title, sub, children, stack = false }: { title: string; sub?: string; children: ReactNode; stack?: boolean }) {
  return (
    <div className={`flex gap-x-6 gap-y-3 border-t border-line py-4 first:border-t-0 ${stack ? 'flex-col' : 'flex-wrap items-center'}`}>
      {/* Side by side, the text takes the room and the control wraps below it when there isn't enough. */}
      <div className={`min-w-0 ${stack ? '' : 'flex-1 basis-56'}`}>
        <div className="text-[14px] font-semibold">{title}</div>
        {sub && <p className="mt-0.5 text-[12px] leading-snug text-ink-muted">{sub}</p>}
      </div>
      {children}
    </div>
  );
}

export function SwitchRow({ title, sub, checked, onChange }: { title: string; sub: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-4 border-t border-line py-4 first:border-t-0">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer text-[14px] font-semibold">{title}</label>
        <p id={`${id}-sub`} className="mt-0.5 text-[12px] leading-snug text-ink-muted">{sub}</p>
      </div>
      <Switch id={id} describedBy={`${id}-sub`} checked={checked} onChange={onChange} />
    </div>
  );
}
