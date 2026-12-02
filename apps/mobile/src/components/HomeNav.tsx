import type { CSSProperties } from 'react';
import type { AssistantPage } from './AssistantSwitcher';
import { ChatIcon, DumbbellIcon, HomeIcon, MonitorIcon } from './Icons';

export type HomePage = AssistantPage | 'workbench' | 'computer' | 'mail' | 'todos' | 'training' | 'notes';
type HomeTab = 'workbench' | 'assistant' | 'training' | 'computer';

const homeTabs = [
  { page: 'workbench', label: '工作台', Icon: HomeIcon },
  { page: 'assistant', label: '助手', Icon: ChatIcon },
  { page: 'training', label: '健身', Icon: DumbbellIcon },
  { page: 'computer', label: '电脑', Icon: MonitorIcon },
] as const;

export function HomeNav({ page, onNavigate }: { page: HomePage; onNavigate: (tab: HomeTab) => void }) {
  const active = page === 'codex' || page === 'antigravity' || page === 'copilot' ? 'assistant'
    : page === 'mail' || page === 'todos' || page === 'notes' ? 'workbench' : page;
  return <nav className="home-nav" aria-label="主导航"
    style={{ '--nav-index': homeTabs.findIndex(tab => tab.page === active), '--nav-count': homeTabs.length } as CSSProperties}>
    {homeTabs.map(({ page: target, label, Icon }) => (
      <button key={target} type="button" aria-current={active === target ? 'page' : undefined} onClick={() => onNavigate(target)}>
        <Icon aria-hidden="true" /> <span>{label}</span>
      </button>
    ))}
  </nav>;
}
