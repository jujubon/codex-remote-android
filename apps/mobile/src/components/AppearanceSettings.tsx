import { useState } from 'react';
import { availableTab, setAppearance, useAppearance, useDisplayMode, visualsFor, type Appearance, type ThirdTab } from '../lib/appearance';
import { artUrl, sceneNames } from '../lib/scenes';
import { useWallpapers } from '../lib/wallpaper';
import { ThemeStudio } from './ThemeStudio';
import { ChevronRightIcon } from './Icons';
import './appearance-settings.css';

export function ThemeEntry({ onApplied }: { onApplied: () => void }) {
  const [open, setOpen] = useState(false);
  const settings = useAppearance();
  const mode = useDisplayMode();
  const visual = visualsFor(settings);
  const photos = useWallpapers();
  const name = visual[mode].name;
  return <>
    <button type="button" className="theme-entry" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <i aria-hidden="true" style={{ backgroundImage: artUrl(name, photos.urls[mode]) }} />
      <span><strong>外观与主题</strong><small>{sceneNames[name]} · {settings.theme === 'clock' ? '自动昼夜'
        : settings.theme === 'system' ? '跟随系统' : mode === 'light' ? '固定白天' : '固定夜晚'}</small></span>
      <ChevronRightIcon />
    </button>
    {open && <ThemeStudio onClose={applied => { setOpen(false); if (applied) onApplied(); }} />}
  </>;
}

export function AppearanceSettings({ canMail = true, canNotes = true }: { canMail?: boolean; canNotes?: boolean }) {
  const prefs = useAppearance();
  const [temporary, setTemporary] = useState(false);
  const update = (value: Partial<Appearance>) => setTemporary(!setAppearance(value));
  return <section className="look-settings" aria-label="布局与导航">
    <div className="look-header"><h3>布局与导航</h3></div>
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
