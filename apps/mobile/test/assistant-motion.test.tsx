import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { compactThreadTools } from '../src/components/ThreadList';
import { Composer } from '../src/components/Composer';
import { AsyncQuestionCard } from '../src/components/ApprovalCard';
import { CopilotScreen } from '../src/components/CopilotScreen';

describe('assistant browsing', () => {
  it('does not oscillate at a short list end or collapse over a search', () => {
    expect(compactThreadTools(false, 145, 150, false)).toBe(false);
    expect(compactThreadTools(false, 115, 280, false)).toBe(true);
    expect(compactThreadTools(true, 55, 195, false)).toBe(true);
    expect(compactThreadTools(true, 3, 195, false)).toBe(false);
    expect(compactThreadTools(false, 180, 280, true)).toBe(false);
    expect(compactThreadTools(true, 180, 280, true)).toBe(false);
  });

  it('passes the return transition through the Copilot list only when requested', () => {
    const props = {
      config: { serverUrl: 'https://example.test', pairingToken: 'fixture' }, phase: 'connected' as const, phaseDetail: '',
      pairedDevice: false, projects: [], onChangeAssistant: vi.fn(), onReconnect: vi.fn(), onConversation: vi.fn(),
      onOverviewChange: vi.fn(), manageConversations: true, allowAttachments: true,
    };
    expect(renderToStaticMarkup(<CopilotScreen {...props} />)).not.toContain('data-returning-from-thread');
    expect(renderToStaticMarkup(<CopilotScreen {...props} returningFromThread />)).toContain('data-returning-from-thread="true"');
  });
});

describe('answering in a running conversation', () => {
  const props = {
    draftKey: 'sample', connected: true, running: true, canInterrupt: true, models: [], skills: [],
    loadInboxPreview: vi.fn(), onClearInboxFile: vi.fn(), onSend: vi.fn(), onInterrupt: vi.fn(),
  };
  it('retains the message form and one manual stop action in compact mode', () => {
    const view = renderToStaticMarkup(<Composer {...props} answerKey="sample-question" />);
    expect(view).toContain('data-answer-compact="true"');
    expect(view).toContain('composer-input');
    expect(view.match(/class="interrupt-button"/g)).toHaveLength(1);
    expect(view).not.toMatch(/class="interrupt-button"[^>]+disabled/);
    expect(renderToStaticMarkup(<Composer {...props} />)).not.toContain('data-answer-compact');
    expect(props.onInterrupt).not.toHaveBeenCalled();
  });
  it('never enables stop without authority or connectivity', () => {
    for (const guard of [{ canInterrupt: false }, { connected: false }]) {
      const view = renderToStaticMarkup(<Composer {...props} {...guard} answerKey="q" />);
      expect(view).toMatch(/class="interrupt-button"[^>]+disabled/);
    }
  });
  it('keeps the answer action inside the matching form and gated on completion', () => {
    const view = renderToStaticMarkup(<AsyncQuestionCard questions={[{ id: 'q', title: 'Options', options: ['A', 'B'] }]}
      disabled={false} outcomes={new Map()} onAnswer={vi.fn()} />);
    expect(view).toMatch(/<form[^>]*>.*class="answer-submit".*type="submit" disabled.*<\/form>/);
    expect(view).not.toContain('answer-option-count');
    const long = renderToStaticMarkup(<AsyncQuestionCard questions={[{ id: 'q', title: 'Options', options: ['A', 'B', 'C', 'D'] }]}
      disabled={false} outcomes={new Map()} onAnswer={vi.fn()} />);
    expect(long).toContain('共 4 项，可上下滑动查看');
  });
});
