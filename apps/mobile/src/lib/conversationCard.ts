import type { AssistantPage } from '../components/AssistantSwitcher';
import { cacheScope } from './remoteCache';

/** Only use opaque, selector-safe keys in the DOM, never a title, account, or path. */
export function conversationCardKey(assistant: AssistantPage, id: string) {
  return assistant + '-' + cacheScope('card:' + assistant, id);
}

export type CardList = 'workbench' | 'tasks';
export type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

export function visibleBounds(card: Bounds, viewport: Bounds): Bounds | undefined {
  const left = Math.max(card.left, viewport.left);
  const right = Math.min(card.right, viewport.right);
  const top = Math.max(card.top, viewport.top);
  const bottom = Math.min(card.bottom, viewport.bottom);
  if (right - left >= 20 && bottom - top >= 12) return { left, top, right, bottom };
}

export function cardClip(card: Bounds, screen: Bounds) {
  const area = visibleBounds(card, screen);
  if (!area) return;
  const insets = [area.top - screen.top, screen.right - area.right, screen.bottom - area.bottom, area.left - screen.left];
  return 'inset(' + insets.map(n => Math.round(n) + 'px').join(' ') + ' round 15px)';
}

/** Keep the same card under the user's finger if live updates reordered the list. */
export function anchoredScroll(current: number, cardY: number, previousY: number, maximum: number) {
  return Math.max(0, Math.min(maximum, current + cardY - previousY));
}

export function taskScrollContainer(list: HTMLElement) {
  // The short landscape layout scrolls the header and filters with the rows.
  return list.parentElement && getComputedStyle(list).overflowY === 'visible' ? list.parentElement : list;
}
