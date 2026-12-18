import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Assistant } from '../types/protocol';

export type AssistantPage = Assistant | 'copilot';
// Copilot has its own screen. Carry the current slider position across that remount.
export const AssistantSwitchOrigin = createContext<RefObject<string | null> | null>(null);
const assistants = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot']] as const;

export function AssistantSwitcher({ assistant, onChange }: { assistant: AssistantPage; onChange: (page: AssistantPage) => void }) {
  const origin = useContext(AssistantSwitchOrigin);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node || !origin?.current) return;
    node.dataset.switching = 'true';
    node.style.setProperty('--slider-start', origin.current);
    origin.current = null;
    // Commit the initial transform before restoring the normal CSS transition.
    void getComputedStyle(node, '::before').transform;
    node.style.removeProperty('--slider-start');
  }, [origin]);

  return <div className="thread-provider-bar">
    <div ref={bar} className="segmented-controls assistant-switcher" role="group" aria-label="选择助手"
      data-selected={assistants.findIndex(([key]) => key === assistant)}>
      {assistants.map(([key, label]) => <button type="button" key={key} aria-pressed={assistant === key}
        onClick={() => {
          if (key === assistant) return;
          if (origin && bar.current && (key === 'copilot' || assistant === 'copilot')) {
            origin.current = getComputedStyle(bar.current, '::before').transform;
          }
          onChange(key);
        }}>{label}</button>)}
    </div>
  </div>;
}
