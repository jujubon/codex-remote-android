import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { RemoteMessage } from '../types/protocol';
import './chat-motion.css';

export function chatMotionEnabled() {
  return typeof document !== 'undefined' && document.documentElement.dataset.motion !== 'off'
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// No message text, snapshots, timers or control state cross the composer/list boundary.
export interface SendOrigin { x: number; y: number; time: number; target?: string }

export function composerOrigin(stream: HTMLElement | null): SendOrigin | undefined {
  if (!stream || !chatMotionEnabled()) return;
  const input = stream.closest('.conversation-screen')?.querySelector('.composer-input')?.getBoundingClientRect();
  if (input?.width && input.height) return { x: input.right, y: input.top + input.height / 2, time: Date.now() };
}

type Arrival = { id: string; turn?: string; at?: number; copilot?: boolean; kind: 'outgoing' | 'reply' | 'other' };

export function chatTail(message?: RemoteMessage): Arrival | undefined {
  if (!message) return;
  const { id, role, timestampSource, status, turnId, content } = message;
  const local = role === 'user' && id.startsWith('local_') && timestampSource === 'live' && !message.asyncAnswerIds
    && status !== 'failed' && message.deliveryState !== 'unconfirmed';
  const live = role === 'assistant' && (timestampSource === 'live' || timestampSource === 'observed')
    && !!content && status !== 'failed' && message.assistantPhase !== 'commentary';
  return { id, turn: turnId, at: message.createdAt, kind: local ? 'outgoing' : live ? 'reply' : 'other' };
}

export function copilotTail(turn?: { id: string; response: string; state: string }): Arrival | undefined {
  if (!turn) return;
  if (!turn.response) return { id: 'user:' + turn.id, turn: turn.id, kind: 'outgoing' };
  return { id: 'assistant:' + turn.id, turn: turn.id, copilot: true,
    kind: turn.state === 'running' || turn.state === 'completed' ? 'reply' : 'other' };
}

export function bubbleOffset(origin: SendOrigin, rect: Pick<DOMRect, 'right' | 'bottom'>) {
  // Cap travel for terse exchanges, tall attachments and keyboard resizes.
  return { x: Math.min(0, Math.max(-22, (origin.x - rect.right) * .45)), y: Math.max(5, Math.min(24, (origin.y - rect.bottom) * .4)) };
}

export function arrivalKind(current: Arrival | undefined, previous: Arrival | undefined,
  origin: SendOrigin | undefined, lastReply: string | undefined, now: number) {
  if (!current || (current.id === previous?.id && previous.kind === current.kind)) return;
  if (current.at !== undefined && Math.abs(now - current.at) > 3000) return;
  if (current.kind === 'outgoing' && origin && now - origin.time <= (origin.target ? 12000 : 1800)
    && (origin.target ? current.id === origin.target : current.id.startsWith('local_') && (current.at ?? 0) >= origin.time)) return 'outgoing';
  if (current.kind !== 'reply' || !previous || lastReply === (current.turn || current.id)) return;
  // Copilot history and polling use the same format. Only animate the first answer
  // after a previously displayed user turn, never a whole page loaded at once.
  if (current.copilot && previous.id !== 'user:' + current.turn) return;
  return 'reply';
}

export function useChatArrival(stream: RefObject<HTMLElement | null>, follow: RefObject<boolean>,
  scope: string, tail: Arrival | undefined, paused: boolean) {
  const origin = useRef<SendOrigin | undefined>(undefined);
  const previous = useRef<{ scope: string; tail?: Arrival; reply?: string }>(undefined);
  useLayoutEffect(() => {
    const last = previous.current?.scope === scope ? previous.current : undefined;
    if (!last && !origin.current?.target) origin.current = undefined;
    const start = origin.current;
    const kind = arrivalKind(tail, last?.tail, start, last?.reply, Date.now());
    previous.current = { scope, tail, reply: tail?.kind === 'reply' ? tail.turn || tail.id : last?.reply };
    if (kind === 'outgoing') origin.current = undefined;
    const node = stream.current;
    if (!kind || paused || !follow.current || !node || document.hidden || !chatMotionEnabled()) return;
    const row = Array.from(node.querySelectorAll<HTMLElement>('.message-row[data-message-id]'))
      .find(el => el.dataset.messageId === tail?.id);
    const bubble = row?.querySelector<HTMLElement>('.message-bubble');
    if (!bubble?.animate || row?.matches('.is-failed, .is-progress, .is-subagent, [data-located]')) return;
    const outgoing = kind === 'outgoing' && start;
    let offset = { x: 0, y: 7 };
    if (outgoing) {
      const rect = bubble.getBoundingClientRect();
      const followingScroll = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
      offset = bubbleOffset(outgoing, { right: rect.right, bottom: rect.bottom - followingScroll });
    }
    bubble.animate([
      { translate: offset.x + 'px ' + offset.y + 'px', scale: outgoing ? '.955' : '1', opacity: outgoing ? .55 : .35 },
      { translate: '0 0', scale: '1', opacity: 1 },
    ], { duration: outgoing ? 245 : 200, easing: 'cubic-bezier(.18,.75,.25,1)' });
  });
  return origin;
}

export function useMenuSource(container: RefObject<HTMLElement | null>, id: string | undefined, type: 'thread' | 'message') {
  useLayoutEffect(() => {
    if (!id || !container.current) return;
    const selector = type === 'thread' ? '[data-thread-menu]' : '.message-row[data-message-id]';
    const matching = Array.from(container.current.querySelectorAll<HTMLElement>(selector))
      .find(row => (type === 'thread' ? row.dataset.threadMenu : row.dataset.messageId) === id);
    const source = type === 'thread' ? matching?.closest<HTMLElement>('.thread-card') : matching;
    if (!source) return;
    source.dataset.menuSource = 'true';
    return () => { delete source.dataset.menuSource; };
  }, [container, type, id]);
}
