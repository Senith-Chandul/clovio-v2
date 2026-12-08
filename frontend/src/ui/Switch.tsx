/** An on/off switch. Give it an `id` and a <label htmlFor> beside it: the label names it, and clicking the label
 * flips it too, so the whole row is a target. */
export default function Switch({ id, checked, onChange, describedBy }: { id: string; checked: boolean; onChange: (on: boolean) => void; describedBy?: string }) {
  return <button id={id} type="button" role="switch" aria-checked={checked} aria-describedby={describedBy} className="clv-switch" onClick={() => onChange(!checked)} />;
}
