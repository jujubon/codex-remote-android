import { describe, expect, it } from 'vitest';
import { agentStatePresentation, conversationEntryWindow, DEFAULT_RENDERED_ENTRY_LIMIT, groupConversationMessages, processLabel, resolveConversationEntryAgentNames, subagentsFromMessages, visibleConversationContentKey, withCompletedCompaction } from '../src/components/ConversationScreen';
import { normalizeThreadPayload, orderConversationTurns } from '../src/hooks/useRemote';
import { latestReasoning } from '../src/components/ConversationContextPanel';
import type { RemoteMessage, RemoteThread } from '../src/types/protocol';

function collab(detail: Record<string, unknown>): RemoteMessage {
  return {
    id: 'collab',
    threadId: 'parent',
    role: 'tool',
    content: 'activity',
    createdAt: 1,
    status: 'complete',
    itemType: 'collabAgentToolCall',
    detail,
  };
}

describe('Subagent presentation', () => {
  it('does not downgrade interrupted to generic complete receiver state', () => {
    expect(subagentsFromMessages([collab({
      agentsStates: { child: { status: 'interrupted', nickname: 'Worker' } },
      receiverThreadIds: ['child'],
    })])).toEqual([{ id: 'child', label: 'Worker', state: 'interrupted' }]);
  });


  it('recovers Subagent ids from compact cached collaboration text', () => {
    const cached = collab({});
    cached.content = 'Agent: 019f99bb-d520-7431-83cc-6636fdcf61b3\n019f99bb-d520-7431-83cc-6636fdcf61b3: running';
    cached.detail = undefined;
    expect(subagentsFromMessages([cached])).toEqual([{
      id: '019f99bb-d520-7431-83cc-6636fdcf61b3',
      label: '019f99bb',
      state: 'running',
    }]);
  });

  it('recovers a bare Subagent id only from cached subagentActivity text', () => {
    const cached = collab({});
    cached.itemType = 'subagentActivity';
    cached.toolName = 'Subagent 活动';
    cached.content = 'started\n019f99bb-d520-7431-83cc-6636fdcf61b3\n/agent/path';
    cached.detail = undefined;
    expect(subagentsFromMessages([cached])).toEqual([{
      id: '019f99bb-d520-7431-83cc-6636fdcf61b3',
      label: '019f99bb',
      state: 'unknown',
    }]);
    const prompt = { ...cached, itemType: 'collabAgentToolCall', toolName: 'Subagent · spawnAgent' };
    expect(subagentsFromMessages([prompt])).toEqual([]);
  });

  it('reads wait-agent names from structured receiverThreads and ignores UUID examples in the report body', () => {
    const targetId = '019f9c86-c712-7be1-8699-597617b734bb';
    const unrelatedId = '019f99bb-d520-7431-83cc-6636fdcf61b3';
    const wait = collab({
      receiverThreadIds: [targetId],
      receiverThreads: [{
        threadId: targetId,
        thread: {
          id: targetId,
          agentNickname: 'Singer',
          name: '审计 Android 通知无声音',
          status: { type: 'idle' },
        },
      }],
      agentsStates: { [targetId]: { status: 'completed' } },
    });
    wait.toolName = 'Subagent · wait';
    wait.content = `Agent: ${targetId}\n${targetId}: completed — 报告示例：\nAgent: ${unrelatedId}`;
    expect(subagentsFromMessages([wait])).toEqual([{
      id: targetId,
      label: 'Singer',
      state: 'completed',
    }]);
  });

  it('reads a wait-agent nickname from nested source metadata when the thread field has no direct nickname', () => {
    const targetId = '019f9c86-fc9e-7253-936d-43c5d01fbdba';
    const wait = collab({
      receiverThreads: [{
        threadId: targetId,
        thread: {
          id: targetId,
          source: { subAgent: { thread_spawn: { agent_nickname: 'Lorentz' } } },
          status: { type: 'active' },
        },
      }],
    });
    wait.toolName = 'Subagent · wait';
    expect(subagentsFromMessages([wait])).toEqual([{
      id: targetId,
      label: 'Lorentz',
      state: 'active',
    }]);
  });

  it('resolves opaque ids to live agent nicknames and hides unresolved identifiers', () => {
    const cached = collab({ receiverThreadIds: ['019f99bb-d520-7431-83cc-6636fdcf61b3'] });
    const rawEntries = groupConversationMessages([cached]);
    const thread: RemoteThread = {
      id: '019f99bb-d520-7431-83cc-6636fdcf61b3', title: 'Audit worker', preview: '', updatedAt: 1,
      state: 'running', unread: 0, cwd: '/tmp', modelProvider: '', parentThreadId: 'parent',
      agentNickname: 'Singer', agentRole: 'worker', source: null,
    };
    const resolved = resolveConversationEntryAgentNames(rawEntries, [thread]);
    expect(resolved[0]?.agentTargets).toEqual([{ id: thread.id, label: 'Singer', state: 'active' }]);
    expect(resolveConversationEntryAgentNames(rawEntries, [])[0]?.agentTargets).toEqual([]);
  });

  it('labels non-running states explicitly', () => {
    expect(agentStatePresentation('not_loaded').label).toBe('未载入');
    expect(agentStatePresentation('errored').label).toBe('失败');
    expect(agentStatePresentation('shutdown').label).toBe('已停止');
    expect(agentStatePresentation('waiting_approval').label).toBe('待审批');
  });
});


describe('Consecutive tool grouping', () => {
  const message = (id: string, role: RemoteMessage['role']): RemoteMessage => ({ id, threadId: 'thread', role, content: id, createdAt: 1, status: 'complete' });

  it('places the active status after a card reply even before the next event arrives', () => {
    const before = { ...message('before', 'tool'), turnId: 't' };
    const answer = { ...message('answer', 'user'), turnId: 't', asyncAnswerIds: ['card'] };
    for (const tail of [[], [{ ...before, id: 'after' }]]) {
      const entries = groupConversationMessages([before, answer, ...tail], 't');
      expect(entries.map(entry => entry.type === 'message' ? entry.message.id : processLabel(entry, 't')))
        .toEqual(['执行过程', 'answer', '执行中']);
    }
    expect(groupConversationMessages([before, answer])).toHaveLength(2);
  });

  it('folds only adjacent tools and keeps user/assistant boundaries', () => {
    const entries = groupConversationMessages([
      message('user', 'user'),
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
      message('assistant', 'assistant'),
      message('tool-3', 'tool'),
    ]);
    expect(entries.map((entry) => entry.type === 'message' ? entry.message.id : entry.messages.map((item) => item.id))).toEqual([
      'user', ['tool-1', 'tool-2'], 'assistant', 'tool-3',
    ]);
  });


  it('folds Subagent calls with adjacent tools while retaining direct agent targets', () => {
    const agent = message('agent', 'tool');
    agent.itemType = 'collabAgentToolCall';
    agent.toolName = 'Subagent · spawnAgent';
    agent.detail = {
      receiverThreadIds: ['child-thread'],
      agentsStates: { 'child-thread': { nickname: 'Worker', status: 'running' } },
    };
    const entries = groupConversationMessages([message('tool-1', 'tool'), agent, message('tool-2', 'tool')]);
    expect(entries.map((entry) => entry.type === 'message' ? entry.message.id : entry.messages.map((item) => item.id)))
      .toEqual([['tool-1', 'agent', 'tool-2']]);
    expect(entries[0]?.type === 'tool-group' ? entries[0].agentTargets : []).toEqual([
      { id: 'child-thread', label: 'Worker', state: 'running' },
    ]);
    expect(entries[0]?.type === 'tool-group' ? entries[0].agentTargetsByMessage.agent : []).toEqual([
      { id: 'child-thread', label: 'Worker', state: 'running' },
    ]);
    expect(entries[0]?.type === 'tool-group' ? entries[0].agentTargetsByMessage['tool-1'] : []).toEqual([]);
  });

  it('keeps a stable group identity while later tool calls join the same run', () => {
    const first = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
    ])[0];
    const later = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
      message('tool-3', 'tool'),
    ])[0];
    expect(first?.type).toBe('tool-group');
    expect(later?.type).toBe('tool-group');
    expect(first && first.type === 'tool-group' ? first.id : '').toBe('tools:tool-1');
    expect(later && later.type === 'tool-group' ? later.id : '').toBe('tools:tool-1');
  });

  it('does not report hidden updates inside a closed tool group as visible new content', () => {
    const before = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
    ]);
    const after = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
      message('tool-3', 'tool'),
    ]);
    expect(visibleConversationContentKey(before, new Set(), []))
      .toBe(visibleConversationContentKey(after, new Set(), []));
  });

  it('does report updates that are visible inside an expanded tool group', () => {
    const before = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
    ]);
    const after = groupConversationMessages([
      message('tool-1', 'tool'),
      message('tool-2', 'tool'),
      message('tool-3', 'tool'),
    ]);
    const expanded = new Set(['tools:tool-1']);
    expect(visibleConversationContentKey(before, expanded, []))
      .not.toBe(visibleConversationContentKey(after, expanded, []));
  });

});

describe('turn process disclosure', () => {
  const items = [
    { type: 'userMessage', id: 'user', content: [{ type: 'text', text: '请继续' }] },
    { type: 'agentMessage', id: 'progress', phase: 'commentary', text: '我继续核对安装包' },
    { type: 'commandExecution', id: 'tool', command: 'build' },
    { type: 'agentMessage', id: 'answer', phase: 'final_answer', text: '已发布' },
  ];
  const snapshot = (turn: Record<string, unknown> = {}) => normalizeThreadPayload({
    id: 'thread', turns: [{ id: 'turn', status: 'completed', items, ...turn }],
  }).messages;
  const layout = (messages: RemoteMessage[]) => groupConversationMessages(messages).map(entry =>
    entry.type === 'message' ? entry.message.id : entry.messages.map(item => item.id));
  const labels = (messages: RemoteMessage[], currentTurnId?: string) => groupConversationMessages(messages)
    .flatMap(entry => entry.type === 'process' ? [processLabel(entry, currentTurnId)] : []);

  it('folds commentary with its tools, retaining the same layout after caching without raw detail', () => {
    const messages = snapshot({ turnStartedAtMs: 1_700_000_000_000, finalAssistantStartedAtMs: 1_700_000_285_000, durationMs: 303_104 });
    expect(layout(messages.map(({ detail, ...message }) => message))).toEqual(['user', ['progress', 'tool'], 'answer']);
    expect(labels(messages)).toEqual(['用时 4 分钟 45 秒']);
    expect(labels(snapshot({ durationMs: 3_000 }))).toEqual(['用时 3 秒']);
    expect(labels(snapshot())).toEqual(['执行过程']);
    expect(labels(snapshot(), 'turn')).toEqual(['执行中']);
  });

  it('keeps the process identity when earlier tools arrive and uses the actual waiting state', () => {
    const initial = groupConversationMessages(snapshot()).find(entry => entry.type === 'process');
    const expandedHistory = groupConversationMessages(snapshot({ items: [items[0], { type: 'commandExecution', id: 'early', command: 'prepare' }, ...items.slice(1)] }))
      .find(entry => entry.type === 'process');
    expect(expandedHistory?.id).toBe(initial?.id);
    expect(processLabel(expandedHistory!, 'turn', 'waiting_approval')).toBe('等待审批');
    expect(processLabel(expandedHistory!, 'turn', 'waiting_input')).toBe('等待输入');
  });

  it('includes Desktop reasoning summaries and keeps them in order alongside progress and tools', () => {
    const reasoning = { id: 'reasoning', type: 'reasoning', summary: ['可见的思考梗概'] };
    expect(layout(snapshot({ items: [items[0], reasoning, ...items.slice(1)] })))
      .toEqual(['user', ['reasoning', 'progress', 'tool'], 'answer']);
  });

  it('keeps historical and cached context compaction in its original place inside the same process', () => {
    const compaction = { id: 'compact', type: 'contextCompaction' };
    const nextTool = { ...items[2], id: 'next-tool' };
    const messages = snapshot({
      durationMs: 559_000,
      items: [...items.slice(0, 3), compaction, nextTool, items[3]],
    }).map(({ detail, ...message }) => message);
    expect(layout(messages)).toEqual(['user', ['progress', 'tool', 'compact', 'next-tool'], 'answer']);
    expect(labels(messages)).toEqual(['用时 9 分钟 19 秒']);
  });

  it('shows a live completion in the same process and replaces it with the desktop item once synced', () => {
    const messages = snapshot().map((message, index) => ({ ...message, createdAt: index * 1000 }));
    const completed = { threadId: 'thread', turnId: 'turn', phase: 'succeeded' as const, startedAt: 1200, updatedAt: 1500 };
    const live = orderConversationTurns(withCompletedCompaction(messages, completed));
    expect(layout(live)).toEqual(['user', ['progress', 'compaction:1200', 'tool'], 'answer']);

    const canonical = snapshot({ items: [...items.slice(0, 2), { type: 'contextCompaction', id: 'compact' }, ...items.slice(2)] });
    const synced = withCompletedCompaction(canonical, completed);
    expect(layout(synced)).toEqual(['user', ['progress', 'compact', 'tool'], 'answer']);
    expect(synced.find(message => message.id === 'compact')?.content).toBe('上下文压缩完成');
  });

  it('keeps a compaction with no turn separate from the surrounding turns', () => {
    const completed = { threadId: 'thread', phase: 'succeeded' as const, startedAt: 1, updatedAt: 2 };
    expect(layout(withCompletedCompaction([], completed))).toEqual(['compaction:1']);
  });

  it('keeps failed commands in the same collapsed process with their original details', () => {
    const failures = [542, 1500, 237].map((durationMs, index) => ({
      type: 'commandExecution', id: `failed-${index}`, command: 'check build', status: 'failed', durationMs,
      aggregatedOutput: `Failure ${index}`,
    }));
    const messages = snapshot({
      durationMs: 731_000,
      items: [items[0], items[1], failures[0], items[2], ...failures.slice(1), items[3]],
    });
    expect(layout(messages)).toEqual(['user', ['progress', 'failed-0', 'tool', 'failed-1', 'failed-2'], 'answer']);
    expect(labels(messages)).toEqual(['用时 12 分钟 11 秒']);
    const process = groupConversationMessages(messages)[1];
    expect(process?.type === 'process' && process.messages.filter(item => item.status === 'failed'))
      .toEqual(failures.map(failure => expect.objectContaining({
        id: failure.id, durationMs: failure.durationMs, content: `$ check build\n${failure.aggregatedOutput}`,
      })));
  });

  it('keeps user follow-ups and unmarked replies in place and gives each turn its own timing', () => {
    const [, progress, tool, answer] = snapshot();
    const legacy = { ...answer!, id: 'legacy', assistantPhase: undefined };
    const followup = { ...snapshot()[0]!, id: 'followup' };
    const withFollowup = [
      progress!, legacy, tool!, followup,
      { ...tool!, id: 'after-followup' }, { ...answer!, turnDurationMs: 3_000 },
      { ...progress!, id: 'second-progress', turnId: 'another', turnDurationMs: 3_000 },
    ];
    expect(layout(withFollowup)).toEqual([
      ['progress'], 'legacy', ['tool'], 'followup', ['after-followup'], 'answer', ['second-progress'],
    ]);
    expect(labels(withFollowup)).toEqual(['执行过程', '执行过程', '用时 3 秒', '用时 3 秒']);
    expect(labels(withFollowup, 'turn')).toEqual(['执行过程', '执行过程', '执行中', '用时 3 秒']);
  });
});

describe('Transient reasoning selection', () => {
  const reasoning = (id: string, turnId: string, content: string, toolName = '思考梗概'): RemoteMessage => ({
    id, threadId: 'parent', turnId, role: 'system', content, createdAt: 1,
    status: 'streaming', itemType: 'reasoning', toolName,
  });

  it('never revives a cached summary without a current turn', () => {
    expect(latestReasoning([reasoning('old', 'old-turn', 'JWT')], undefined)).toBeUndefined();
  });

  it('uses only the current turn summary and ignores reasoning detail', () => {
    expect(latestReasoning([
      reasoning('old', 'old-turn', 'JWT'),
      reasoning('summary', 'current-turn', '正在修复同步'),
      reasoning('detail', 'current-turn', '内部详情', '思考详情'),
    ], 'current-turn')?.content).toBe('正在修复同步');
  });
});

function performanceMessage(id: string, role: RemoteMessage['role']): RemoteMessage {
  return { id, threadId: 'thread', role, content: id, createdAt: 1, status: 'complete' };
}

describe('Long conversation performance guards', () => {
  it('mounts only the configured tail window while retaining an explicit older-entry count', () => {
    const entries = groupConversationMessages(Array.from({ length: 1_000 }, (_, index) => (
      performanceMessage(`message-${index}`, index % 2 === 0 ? 'user' : 'assistant')
    )));
    const window = conversationEntryWindow(entries, DEFAULT_RENDERED_ENTRY_LIMIT);
    expect(entries).toHaveLength(1_000);
    expect(window.entries).toHaveLength(DEFAULT_RENDERED_ENTRY_LIMIT);
    expect(window.hiddenCount).toBe(1_000 - DEFAULT_RENDERED_ENTRY_LIMIT);
    expect(window.entries[0]?.type === 'message' ? window.entries[0].message.id : '').toBe(`message-${1_000 - DEFAULT_RENDERED_ENTRY_LIMIT}`);
  });

  it('keeps the reader’s existing window in place and makes newly arrived replies reachable', () => {
    const initial = groupConversationMessages(Array.from({ length: 100 }, (_, index) => (
      performanceMessage(`frozen-${index}`, index % 2 === 0 ? 'user' : 'assistant')
    )));
    const reply = groupConversationMessages([performanceMessage('final-answer', 'assistant')]);
    const before = conversationEntryWindow(initial, DEFAULT_RENDERED_ENTRY_LIMIT);
    const after = conversationEntryWindow([...initial, ...reply], DEFAULT_RENDERED_ENTRY_LIMIT, before.end);
    expect(after.start).toBe(before.start);
    expect(after.entries).toEqual([...before.entries, ...reply]);
    expect(after.end).toBe(101);
  });

  it('detects a non-tail visible message replacement without scanning hidden history', () => {
    const first = performanceMessage('visible-first', 'assistant');
    const last = performanceMessage('visible-last', 'assistant');
    const before = groupConversationMessages([first, last]);
    const after = groupConversationMessages([{ ...first, content: 'same length!!!' }, last]);
    expect(visibleConversationContentKey(after, new Set(), []))
      .not.toBe(visibleConversationContentKey(before, new Set(), []));
  });

  it('reuses parsed agent target arrays for unchanged message objects', () => {
    const agent = performanceMessage('agent-stable', 'tool');
    agent.itemType = 'collabAgentToolCall';
    agent.detail = {
      receiverThreadIds: ['child-stable'],
      agentsStates: { 'child-stable': { nickname: 'Stable', status: 'running' } },
    };
    const first = groupConversationMessages([agent])[0];
    const second = groupConversationMessages([agent])[0];
    expect(first?.type).toBe('message');
    expect(second?.type).toBe('message');
    if (first?.type === 'message' && second?.type === 'message') {
      expect(second.agentTargets).toBe(first.agentTargets);
    }
  });

  it('groups a large history within a bounded synchronous budget', () => {
    const history = Array.from({ length: 5_000 }, (_, index) => {
      const item = performanceMessage(`perf-${index}`, index % 5 === 0 ? 'assistant' : 'tool');
      item.content = `output ${index}`;
      return item;
    });
    const startedAt = performance.now();
    const entries = groupConversationMessages(history);
    const elapsedMs = performance.now() - startedAt;
    expect(entries.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(500);
  });
});
