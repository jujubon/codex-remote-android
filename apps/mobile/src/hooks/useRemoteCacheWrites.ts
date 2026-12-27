import { useCallback, useRef } from 'react';
import { saveRemoteCache, type RemoteCacheSnapshot } from '../lib/remoteCache';

export function useRemoteCacheWrites() {
  const scope = useRef<string | undefined>(undefined);
  const hydrated = useRef(false);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const firstChange = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const lastProjects = useRef<RemoteCacheSnapshot['desktopProjectMap']>(undefined);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const begin = useCallback((nextScope: string) => {
    hydrated.current = false;
    firstChange.current = 0;
    scope.current = nextScope;
    return ++generation.current;
  }, []);

  const isCurrent = useCallback((epoch: number) => epoch === generation.current, []);

  const markHydrated = useCallback((projects?: RemoteCacheSnapshot['desktopProjectMap']) => {
    lastProjects.current = projects;
    hydrated.current = true;
  }, []);

  const schedule = useCallback((snapshot: RemoteCacheSnapshot) => {
    const destination = scope.current;
    if (!hydrated.current || !destination) return;
    const epoch = generation.current;
    cancel();
    firstChange.current ||= Date.now();
    const write = () => {
      firstChange.current = 0;
      timer.current = undefined;
      if (!hydrated.current || !isCurrent(epoch)) return;
      writes.current = writes.current.catch(() => undefined).then(async () => {
        if (hydrated.current && isCurrent(epoch)) await saveRemoteCache(destination, snapshot);
      });
    };
    // Do not let frequent streaming updates continually postpone a new catalog.
    // Save it with the threads and cursor from the same render.
    if (snapshot.desktopProjectMap !== lastProjects.current) {
      lastProjects.current = snapshot.desktopProjectMap;
      write();
    } else timer.current = window.setTimeout(write, Math.max(0, Math.min(350, firstChange.current + 4500 - Date.now())));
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
