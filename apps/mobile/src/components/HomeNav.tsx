import type { CSSProperties } from 'react';
import type { Assistant } from '../types/protocol';
import { ChatIcon, DumbbellIcon, FolderIcon, MailIcon, MonitorIcon } from './Icons';

export type HomePage = Assistant | 'computer' | 'mail' | 'training';

const homeTabs = [
  { page: 'codex', label: 'Codex', Icon: FolderIcon },
  { page: 'antigravity', label: 'Antigravity', Icon: ChatIcon },
  { page: 'mail', label: '邮件', Icon: MailIcon },
  { page: 'training', label: '训练', Icon: DumbbellIcon },
  { page: 'computer', label: '电脑', Icon: MonitorIcon },
] as const;

export function HomeNav({ page, onNavigate, mailAllowed = true }: { page: HomePage; onNavigate: (page: HomePage) => void; mailAllowed?: boolean }) {
  const tabs = mailAllowed ? homeTabs : homeTabs.filter(tab => tab.page !== 'mail');
  return <nav className="home-nav" aria-label="主导航"
    style={{ '--nav-index': tabs.findIndex(tab => tab.page === page), '--nav-count': tabs.length } as CSSProperties}>
    {tabs.map(({ page: target, label, Icon }) => (
      <button key={target} type="button" aria-current={page === target ? 'page' : undefined} onClick={() => onNavigate(target)}>
        <Icon aria-hidden="true" /> <span>{label}</span>
      </button>
    ))}
  </nav>;
}
