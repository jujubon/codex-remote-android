import { useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { AppearanceSettings, ThemeEntry } from './AppearanceSettings';
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from './Icons';
import {
  availableWorkbenchTools, defaultWorkbenchLayout, moduleNames, moveModule, moveWorkbenchTool, setModuleMode,
  toggleWorkbenchTool, toolNames, reorderWorkbench, type ModuleId, type ModuleMode, type ToolId, type WorkbenchLayout,
} from '../lib/workbenchLayout';

const modeLabels = { open: '展开', collapsed: '折叠', hidden: '隐藏' };

export function WorkbenchLayoutSheet({ dialog, layout, onChange, onClose, failed, mail, notes }: {
  dialog: RefObject<HTMLDialogElement | null>;
  layout: WorkbenchLayout;
  onChange: (value: WorkbenchLayout) => void;
  onClose: () => void;
  failed: boolean;
  mail: boolean;
  notes: boolean;
}) {
  const titleId = useId();
  const [announcement, announce] = useState('');
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, [dialog]);
  const availability = { mail, notes };
  const toolChoices = useRef<HTMLDetailsElement>(null);
  const tools = availableWorkbenchTools(layout, availability);
  const shown = tools.filter(id => !layout.hiddenTools.includes(id)).length;
  useEffect(() => {
    // The empty tools section opens this sheet to let the user bring a shortcut back.
    if (!shown && toolChoices.current) toolChoices.current.open = true;
  }, [shown]);

  const [drag, setDrag] = useState<{ kind: 'modules' | 'tools'; from: number; to: number; pointer: number }>();
  const preview = drag ? reorderWorkbench(layout, drag.kind, drag.from, drag.to, availability) : layout;
  function grip(kind: 'modules' | 'tools', from: number) {
    function target(event: PointerEvent<HTMLSpanElement>) {
      const list = event.currentTarget.closest('ol')!;
      const rows = Array.from(list.children);
      const rect = list.getBoundingClientRect();
      if (event.clientX < rect.left - 24 || event.clientX > rect.right + 24
        || event.clientY < rect.top - 36 || event.clientY > rect.bottom + 36) return from;
      const index = rows.findIndex(row => event.clientY < row.getBoundingClientRect().bottom);
      return index < 0 ? rows.length - 1 : index;
    }
    return <span className="dock-grip" aria-hidden="true" onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ kind, from, to: from, pointer: event.pointerId });
    }} onPointerMove={event => {
      if (drag?.pointer !== event.pointerId) return;
      const to = target(event);
      if (drag.to !== to) setDrag({ ...drag, to });
    }} onPointerUp={event => {
      if (drag?.pointer !== event.pointerId) return;
      const to = target(event);
      if (to !== from) {
        onChange(reorderWorkbench(layout, kind, from, to, availability));
        const label = kind === 'modules' ? moduleNames[layout.modules[from]!.id] : toolNames[tools[from]!];
        announce(label + '已移到第 ' + (to + 1) + ' 位');
      }
      setDrag(undefined);
    }} onLostPointerCapture={event => {
      setDrag(last => last?.pointer === event.pointerId ? undefined : last);
    }} onPointerCancel={() => setDrag(undefined)}>
      <svg viewBox="0 0 16 20" width="16" height="20" fill="currentColor">
        {[4, 10, 16].map(y => <g key={y}><circle cx="5" cy={y} r="1.5" /><circle cx="11" cy={y} r="1.5" /></g>)}
      </svg>
    </span>;
  }
  function dragMark(kind: 'modules' | 'tools', index: number) {
    if (drag?.kind === kind) return index === drag.from ? 'source' : index === drag.to ? (index < drag.from ? 'before' : 'after') : undefined;
  }

  function moveTool(id: ToolId, step: -1 | 1) {
    const next = moveWorkbenchTool(layout, id, step, availability);
    onChange(next);
    const position = availableWorkbenchTools(next, availability).indexOf(id) + 1;
    announce(toolNames[id] + '已移到第 ' + position + ' 位');
  }

  function move(id: ModuleId, step: -1 | 1) {
    const next = moveModule(layout, id, step);
    onChange(next);
    const position = next.modules.findIndex(item => item.id === id) + 1;
    announce(moduleNames[id] + '已移到第 ' + position + ' 位');
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title="自定义工作台" className="dock-layout-sheet"
    closeLabel="关闭工作台设置" onClosed={onClose}>
    <ThemeEntry onApplied={() => dialog.current?.close()} />
    <section className="dock-layout-group" aria-label="工作台布局">
      <div className="dock-layout-heading">
        <h3>模块布局</h3>
        <button type="button" className="dock-link" onClick={() => { onChange(defaultWorkbenchLayout()); announce('已恢复默认布局'); }}>
          恢复默认布局
        </button>
      </div>
      <p>拖动左侧手柄或点箭头排序，自动保存在本机。</p>
      <div className="dock-live-layout dock-miniature" aria-label="工作台布局预览">
        <span>连接与待处理<i aria-hidden="true" /></span>
        {preview.modules.filter(item => item.mode !== 'hidden').map(item =>
          <span key={item.id} data-module={item.id} data-collapsed={item.mode === 'collapsed'}>{moduleNames[item.id]}<i aria-hidden="true" /></span>)}
      </div>
      <ol className="dock-layout-list">
        {layout.modules.map(({ id, mode }, index) => <li key={id} data-drag={dragMark('modules', index)} data-hidden={mode === 'hidden'}>
          {grip('modules', index)}
          <strong>{moduleNames[id]}</strong>
          <label className="dock-mode-picker">
            <span aria-hidden="true">{modeLabels[mode]}</span><ChevronDownIcon />
            <select value={mode} aria-label={moduleNames[id] + '显示方式'}
              onChange={event => onChange(setModuleMode(layout, id, event.target.value as ModuleMode))}>
              <option value="open">展开</option>
              <option value="collapsed">折叠</option>
              <option value="hidden">隐藏</option>
            </select>
          </label>
          <button className="nav-icon-button" type="button" aria-label={'上移' + moduleNames[id]}
            onClick={() => move(id, -1)} disabled={index === 0}><ChevronUpIcon /></button>
          <button className="nav-icon-button" type="button" aria-label={'下移' + moduleNames[id]}
            onClick={() => move(id, 1)} disabled={index + 1 === layout.modules.length}><ChevronDownIcon /></button>
        </li>)}
      </ol>
      <label className="route-filters">额度卡片
        <select value={layout.quotaLayout ?? ''} onChange={e => onChange({ ...layout,
          quotaLayout: e.target.value === 'stack' ? 'stack' : e.target.value === 'reverse' ? 'reverse' : undefined })}>
          <option value="">并排 · Codex 在左</option><option value="reverse">并排 · Codex 在右</option><option value="stack">上下排列</option>
        </select>
      </label>
      <span className="dock-layout-announcement" role="status">{announcement}</span>
      {failed && <p role="alert">布局暂时无法保存，重新打开工作台后可能恢复原样。</p>}
      <details className="dock-tool-choices" ref={toolChoices}>
        <summary>常用工具排序与显示<small>{shown} / {tools.length}</small><ChevronRightIcon /></summary>
        <div className="dock-live-layout" aria-label="常用工具预览">
          {availableWorkbenchTools(preview, availability).filter(id => !preview.hiddenTools.includes(id)).map(id =>
            <span key={id}>{toolNames[id]}</span>)}
          {!shown && <span>未选择工具</span>}
        </div>
        <ol className="dock-layout-list dock-tool-order" aria-label="常用工具顺序">
          {tools.map((id, index) => <li key={id} data-drag={dragMark('tools', index)} data-hidden={layout.hiddenTools.includes(id)}>
            {grip('tools', index)}
            <label>
              <input type="checkbox" checked={!layout.hiddenTools.includes(id)}
                onChange={() => onChange(toggleWorkbenchTool(layout, id))} />
              {toolNames[id]}
            </label>
            <button className="nav-icon-button" type="button" aria-label={'上移' + toolNames[id]}
              disabled={index === 0} onClick={() => moveTool(id, -1)}><ChevronUpIcon /></button>
            <button className="nav-icon-button" type="button" aria-label={'下移' + toolNames[id]}
              disabled={index === tools.length - 1} onClick={() => moveTool(id, 1)}><ChevronDownIcon /></button>
          </li>)}
        </ol>
      </details>
    </section>
    <AppearanceSettings canMail={mail} canNotes={notes} />
  </AssistantSettingsSheet>;
}
