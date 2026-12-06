import { describe, expect, it } from 'vitest';
import { popThreadBackStack } from '../src/App';
import { openWorkbenchMail, selectHomePage, workbenchMailBackPage } from '../src/lib/workbenchNavigation';

describe('thread navigation stack', () => {
  it('returns from a Subagent task to its immediate parent before the task list', () => {
    expect(popThreadBackStack(['parent', 'child'])).toEqual({ previousThreadId: 'child', remaining: ['parent'] });
    expect(popThreadBackStack(['parent'])).toEqual({ previousThreadId: 'parent', remaining: [] });
    expect(popThreadBackStack([])).toEqual({ previousThreadId: null, remaining: [] });
  });
});

describe('workbench navigation', () => {
  it('returns from a directly opened email to its source and retains the selected todo when applicable', () => {
    const fromTodos = openWorkbenchMail({ page: 'todos', todoId: -1_000_000_100 }, { from: 'todos', id: 'message' });
    expect(selectHomePage(fromTodos, workbenchMailBackPage(fromTodos))).toMatchObject({ page: 'todos', todoId: -1_000_000_100 });
    const fromWorkbench = openWorkbenchMail(fromTodos, { from: 'workbench', id: 'other' });
    expect(selectHomePage(fromWorkbench, workbenchMailBackPage(fromWorkbench))).toMatchObject({ page: 'workbench', todoId: undefined });
  });
});
