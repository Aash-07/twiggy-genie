import { type ReactNode, useId } from 'react';

/** A label tied to its control by ID, with any hint read after the name rather than inside it. */
export function Field({ label, hint, className = 'field', children }: {
  label: string; hint?: string; className?: string; children: (control: { id: string; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) })}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}
