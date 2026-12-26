import { useEffect, useId, useState, type RefObject } from 'react';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { AppearanceSettings } from './AppearanceSettings';
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from './Icons';
import {
  defaultWorkbenchLayout, moduleNames, moveModule, setModuleMode, toggleWorkbenchTool, toolNames, workbenchTools,
  type ModuleId, type ModuleMode, type WorkbenchLayout,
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
  const tools = workbenchTools.filter(id => id === 'mail' ? mail : id === 'notes' || id === 'backup' ? notes : true);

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
      <details className="dock-tool-choices">
        <summary>选择常用工具<small>{tools.filter(id => !layout.hiddenTools.includes(id)).length} / {tools.length}</small><ChevronRightIcon /></summary>
        {tools.map(id => <label key={id}>{toolNames[id]}
          <input type="checkbox" checked={!layout.hiddenTools.includes(id)} onChange={() => onChange(toggleWorkbenchTool(layout, id))} />
        </label>)}
      </details>
    </section>
    <AppearanceSettings canMail={mail} canNotes={notes} />
  </AssistantSettingsSheet>;
}
