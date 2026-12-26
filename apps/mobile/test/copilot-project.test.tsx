import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CopilotScreen, copilotProjectChoice } from '../src/components/CopilotScreen';
import { copilotDraftKey } from '../src/lib/copilotChat';

const initial = { scope: 'first', login: 'alice', name: 'Research' };
const visible = ['Research', 'Notes'];

describe('Copilot workbench project handoff', () => {
  it('does not read a cached account as confirmation for this connection', () => {
    const html = renderToStaticMarkup(<CopilotScreen config={{ serverUrl: 'https://fixture.test', pairingToken: 'test' }}
      phase="connected" phaseDetail="" pairedDevice={false} projects={visible} draftScope="first" initialProject={initial}
      conversationId="new" onConversation={vi.fn()} onChangeAssistant={vi.fn()} onReconnect={vi.fn()}
      initialOverview={{ account: { state: 'connected', login: 'alice' } }} onOverviewChange={vi.fn()}
      manageConversations allowAttachments />);
    expect(html).toContain('正在核对 Copilot 账号');
    expect(html).not.toMatch(/Research|composer-input/);
  });

  it('requires a matching host, verified login and visible project, and excludes reviews', () => {
    expect(copilotProjectChoice(undefined, initial, 'first', 'alice', visible)).toEqual(initial);
    expect(copilotProjectChoice(undefined, initial, 'second', 'alice', visible)).toBeNull();
    expect(copilotProjectChoice(undefined, initial, 'first', undefined, visible)).toBeNull();
    expect(copilotProjectChoice(undefined, initial, 'first', 'bob', visible)).toBeNull();
    expect(copilotProjectChoice(undefined, initial, 'first', 'alice', ['Notes'])).toBeNull();
    expect(copilotProjectChoice(undefined, initial, 'first', 'alice', visible, 'review')).toBeNull();
  });

  it('preserves manual choices, including no project, without replay on reconnect or catalog changes', () => {
    const manual = { ...initial, name: 'Notes' };
    expect(copilotProjectChoice(manual, initial, 'first', 'alice', visible)).toBe(manual);
    expect(copilotProjectChoice(null, initial, 'first', 'alice', visible)).toBeNull();
    for (const invalid of [
      copilotProjectChoice(initial, initial, 'first', 'bob', visible),
      copilotProjectChoice(initial, initial, 'first', 'alice', ['Notes']),
    ]) {
      expect(invalid).toBeNull();
      expect(copilotProjectChoice(invalid, initial, 'first', 'alice', visible)).toBeNull();
    }
    const keys = [initial, manual, null].map(current => copilotDraftKey('first', 'alice', 'new',
      copilotProjectChoice(current, initial, 'first', 'alice', visible)?.name ?? ''));
    expect(new Set(keys).size).toBe(3);
  });
});
