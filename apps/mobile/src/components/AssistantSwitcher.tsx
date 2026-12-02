import type { Assistant } from '../types/protocol';

export type AssistantPage = Assistant | 'copilot';
const assistants = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot']] as const;

export function AssistantSwitcher({ assistant, onChange }: { assistant: AssistantPage; onChange: (page: AssistantPage) => void }) {
  return <div className="thread-provider-bar">
    <div className="segmented-controls assistant-switcher" role="group" aria-label="选择助手"
      data-selected={assistants.findIndex(([key]) => key === assistant)}>
      {assistants.map(([key, label]) => <button type="button" key={key} aria-pressed={assistant === key}
        onClick={() => { if (key !== assistant) onChange(key); }}>{label}</button>)}
    </div>
  </div>;
}
