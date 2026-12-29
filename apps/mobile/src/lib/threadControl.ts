import type { RemoteThread } from '../types/protocol';

export function sharedControlFor(thread: Pick<RemoteThread, 'sharedTurnId' | 'sharedDetached'> | undefined, turnId?: string | null) {
  if (!turnId || thread?.sharedTurnId !== turnId) return undefined;
  return thread.sharedDetached ? 'stopOnly' : 'shared';
}
