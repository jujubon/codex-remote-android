import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Assistant } from '../types/protocol';
import { chatMotionEnabled } from './chatMotion';

export type AssistantPage = Assistant | 'copilot';
// Copilot has its own screen. Carry the current slider position across that remount.
export const AssistantSwitchOrigin = createContext<RefObject<string | null> | null>(null);
const assistants = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot']] as const;

export function AssistantSwitcher({ assistant, onChange }: { assistant: AssistantPage; onChange: (page: AssistantPage) => void }) {
  const origin = useContext(AssistantSwitchOrigin);
  const bar = useRef<HTMLDivElement>(null);
  const previous = useRef(assistant);
  useLayoutEffect(() => {
    const node = bar.current;
    const prior = previous.current;
    previous.current = assistant;
    const start = origin?.current;
    if (origin) origin.current = null;
    if (!node || (!start && prior === assistant) || !chatMotionEnabled()) return;
    if (start) {
      node.dataset.switching = 'true';
      node.style.setProperty('--slider-start', start);
      // Commit the initial transform before restoring the normal CSS transition.
      void getComputedStyle(node, '::before').transform;
      node.style.removeProperty('--slider-start');
    }
    const screen = node.closest<HTMLElement>('.thread-screen');
    if (!screen) return;
    const forward = start ? assistant === 'copilot' : assistants.findIndex(([key]) => key === assistant) > assistants.findIndex(([key]) => key === prior);
    const targets = screen.querySelectorAll<HTMLElement>(':scope > .thread-browser, :scope > .thread-list');
    targets.forEach(target => { target.dataset.assistantShift = forward ? 'next' : 'previous'; });
    return () => {
      targets.forEach(target => { delete target.dataset.assistantShift; });
      delete node.dataset.switching;
    };
  }, [origin, assistant]);

  return <div className="thread-provider-bar">
    <div ref={bar} className="segmented-controls assistant-switcher" role="group" aria-label="选择助手"
      data-selected={assistants.findIndex(([key]) => key === assistant)}>
      {assistants.map(([key, label]) => <button type="button" key={key} aria-pressed={assistant === key}
        onClick={() => {
          if (key === assistant) return;
          if (origin && bar.current && chatMotionEnabled() && (key === 'copilot' || assistant === 'copilot')) {
            origin.current = getComputedStyle(bar.current, '::before').transform;
          }
          onChange(key);
        }}>{label}</button>)}
    </div>
  </div>;
}
