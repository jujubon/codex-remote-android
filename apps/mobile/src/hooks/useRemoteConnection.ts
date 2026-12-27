import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import type { ConnectionStats } from '../lib/reconnectPolicy';
import { defaultNetwork } from '../lib/defaultNetwork';
import { RemoteSocket } from '../lib/RemoteSocket';
import type { ConnectionPhase } from '../types/protocol';

const lastConnectionKey = 'codex.remote.last-connected';
type SessionCallbacks = Pick<ConstructorParameters<typeof RemoteSocket>[0], 'onMessage' | 'onPhase' | 'onRemoteUnavailable'> & {
  onResume: (socket: RemoteSocket) => void;
  onAppActive: () => void;
};

export function useRemoteConnection(serverUrl: string | undefined) {
  const [routeStats, setRouteStats] = useState<ConnectionStats>({rtt:{}});
  const optimize = useCallback(() => socketRef.current?.optimize(), []);
  const socketRef = useRef<RemoteSocket | null>(null);
  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [phaseDetail, setPhaseDetail] = useState('');
  const [connectionUrl, setConnectionUrl] = useState('');
  const [usingEmqx, setUsingEmqx] = useState(false);
  const [lastConnectedAt, setLastConnectedAt] = useState<number>();

  useEffect(() => {
    let last: number | undefined;
    try {
      const previous = JSON.parse(localStorage.getItem(lastConnectionKey) ?? 'null');
      if (previous?.url === serverUrl && Number.isFinite(previous?.connectedAt)) last = previous.connectedAt;
    } catch { /* Connection history is optional. */ }
    setLastConnectedAt(last);
  }, [serverUrl]);

  const openSession = useCallback((config: RemoteConfig, callbacks: SessionCallbacks) => {
    let closed = false;
    setRouteStats({ rtt: {} });
    let networkListener: PluginListenerHandle | undefined;
    let appListener: PluginListenerHandle | undefined;
    const socket = new RemoteSocket({
      serverUrl: config.serverUrl,
      localUrl: config.localUrl,
      backupUrl: config.backupUrl,
      emqxHost: config.emqxHost,
      routeMode: config.routeMode,
      onStats: stats => { if (!closed) setRouteStats(stats); },
      onEmqx: setUsingEmqx,
      token: config.pairingToken,
      onRoute: url => {
        setConnectionUrl(url);
        const connectedAt = Date.now();
        setLastConnectedAt(connectedAt);
        try { localStorage.setItem(lastConnectionKey, JSON.stringify({ url: config.serverUrl, connectedAt })); }
        catch { /* Last connection is also available for this session. */ }
      },
      onMessage: callbacks.onMessage,
      onRemoteUnavailable: callbacks.onRemoteUnavailable,
      onResume: () => callbacks.onResume(socket),
      onPhase: (nextPhase, detail) => {
        if (closed) return;
        setPhase(nextPhase);
        setPhaseDetail(detail ?? '');
        callbacks.onPhase(nextPhase, detail);
      },
    });
    socketRef.current = socket;
    const remove = (handle?: PluginListenerHandle) => { void handle?.remove().catch(() => undefined); };

    void (async () => {
      if (Capacitor.isPluginAvailable('DefaultNetwork')) {
        try {
          let receivedUpdate = false;
          networkListener = await defaultNetwork.addListener('changed', network => {
            receivedUpdate = true;
            if (!closed) socket.networkChanged(network);
          });
          if (closed) { remove(networkListener); return; }
          const network = await defaultNetwork.getCurrent();
          if (!closed && !receivedUpdate) socket.networkChanged(network);
        } catch { /* Browser connectivity events remain available. */ }
      }
      if (closed) return;
      socket.connect();

      try {
        appListener = await CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (closed) return;
          if (isActive) {
            socket.resume();
            callbacks.onAppActive();
          } else socket.suspend();
        });
        if (closed) remove(appListener);
      } catch { /* A WebSocket connection can run without native app events. */ }
    })();

    return () => {
      socket.disconnect();
      closed = true;
      if (socketRef.current === socket) socketRef.current = null;
      remove(networkListener);
      remove(appListener);
    };
  }, []);

  const reconnect = useCallback(() => socketRef.current?.retry(), []);
  return { socketRef, phase, setPhase, phaseDetail, setPhaseDetail,
    connectionUrl: phase === 'connected' ? connectionUrl : '', usingEmqx: phase === 'connected' && usingEmqx,
    lastConnectedAt, openSession, reconnect, routeStats, optimize };
}
