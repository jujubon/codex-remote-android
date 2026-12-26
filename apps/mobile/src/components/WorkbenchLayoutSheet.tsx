import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { AppearanceSettings } from './AppearanceSettings';
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from './Icons';
import {
  availableWorkbenchTools, defaultWorkbenchLayout, moduleNames, moveModule, moveWorkbenchTool, setModuleMode,
  toggleWorkbenchTool, toolNames, type ModuleId, type ModuleMode, type ToolId, type WorkbenchLayout,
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
    <section className="dock-layout-group" aria-label="工作台布局">
      <div className="dock-layout-heading">
        <h3>模块布局</h3>
        <button type="button" className="dock-link" onClick={() => { onChange(defaultWorkbenchLayout()); announce('已恢复默认布局'); }}>
          恢复默认布局
        </button>
      </div>
      <p>连接状态和待你处理固定在顶部。布局自动保存在本机。</p>
      <ol className="dock-layout-list">
        {layout.modules.map(({ id, mode }, index) => <li key={id} data-hidden={mode === 'hidden'}>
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
      <span className="dock-layout-announcement" role="status">{announcement}</span>
      {failed && <p role="alert">布局暂时无法保存，重新打开工作台后可能恢复原样。</p>}
      <details className="dock-tool-choices" ref={toolChoices}>
        <summary>常用工具排序与显示<small>{shown} / {tools.length}</small><ChevronRightIcon /></summary>
        <ol className="dock-layout-list dock-tool-order" aria-label="常用工具顺序">
          {tools.map((id, index) => <li key={id} data-hidden={layout.hiddenTools.includes(id)}>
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
