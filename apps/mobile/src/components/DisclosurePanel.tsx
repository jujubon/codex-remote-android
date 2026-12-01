import type { ReactNode } from 'react';

export function DisclosurePanel({ open, id, className, children }: {
  open: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return <div className={['disclosure-panel disclosure-motion', className].filter(Boolean).join(' ')} id={id} inert={!open}>
    <div className="disclosure-content">{children}</div>
  </div>;
}
