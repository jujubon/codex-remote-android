import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { defaultsForTheme, saveTheme, useAppearance, useDisplayMode, useEffectLimit, visualsFor, type ThemePref } from '../lib/appearance';
import { effectLevel, revealTheme, type ThemePoint } from '../lib/appearanceEffects';
import { artUrl, createView, defaultVisuals, pageBackground, photoColors, sceneNames, sceneVariables, validTime,
  type Mode, type Scene, type SceneView, type Visuals } from '../lib/scenes';
import { prepareWallpaper, useWallpapers, type PhotoChanges } from '../lib/wallpaper';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { PlusIcon } from './Icons';
import './theme-studio.css';

const tones = { violet: '#6240bd', ink: '#086477', blue: '#2464c7', teal: '#06746a' };
const sceneHints = {
  lake: '轻点帆船让帆鼓起，点天空看飞鸟。',
  forest: '轻点树林看落叶，点栈桥看鱼跃出水面。',
  night: '轻点灯塔看光束扫过湖面，点夜空看流星。',
};
const schedules = [['clock','自动昼夜'],['system','跟随系统'],['light','固定白天'],['dark','固定夜晚']] as const;
const effects = [
  ['quiet', '静谧', '关闭装饰动效，节省电量。'],
  ['live', '灵动', '保留轻柔的切换和反馈，适合日常使用。'],
  ['immersive', '沉浸', '增加风景与光影的动态细节，可能更耗电。'],
] as const;
const adjustments = [
  ['zoom','缩放',100,250], ['x','左右位置',0,100], ['y','上下位置',0,100],
  ['brightness','亮度',40,155], ['blur','模糊',0,16], ['opacity','不透明度',0,100],
] as const;

export function ThemeStudio({ onClose }: { onClose: (applied: boolean) => void }) {
  const initial = useAppearance();
  const mode = useDisplayMode();
  const saved = useWallpapers();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const applied = useRef(false);
  const origin = useRef<ThemePoint | null>(null);
  const limit = useEffectLimit();
  const pick = useRef<HTMLInputElement>(null);
  const temp = useRef<Partial<Record<Mode, string>>>({});
  const [edits, setEdits] = useState<PhotoChanges>({});
  const [phase, setPhase] = useState(mode);
  const [chat, showChat] = useState(false);
  const [visual, setVisual] = useState(() => visualsFor(initial));
  const [theme, setSchedule] = useState(initial.theme);
  const [accent, setAccent] = useState(initial.accent);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const [confirm, setConfirm] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; start: SceneView } | null>(null);
  const dirty = JSON.stringify(visual) !== JSON.stringify(visualsFor(initial)) ||
    !!Object.keys(edits).length || accent !== initial.accent || theme !== initial.theme;
  const level = effectLevel(visual);
  const view = visual[phase];
  const background = pageBackground(visual, view);
  const photo = phase in edits ? edits[phase] : saved.photos[phase];
  const url = phase in edits ? temp.current[phase] : saved.urls[phase];
  const invalidTime = theme === 'clock' && (!validTime(visual.sunrise) || !validTime(visual.sunset) || visual.sunrise === visual.sunset);
  const pendingPhoto = (['light','dark'] as const).some(slot =>
    visual[slot].name === 'custom' && !(slot in edits ? edits[slot] : saved.photos[slot]));
  const primary = visual.autoColor ? (view.name === 'custom' && photo ? photoColors(photo.hue, phase)['--action-fill']
    : view.name === 'forest' ? '#36623f' : tones.violet) : tones[accent];
  const style = { ...sceneVariables(view, url), '--swatch': primary } as CSSProperties;
  const message = error || (invalidTime ? '请设置两个不同的时间。' : pendingPhoto ? '请为缺少图片的时段重新选择壁纸。' : '');
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const urls = temp.current;
    return () => { for (const item of Object.values(urls)) if (item) URL.revokeObjectURL(item); };
  }, []);

  useLayoutEffect(() => {
    const panel = preview.current;
    const stop = () => panel?.getAnimations?.().forEach(animation => animation.cancel());
    if (limit || level === 'quiet') stop();
    document.addEventListener('visibilitychange', stop);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', stop);
    };
  }, [level, limit]);

  function update(next: Partial<Visuals>) { setVisual(old => ({ ...old, ...next })); report(''); }
  function edit(next: Partial<SceneView>) { update({ [phase]: { ...view, ...next } }); }
  function switchMode(target: Mode) {
    setPhase(target); setConfirm(false); report('');
    if (theme === 'light' || theme === 'dark') setSchedule(target);
  }
  function selectSchedule(next: ThemePref) {
    // Only follow the schedule's default while the day scene is still untouched.
    if (!initial.visuals && visual.light === defaultsForTheme(theme).light) {
      update({ light: defaultsForTheme(next).light });
    }
    setSchedule(next);
    if (next === 'dark' || next === 'light') switchMode(next);
  }
  function reveal(event: MouseEvent<HTMLButtonElement>) {
    const panel = preview.current;
    if (!panel?.animate || document.hidden || limit || level === 'quiet') return;
    const box = event.currentTarget.getBoundingClientRect();
    const frame = panel.getBoundingClientRect();
    const x = (event.detail ? event.clientX : box.left + box.width / 2) - frame.left;
    const y = (event.detail ? event.clientY : box.top + box.height / 2) - frame.top;
    const center = Math.min(frame.width, Math.max(0, x)) + 'px ' + Math.min(frame.height, Math.max(0, y)) + 'px';
    const mask = (size: number) => 'circle(' + size + '% at ' + center + ')';
    panel.getAnimations().forEach(a => a.cancel());
    panel.animate([{ clipPath: mask(8), opacity: 0.5 }, { clipPath: mask(155), opacity: 1 }],
      { duration: level === 'immersive' ? 360 : 260, easing: 'cubic-bezier(.2,.75,.25,1)' });
  }
  function choose(name: Scene) {
    setConfirm(false);
    if (name !== view.name) update({ [phase]: createView(name) });
  }
  function release(slot: Mode) {
    const current = temp.current[slot];
    if (current) URL.revokeObjectURL(current);
    delete temp.current[slot];
  }
  async function readPhoto(file?: File) {
    if (!file || busy) return;
    setBusy(true); report('');
    try {
      const next = await prepareWallpaper(file);
      if (!dialog.current?.open) return;
      release(phase);
      temp.current[phase] = URL.createObjectURL(next.file);
      setEdits(old => ({ ...old, [phase]: next }));
      update({ [phase]: createView('custom') });
      setConfirm(false);
    } catch (e) { report(e instanceof Error ? e.message : '未能读取图片。'); }
    finally { setBusy(false); }
  }
  function remove() {
    release(phase);
    setEdits(old => ({ ...old, [phase]: null }));
    if (view.name === 'custom') choose(defaultsForTheme(theme)[phase].name);
    setConfirm(false);
  }
  function restore(classic: boolean) {
    for (const slot of ['light','dark'] as const) release(slot);
    setEdits({}); report(''); setConfirm(false); setAccent('violet');
    setSchedule(classic ? 'system' : 'clock');
    setVisual(classic ? { ...defaultVisuals, light: createView('classic'), dark: createView('classic'),
      material: 'solid', autoColor: false } : defaultVisuals);
  }
  async function save(event: MouseEvent<HTMLButtonElement>) {
    if (busy || invalidTime || pendingPhoto) return;
    const rect = event.currentTarget.getBoundingClientRect();
    origin.current = null;
    if (dirty && !limit && level !== 'quiet') origin.current = event.detail
      ? { x: event.clientX, y: event.clientY } : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    setBusy(true);
    try {
      await saveTheme({ theme, visuals: visual, accent }, edits);
      applied.current = true;
      dialog.current?.close();
    } catch { report('未能保存，请检查本机存储空间。原设置仍然有效。'); setBusy(false); }
  }
  return <AssistantSettingsSheet dialogRef={dialog} titleId={title} title="外观与主题" className="theme-studio"
    locked={busy} dirty={dirty} closeLabel="关闭主题设置" onClosed={() => {
      onClose(applied.current);
      if (applied.current && origin.current) revealTheme(origin.current);
    }}
    footer={<div className="studio-footer">
      {message ? <small role="alert">{message}</small> :
        <span>{theme === 'clock' ? visual.sunrise + ' 白天 · ' + visual.sunset + ' 夜晚' :
          schedules.find(([id]) => id === theme)?.[1]}</span>}
      <button type="button" disabled={busy || invalidTime || pendingPhoto} className="primary-button" onClick={e => void save(e)}>
        {busy ? '正在处理…' : '应用主题'}</button>
    </div>}>
    <fieldset disabled={busy} className="studio-controls">
      <div className="studio-top">
        <div className="studio-phases" role="group" aria-label="编辑时段">
          <button type="button" aria-pressed={phase === 'light'} onClick={() => switchMode('light')}>白天</button>
          <button type="button" aria-pressed={phase === 'dark'} onClick={() => switchMode('dark')}>夜晚</button>
          <button type="button" className="dock-link" onClick={() => showChat(!chat)}>{chat ? '预览工作台' : '预览对话'}</button>
        </div>
        <div className="studio-sample" ref={preview} style={style} data-mode={phase} data-art={view.name}
          data-material={visual.material} data-chat={chat || undefined} data-wallpaper={!chat || visual.chat || undefined}
          data-extended={!chat ? background : undefined}
          data-crop={view.name === 'custom' && !chat || undefined}
          onPointerDown={e => {
            if (!e.isPrimary || busy || view.name !== 'custom' || chat) return;
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: view };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e => {
            const g = drag.current;
            if (!g || e.pointerId !== g.id) return;
            const constrain = (n: number) => Math.min(100, Math.max(0, Math.round(n)));
            edit({ x: constrain(g.start.x + (g.x - e.clientX) * 100 / e.currentTarget.clientWidth),
              y: constrain(g.start.y + (g.y - e.clientY) * 100 / e.currentTarget.clientHeight) });
          }} onLostPointerCapture={() => { drag.current = null; }}>
          <i aria-hidden="true" />
          {chat ? <><span>助手</span><strong>整理今天的进度</strong><span>已整理好任务清单。</span></> :
            <><strong>工作台</strong><b>＋ 新对话</b><span className="studio-connected">电脑已连接 〉</span><span>待你处理　2</span></>}
        </div>
      </div>
      <div className="studio-pictures" role="group" aria-label="主题风景">
        {(['lake','night','forest','classic'] as const).map(id =>
          <button type="button" key={id} aria-pressed={view.name === id} onClick={e => { choose(id); reveal(e); }}>
            <i aria-hidden="true" style={{ backgroundImage: artUrl(id) }} />{sceneNames[id]}
          </button>)}
      </div>
      {!chat && !limit && level !== 'quiet' && view.opacity > 0 && view.name !== 'classic' && view.name !== 'custom' &&
        <small>应用后，在工作台{sceneHints[view.name]}点水面可泛起涟漪。</small>}
      <input ref={pick} type="file" hidden accept="image/*" aria-label="选择壁纸文件"
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void readPhoto(file); }} />
      <div className="studio-file">
        <button type="button" className="studio-choice" aria-pressed={view.name === 'custom'}
          onClick={() => photo ? choose('custom') : pick.current?.click()}>
          {photo ? <i style={{ backgroundImage: artUrl('custom', url) }} /> : <PlusIcon />}自定义壁纸</button>
        {photo && <><button type="button" className="dock-link" onClick={() => pick.current?.click()}>换图</button>
          <button type="button" className="dock-link" onClick={() => setConfirm(!confirm)}>移除</button></>}
      </div>
      {confirm && <div className="studio-file"><span>应用后移除此时段的本地壁纸？</span>
        <button type="button" className="dock-link" onClick={() => setConfirm(false)}>保留</button>
        <button type="button" className="dock-link" onClick={remove}>确认移除</button></div>}
      <small>白天与夜晚分别保存。照片只存本机，不上传电脑。{view.name === 'custom' && '可在工作台预览上拖动取景。'}</small>
      {view.name !== 'classic' && <details className="studio-adjust" key={phase + view.name} open={view.name === 'custom'}>
        <summary>裁剪与画面调整</summary>
        {adjustments.map(([key, label, min, max]) => <label key={key}>{label}
          <input type="range" min={min} max={max} value={view[key]} onChange={e => edit({ [key]: Number(e.target.value) })}/>
          <output>{view[key]}{key === 'blur' ? 'px' : '%'}</output>
        </label>)}
        <button type="button" className="dock-link" onClick={() => edit(createView(view.name))}>重置画面</button>
      </details>}
      <label className="studio-row">显示模式
        <select value={theme} onChange={e => selectSchedule(e.target.value as ThemePref)}>
          {schedules.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      {theme === 'clock' && <div className="studio-times">{([['sunrise','白天开始'],['sunset','夜晚开始']] as const).map(([key,label]) =>
        <label key={key}>{label}<input type="time" value={visual[key]} onChange={e => update({ [key]: e.target.value })}/></label>)}</div>}
      {view.name !== 'classic' && view.opacity > 0 && <>
        <h3>页面背景</h3>
        <div className="studio-options" role="group" aria-label="页面背景">
          {([['plain','主题配色'],['fade','渐隐风景'],['full','全页壁纸']] as const).map(([id,title]) =>
            <button key={id} type="button" aria-pressed={background === id} onClick={() => {
              update({ backdrop: id !== 'plain', wallpaperLayout: id === 'plain' ? undefined : id });
              showChat(false);
            }}>{title}</button>)}
        </div>
        <small>{background === 'plain' ? '只在工作台顶部保留风景。' : background === 'fade'
          ? '工作台保留顶部全景，助手、健身和电脑页的风景从页顶淡出。' : '风景延伸至整个页面。'}手动选择后昼夜共用，对话壁纸单独设置。</small>
      </>}
      <h3>卡片材质</h3>
      <div className="studio-options" role="group" aria-label="卡片材质">
        {([['solid','纯色'],['soft','半透明'],['glass','磨砂玻璃']] as const).map(([id,title]) =>
          <button key={id} type="button" aria-pressed={visual.material === id} onClick={() => update({ material: id })}>{title}</button>)}
      </div>
      <label className="studio-row">随壁纸智能配色<input type="checkbox" checked={visual.autoColor}
        onChange={e => update({ autoColor: e.target.checked })} /></label>
      {!visual.autoColor && <div className="studio-options" aria-label="强调色" role="group">
        {([['violet','鸢尾紫'],['ink','墨青'],['blue','海蓝'],['teal','松绿']] as const).map(([id,title]) =>
          <button key={id} type="button" aria-pressed={accent === id} onClick={() => setAccent(id)}>
            <i style={{ background: tones[id] }} />{title}</button>)}
      </div>}
      <label className="studio-row">对话使用淡化壁纸<input type="checkbox" checked={visual.chat}
        onChange={e => { update({ chat: e.target.checked }); showChat(true); }} /></label>
      <h3>装饰动效</h3>
      <div className="studio-options studio-effects" role="group" aria-label="装饰动效">
        {effects.map(([id, label]) =>
          <button key={id} type="button" aria-pressed={level === id}
            onClick={() => update({ motion: id !== 'quiet', immersive: id === 'immersive' })}>{label}</button>)}
      </div>
      <small role="status">
        {level !== 'quiet' && limit
          ? (limit === 'system' ? '系统已开启减少动态效果' : limit === 'saver' ? '系统已开启省电模式' : '当前电量偏低') + '，暂用静谧。恢复后自动使用所选动效。'
          : effects.find(([id]) => id === level)?.[2]}
      </small>
      <div className="studio-file">
        <button type="button" className="dock-link" onClick={() => restore(true)}>恢复经典紫色</button>
        <button type="button" className="dock-link" onClick={() => restore(false)}>恢复默认昼夜</button>
      </div>
    </fieldset>
  </AssistantSettingsSheet>;
}
