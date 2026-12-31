import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentProps } from 'react';
import { expect, test } from 'vitest';
import { ConversationScreen } from '../src/components/ConversationScreen';

function render(props: Partial<ComponentProps<typeof ConversationScreen>>) {
  const noop = () => {};
  return renderToStaticMarkup(<ConversationScreen
    draftKey="demo" messageScope="demo" phase="connected" phaseDetail="" running={false} canInterrupt={false} canSteer={false}
    thread={{ id: 'one', title: '测试', preview: '', cwd: 'demo', state: 'idle', unread: 0, updatedAt: 1,
      modelProvider: '', parentThreadId: null, agentNickname: null, agentRole: null, source: null }}
    messages={[]} subagents={[]} approvals={[]} compaction={null} promptQueue={[]} gitDiff={null} accountPanel={null} notice={null}
    selectedAgentId={null} historyHasMore={false} historyLoading models={[]} skills={[]} modelPending={false} selectedModel=""
    selectedEffort="" selectedPermissionMode="auto" permissionModeStatus="" questionOutcomes={new Map()}
    antigravityModels={{ options: [], loading: false, error: undefined, refresh: async () => {} }}
    onAnswerQuestions={noop} onClearInboxFile={noop} loadInboxPreview={async () => new Blob()} onRefreshUsage={noop}
    onSelectAgent={noop} onBack={noop} onLoadOlderHistory={() => false} onReconnect={noop} onSend={() => false}
    onCancelQueuedPrompt={noop} onPromoteQueuedPrompt={noop} onResumePromptQueue={noop} onRefreshGitDiff={noop}
    onInterrupt={noop} onSelectModel={noop} onSelectEffort={noop} onSelectPermissionMode={async () => false}
    onResolveApproval={noop} onDismissCompaction={noop} onOpenThread={noop} onDiscardLocalMessage={noop} {...props} />);
}

test('a first read neither claims an empty conversation nor inserts a previous-page button', () => {
  const loading = render({});
  expect(loading).toContain('正在读取对话');
  expect(loading).not.toMatch(/开始对话|暂无对话记录|history-load-button/);
  expect(render({ historyLoading: false })).toContain('开始对话');
  expect(render({ historyLoading: false, readOnly: true })).toContain('暂无对话记录');
});

test('cached messages remain visible while refreshing and only an actual earlier page has a loading control', () => {
  const messages = [{ id: 'reply', threadId: 'one', role: 'assistant' as const, content: '已有回复', createdAt: 1, status: 'complete' as const }];
  const refreshing = render({ messages });
  expect(refreshing).toContain('已有回复');
  expect(refreshing).not.toMatch(/正在读取对话|开始对话|history-load-button/);
  expect(render({ messages, historyHasMore: true })).toContain('正在载入更早记录');
});
