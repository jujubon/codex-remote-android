import { useCallback, useRef } from 'react';
import { saveRemoteCache, type RemoteCacheSnapshot } from '../lib/remoteCache';

export function useRemoteCacheWrites() {
  const scope = useRef<string | undefined>(undefined);
  const hydrated = useRef(false);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const writes = useRef<Promise<void>>(Promise.resolve());

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const begin = useCallback((nextScope: string) => {
    hydrated.current = false;
    scope.current = nextScope;
    return ++generation.current;
  }, []);

  const isCurrent = useCallback((epoch: number) => epoch === generation.current, []);

  const markHydrated = useCallback(() => { hydrated.current = true; }, []);

  const schedule = useCallback((snapshot: () => RemoteCacheSnapshot) => {
    const destination = scope.current;
    if (!hydrated.current || !destination) return;
    const epoch = generation.current;
    cancel();
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (!hydrated.current || !isCurrent(epoch)) return;
      const current = snapshot();
      writes.current = writes.current.catch(() => undefined).then(async () => {
        if (hydrated.current && isCurrent(epoch)) await saveRemoteCache(destination, current);
      });
    }, 250);
    return cancel;
  }, [cancel, isCurrent]);

  const flush = useCallback(async () => {
    cancel();
    hydrated.current = false;
    generation.current++;
    await writes.current.catch(() => undefined);
  }, [cancel]);

  return { begin, isCurrent, markHydrated, schedule, flush };
}
