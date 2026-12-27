import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { popThreadBackStack } from '../src/App';
import { ThreadList } from '../src/components/ThreadList';
import { useHiddenProjects, useHiddenThreads, useRemovedProjects } from '../src/lib/hiddenProjects';
import { openWorkbenchMail, selectHomePage, workbenchMailBackPage } from '../src/lib/workbenchNavigation';
import { parseAndroidEntryUrl } from '../src/hooks/useAndroidEntryNavigation';

describe('thread navigation stack', () => {
  it('returns from a Subagent task to its immediate parent before the task list', () => {
    expect(popThreadBackStack(['parent', 'child'])).toEqual({ previousThreadId: 'child', remaining: ['parent'] });
    expect(popThreadBackStack(['parent'])).toEqual({ previousThreadId: 'parent', remaining: [] });
    expect(popThreadBackStack([])).toEqual({ previousThreadId: null, remaining: [] });
  });
});

it('opens the widget destinations and accepts only valid local todo identifiers', () => {
  expect(parseAndroidEntryUrl('rovedock-widget://training')).toEqual({ kind: 'training' });
  expect(parseAndroidEntryUrl('rovedock-widget://todos')).toEqual({ kind: 'todos' });
  expect(parseAndroidEntryUrl('rovedock-todo://open/-1000000000')).toEqual({ kind: 'todos', id: -1_000_000_000 });
  expect(parseAndroidEntryUrl('rovedock-todo://open/-2000000000')).toBeUndefined();
});

describe('workbench navigation', () => {
  it('shares the assistant list destination with the navigation tab and keeps search separate', () => {
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    expect(app).toContain('onAssistant={openAssistantList}');
    expect(app).toContain("if (tab === 'assistant') return openAssistantList()");
    const route = app.split('function openAssistantList()')[1]?.split('\n  }')[0];
    expect(route).toContain('goToPage(lastAssistantPage.current)');
    expect(route).toContain('setCopilotConversation(undefined)');
    expect(route).not.toContain('setHubPage');
  });

  it.each(['codex', 'antigravity', 'copilot'] as const)('keeps cross-assistant search inside the %s management menu', assistant => {
    const noop = () => {};
    function List() {
      return createElement(ThreadList, {
        assistant, onChangeAssistant: noop, canCreate: false, phase: 'connected', phaseDetail: '',
        position: { current: { query: '', filter: '全部项目', scrollTop: 0, expandedParents: new Set<string>() } },
        threads: [], attention: {}, onSelect: noop, onCreate: noop, onReconnect: noop, onConversationSearch: noop,
        hidden: useHiddenProjects('test'), hiddenThreads: useHiddenThreads('test'), removed: useRemovedProjects('test'),
      });
    }
    const html = renderToStaticMarkup(createElement(List));
    const menu = html.match(/<dialog[^>]*management-dialog[^>]*>.*?<\/dialog>/s)?.[0];
    expect(menu).toContain('跨助手搜索与收藏');
    expect(html.match(/跨助手搜索与收藏/g)).toHaveLength(1);
  });

  it('returns from a directly opened email to its source and retains the selected todo when applicable', () => {
    const fromTodos = openWorkbenchMail({ page: 'todos', todoId: -1_000_000_100 }, { from: 'todos', id: 'message' });
    expect(selectHomePage(fromTodos, workbenchMailBackPage(fromTodos))).toMatchObject({ page: 'todos', todoId: -1_000_000_100 });
    const fromWorkbench = openWorkbenchMail(fromTodos, { from: 'workbench', id: 'other' });
    expect(selectHomePage(fromWorkbench, workbenchMailBackPage(fromWorkbench))).toMatchObject({ page: 'workbench', todoId: undefined });
  });
});
