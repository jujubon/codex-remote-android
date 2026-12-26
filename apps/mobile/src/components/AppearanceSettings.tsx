import { useState } from 'react';
import { availableTab, defaultAppearance, setAppearance, useAppearance, type Appearance, type ThirdTab } from '../lib/appearance';
import './appearance-settings.css';

export function AppearanceSettings({ canMail = true, canNotes = true }: { canMail?: boolean; canNotes?: boolean }) {
  const prefs = useAppearance();
  const [temporary, setTemporary] = useState(false);
  const update = (value: Partial<Appearance>) => setTemporary(!setAppearance(value));
  return <section className="look-settings" aria-label="外观与导航">
    <div className="look-header"><h3>外观与导航</h3>
      <button type="button" className="dock-link" onClick={() => update(defaultAppearance)}>恢复默认外观</button>
    </div>
    <div role="group" className="look-row" aria-label="显示模式">
      {([['system','跟随系统'],['light','浅色'],['dark','深色']] as const).map(([value, name]) =>
        <button key={value} type="button" aria-pressed={prefs.theme === value} onClick={() => update({ theme: value })}>{name}</button>)}
    </div>
    <div role="group" className="look-row look-tones" aria-label="强调色">
      {([['ink','墨青','#086477'],['violet','鸢尾紫','#6745bb'],['blue','海蓝','#2464c7'],['teal','松绿','#057d71']] as const).map(([value, name, color]) =>
        <button key={value} type="button" aria-pressed={prefs.accent === value} onClick={() => update({ accent: value })}>
          <i aria-hidden="true" style={{ backgroundColor: color }} />{name}</button>)}
    </div>
    <label>底栏第三项
      <select value={availableTab(prefs.third, canMail, canNotes)} onChange={event => update({ third: event.target.value as ThirdTab })}>
        <option value="training">健身</option><option value="tasks">任务中心</option><option value="todos">待办</option>
        {canNotes && <option value="notes">备忘录</option>}{canMail && <option value="mail">邮件</option>}
      </select>
    </label>
    <label>紧凑布局<input type="checkbox" checked={prefs.density === 'compact'}
      onChange={event => update({ density: event.target.checked ? 'compact' : 'normal' })} /></label>
    <label>轻触反馈<input type="checkbox" checked={prefs.haptics}
      onChange={event => update({ haptics: event.target.checked })} /></label>
    {temporary && <small role="status">本机未能保存，本次打开期间有效。</small>}
  </section>;
}
