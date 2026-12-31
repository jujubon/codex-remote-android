import { useEffect, useState } from 'react';

// Let sections above a list settle once. Never hide a visible list on refresh,
// or wait indefinitely for a slow local store before showing independent data.
export function useInitialSectionWait(pending: boolean) {
  const [released, setReleased] = useState(false);
  useEffect(() => {
    if (released) return;
    if (!pending) {
      setReleased(true);
      return;
    }
    const timer = window.setTimeout(() => setReleased(true), 750);
    return () => window.clearTimeout(timer);
  }, [pending, released]);
  return pending && !released;
}
