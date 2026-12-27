import { useEffect, useState } from 'react';
import { readRouteHistory, recordRoute, routeSample, saveRouteHistory, type RoutePoint } from '../lib/sessionTools';
import type { ConnectionStats } from '../lib/reconnectPolicy';

export function useRouteJournal(scope: string, ready: boolean, name: string, connected: boolean, stats: ConnectionStats) {
  const [journal, setJournal] = useState<{ scope: string; rows: RoutePoint[] }>({ scope: '', rows: [] });
  useEffect(() => {
    if (!ready || !scope) { setJournal({ scope: '', rows: [] }); return; }
    const sample = routeSample(stats, connected, name);
    setJournal(previous => {
      const rows = previous.scope === scope ? previous.rows : readRouteHistory(scope);
      // A cold start or opening settings is not proof that the connection dropped.
      if (!connected && !sample.note) return previous.scope === scope ? previous : { scope, rows };
      const next = recordRoute(rows, sample);
      return previous.scope === scope && previous.rows === next ? previous : { scope, rows: next };
    });
  }, [ready, scope, name, connected, stats]);
  useEffect(() => {
    if (journal.scope && journal.scope === scope && journal.rows.length > 0) saveRouteHistory(scope, journal.rows);
  }, [scope, journal]);
  return journal.scope === scope ? journal.rows : [];
}
