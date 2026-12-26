import { useLayoutEffect, useMemo } from 'react';
import type { AssistantPage } from './AssistantSwitcher';
import { anchoredScroll, cardClip, conversationCardKey, taskScrollContainer, visibleBounds, type Bounds, type CardList } from '../lib/conversationCard';
import './conversation-transition.css';

type Origin = {
  list: CardList; key: string; rect: Bounds; offset: number; scroll: number; account?: string;
  phase: 'opening' | 'inside' | 'back'; at: number; animate: boolean; interruptedClip?: string;
};
const full = 'inset(0px 0px 0px 0px round 0px)';
const easing = 'cubic-bezier(.23, 1, .32, 1)';

function motionAllowed() {
  const { motion, keyNavigation } = document.documentElement.dataset;
  return motion !== 'off' && keyNavigation === undefined && !document.hidden &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function findList(list: CardList, key: string) {
  const root = document.querySelector<HTMLElement>(list === 'tasks' ? 'dialog.task-center[open]' : '.dock-screen');
  const pane = root?.querySelector<HTMLElement>(list === 'tasks' ? '.hub-scroll' : '.dock-scroll');
  if (!root || !pane) return;
  const scroll = list === 'tasks' ? taskScrollContainer(pane) : pane;
  const match = pane.querySelector<HTMLElement>(`[data-conversation-card="${key}"]`);
  const card = match?.closest('[inert]') ? undefined : match?.closest<HTMLElement>('.task-card') || match;
  return { root, scroll, card };
}

// Store geometry only. Navigation, subscriptions and focus are never delayed
// by the animation; no browser view snapshots or cloned chat DOM are used.
class CardJourney {
  private origin?: Origin;
  private cancelMotion?: () => void;
  private stopWaiting?: () => void;

  reset() {
    this.origin = undefined;
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.cancelMotion?.();
  }

  capture(list: CardList, assistant: AssistantPage, id: string, account?: string) {
    this.reset();
    const key = conversationCardKey(assistant, id);
    const source = findList(list, key);
    if (!source?.card) return;
    const viewport = source.scroll.getBoundingClientRect();
    const bounds = source.card.getBoundingClientRect();
    const rect = visibleBounds(bounds, viewport);
    if (!rect) return;
    this.origin = { list, key, account, rect, offset: bounds.top - viewport.top, scroll: source.scroll.scrollTop,
      phase: 'opening', at: performance.now(), animate: motionAllowed() };
  }

  enter(key: string) {
    const origin = this.origin;
    if (origin?.phase !== 'opening' || origin.key !== key) return;
    origin.phase = 'inside';
    const screen = document.querySelector<HTMLElement>('.conversation-screen');
    if (!screen || !origin.animate || !motionAllowed()) return;
    screen.dataset.cardArrival = '';
    // A lazy bundle may already have displayed the loading placeholder.
    if (performance.now() - origin.at > 360) return;
    const clipPath = cardClip(origin.rect, screen.getBoundingClientRect());
    if (clipPath) this.play(screen, [{ clipPath, opacity: .68 }, { clipPath: full, opacity: 1 }], 255);
  }

  back(assistant: AssistantPage, id?: string | null) {
    const origin = this.origin;
    if (!origin || !id || origin.key !== conversationCardKey(assistant, id)) { this.reset(); return; }
    const screen = document.querySelector<HTMLElement>('.conversation-screen');
    if (screen && this.cancelMotion) origin.interruptedClip = getComputedStyle(screen).clipPath;
    this.cancelMotion?.();
    origin.phase = 'back';
    origin.at = performance.now();
    origin.animate &&= !!screen && motionAllowed();
  }

  restore(list: CardList, account?: string, awaitingAccount?: boolean) {
    const origin = this.origin;
    if (origin?.phase !== 'back' || origin.list !== list) return;
    const destination = findList(list, origin.key);
    if (!destination) return;
    const { root, scroll, card } = destination;
    root.dataset.cardReturn = '';
    const deck = root.querySelector<HTMLElement>('.task-deck');
    if (deck) deck.dataset.cardReturn = '';
    // Copilot temporarily hides its rows while it verifies the account. Do
    // not restore into another login or jump after the user starts scrolling.
    if (origin.account !== undefined && awaitingAccount) {
      if (!this.stopWaiting) this.stopWaiting = onInteraction(() => this.reset(), 4500);
      return;
    }
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.origin = undefined;
    if (origin.account !== undefined && (!account || account !== origin.account)) return;
    if (!card) { scroll.scrollTop = origin.scroll; return; }
    const viewport = scroll.getBoundingClientRect();
    const y = card.getBoundingClientRect().top - viewport.top;
    scroll.scrollTop = anchoredScroll(scroll.scrollTop, y, origin.offset, scroll.scrollHeight - scroll.clientHeight);
    if (!origin.animate || !motionAllowed() || performance.now() - origin.at > 240) return;
    const rect = visibleBounds(card.getBoundingClientRect(), viewport);
    if (!rect) return;
    const host = list === 'tasks' ? root : root.closest<HTMLElement>('.home-shell') || root;
    const box = host.getBoundingClientRect();
    const clipPath = cardClip(rect, box);
    if (!clipPath) return;
    // A content-free surface folds back to the live cell. It never retains
    // messages, takes focus, or receives input, even inside the modal top layer.
    const veil = document.createElement('div');
    veil.className = 'conversation-return-surface';
    veil.setAttribute('aria-hidden', 'true');
    Object.assign(veil.style, { top: box.top + 'px', left: box.left + 'px', width: box.width + 'px', height: box.height + 'px' });
    (list === 'tasks' ? root : document.body).append(veil);
    const initial = origin.interruptedClip?.startsWith('inset(') ? origin.interruptedClip : full;
    this.play(veil, [{ clipPath: initial, opacity: .9 }, { clipPath, opacity: .55, offset: .8 },
      { clipPath, opacity: 0 }], 220, () => veil.remove());
  }

  private play(element: HTMLElement, frames: Keyframe[], duration: number, cleanup?: () => void) {
    this.cancelMotion?.();
    if (!element.animate) { cleanup?.(); return; }
    let animation: Animation;
    try { animation = element.animate(frames, { duration, easing, fill: 'both' }); }
    catch { cleanup?.(); return; }
    const finish = () => {
      if (this.cancelMotion !== finish) return;
      this.cancelMotion = undefined;
      remove();
      animation.cancel();
      cleanup?.();
    };
    const remove = onInteraction(finish, duration + 100, !cleanup);
    this.cancelMotion = finish;
    void animation.finished.then(finish, finish);
  }
}

function onInteraction(cancel: () => void, timeout: number, entering = false) {
  const interrupt = (event: Event) => {
    if (entering && event.target instanceof Element && event.target.closest('.back-button')) return;
    cancel();
  };
  const events = ['pointerdown', 'wheel', 'keydown', 'visibilitychange'];
  for (const type of events) document.addEventListener(type, interrupt, { capture: true, passive: true });
  window.addEventListener('resize', interrupt);
  const timer = window.setTimeout(cancel, timeout);
  return () => {
    for (const type of events) document.removeEventListener(type, interrupt, true);
    window.removeEventListener('resize', interrupt);
    window.clearTimeout(timer);
  };
}

export function useConversationTransition(scope: string) {
  const journey = useMemo(() => new CardJourney(), [scope]);
  useLayoutEffect(() => () => journey.reset(), [journey]);
  return journey;
}

// Mounted inside the matching Suspense boundary, after the actual screen
// has restored its own scroll position. Loading fallbacks never consume it.
export function CardArrival({ journey, thread, list, account, awaitingAccount }: {
  journey: CardJourney; thread?: string; list?: CardList; account?: string; awaitingAccount?: boolean;
}) {
  useLayoutEffect(() => {
    if (thread) journey.enter(thread);
    else if (list) journey.restore(list, account, awaitingAccount);
  }, [journey, thread, list, account, awaitingAccount]);
  return null;
}
