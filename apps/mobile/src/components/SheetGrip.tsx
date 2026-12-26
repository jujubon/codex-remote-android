import type { RefObject } from 'react';
import { useSheetDrag } from '../hooks/useSheetDrag';
import './dialog-surfaces.css';

export function SheetGrip({ dialogRef, locked }: { dialogRef: RefObject<HTMLDialogElement | null>; locked?: boolean }) {
  const handlers = useSheetDrag(dialogRef, locked);
  return <div className="assistant-sheet-grip" aria-hidden="true" {...handlers} />;
}
