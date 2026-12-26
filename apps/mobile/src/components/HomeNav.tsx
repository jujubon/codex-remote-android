import type { CSSProperties } from 'react';
import type { AssistantPage } from './AssistantSwitcher';
import { ChatIcon, DumbbellIcon, HomeIcon, MonitorIcon, MailIcon, ClipboardIcon, EditIcon } from './Icons';
import { availableTab, useAppearance, type ThirdTab } from '../lib/appearance';
import './home-nav-motion.css';

export type HomePage = AssistantPage | 'workbench' | 'computer' | 'mail' | 'todos' | 'training' | 'notes';
type HomeTab = 'workbench' | 'assistant' | ThirdTab | 'computer';

const thirdTabs = {
  tasks: { label: '任务', Icon: ClipboardIcon },
  training: { label: '健身', Icon: DumbbellIcon },
  todos: { label: '待办', Icon: ClipboardIcon },
  notes: { label: '备忘录', Icon: EditIcon },
  mail: { label: '邮件', Icon: MailIcon },
} as const;

export function HomeNav({ page, onNavigate, canMail = true, canNotes = true }: {
  page: HomePage; onNavigate: (tab: HomeTab) => void; canMail?: boolean; canNotes?: boolean;
}) {
  const settings = useAppearance();
  const third = availableTab(settings.third, canMail, canNotes);
  const homeTabs = [
    { page: 'workbench', label: '工作台', Icon: HomeIcon },
    { page: 'assistant', label: '助手', Icon: ChatIcon },
    { page: third, ...thirdTabs[third] },
    { page: 'computer', label: '电脑', Icon: MonitorIcon },
  ] as const;
  const active = page === 'codex' || page === 'antigravity' || page === 'copilot' ? 'assistant'
    : page === third || page === 'computer' ? page : 'workbench';
  return <nav className="home-nav" aria-label="主导航"
    style={{ '--nav-index': homeTabs.findIndex(tab => tab.page === active), '--nav-count': homeTabs.length } as CSSProperties}>
    {homeTabs.map(({ page: target, label, Icon }) => (
      <button key={target} type="button" aria-current={active === target ? 'page' : undefined} onClick={() => onNavigate(target)}>
        <Icon aria-hidden="true" /> <span>{label}</span>
      </button>
    ))}
  </nav>;
}
