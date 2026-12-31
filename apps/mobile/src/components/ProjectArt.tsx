import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  onProjectCoversCleared, prepareProjectCover, projectCoverId, projectCoverOwner,
  readProjectCovers, saveProjectCover, warmProjectCovers,
} from '../lib/projectCovers';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import type { AssistantPage } from './AssistantSwitcher';
import './assistant-visuals.css';

const signs = [
  'M6.5 17.5l4.3-6 3.2 4 1.8-2 2.7 4z',
  'M11.7 18a4.5 4.5 0 0 1 0-6l4.8-1.4-.7 4.4a4 4 0 0 1-4.1 3z M9 19l4.5-5',
  'M9.5 12l-3 2.7 3 2.8 M15.5 12l3 2.7-3 2.8 M13.5 11l-2 7.5',
  'M12.5 10.5l1.4 3 3.1 1.3-3.1 1.3-1.4 3-1.3-3L8 14.8l3.2-1.3z',
  'M7 14.5h2.3l1.4-3.2 2.1 7 2.4-6 1.2 2.2H18',
  'M8.5 18l2-6 6-1-2 6z M12.5 14.5v.2',
];
const tones = ['indigo', 'pine', 'honey', 'rose', 'sea', 'plum'];

export function projectDesign(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return { tone: tones[(hash >>> 8) % tones.length], path: signs[(hash >>> 0) % signs.length] };
}

export function ProjectArt({ id, cover, pin }: { id: string; cover?: string; pin?: ReactNode }) {
  const { tone, path } = projectDesign(id);
  return <span className="project-symbol project-art" aria-hidden="true" data-tone={tone}>
    {cover ? <img src={cover} alt="" draggable={false} /> :
      <svg viewBox="0 0 25 24" fill="currentColor">
        <path opacity=".54" d="M1.5 6a2.6 2.6 0 0 1 2.6-2.6H9L12 6h8.8a2.6 2.6 0 0 1 2.6 2.6V18H1.5z"/>
        <rect x="3.6" y="7.4" width="17.8" height="9" rx="1.2" fill="white" opacity=".85"/>
        <rect x="1" y="8.8" width="23" height="12" rx="2.8"/>
        <path d={path} stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.45" fill="none"/>
      </svg>}
    {pin && <span className="project-art-pin">{pin}</span>}
  </span>;
}

// The containing list is keyed by pairing, assistant and Copilot login.
export function useProjectArt(scope: string | undefined, assistant: AssistantPage, markScope?: string) {
  const owner = useMemo(() => projectCoverOwner(scope, assistant, markScope), [scope, assistant, markScope]);
  const [state, setState] = useState<{ owner: NonNullable<typeof owner>; covers?: Map<string, string>; error?: boolean }>();
  const current = state?.owner === owner ? state : undefined;
  const covers = current?.covers;
  const preview = current ? covers : warmProjectCovers(owner);
  useLayoutEffect(() => {
    if (!owner) return;
    let active = true;
    const unsubscribe = onProjectCoversCleared(target => {
      if (target !== undefined && owner[0] !== target) return;
      active = false;
      setState({ owner });
    });
    void readProjectCovers(owner).then(
      data => { if (active) setState({ owner, covers: data }); },
      () => { if (active) setState({ owner, error: true }); },
    );
    return () => { active = false; unsubscribe(); };
  }, [owner]);
  return {
    id: (key: string) => projectCoverId(assistant, key),
    get: (key: string) => preview?.get(projectCoverId(assistant, key)),
    unavailable: !owner ? '连接并确认账号后可设置封面。' : current?.error ? '无法读取本机封面，请稍后重试。' : !covers ? '正在读取本机封面…' : '',
    async save(key: string, value: string | null) {
      if (!owner || !covers) throw new Error('封面尚未就绪');
      const id = projectCoverId(assistant, key);
      await saveProjectCover(owner, id, value);
      const next = new Map(covers);
      if (value === null) next.delete(id);
      else next.set(id, value);
      setState(previous => previous?.owner === owner && previous.covers ? { owner, covers: next } : previous);
    },
  };
}

export function ProjectMenu({ project, title, art, actions, onClosed, roots, online, sync }: {
  sync?: { time: number; check: () => Promise<void> };
  roots?: string[]; online?: boolean;
  project: string;
  title: string;
  art: ReturnType<typeof useProjectArt>;
  actions: Array<{ label: string; icon: ReactNode; onSelect: () => void }>;
  onClosed: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [preview, setPreview] = useState<string | null>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState('');
  const cover = art.get(project);
  const dirty = preview !== undefined && preview !== (cover ?? null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  async function choose(file: File) {
    setError('');
    setPending(true);
    try { setPreview(await prepareProjectCover(file)); }
    catch (issue) { setError(issue instanceof Error && !(issue instanceof DOMException) ? issue.message : '无法读取图片，请换一张。'); }
    finally { setPending(false); }
  }
  async function save() {
    if (!dirty || pending) return;
    setPending(true);
    setError('');
    try {
      await art.save(project, preview);
      dialog.current?.close();
    } catch { setError('无法更新本机封面，请检查可用空间后重试。'); }
    finally { setPending(false); }
  }
  return <AssistantSettingsSheet className="project-art-sheet" title="项目菜单" closeLabel="关闭项目菜单"
    titleId={titleId} dialogRef={dialog} onClosed={onClosed} dirty={dirty} locked={pending}>
    <div className="project-art-summary">
      <ProjectArt id={art.id(project)} cover={preview === undefined ? cover : preview ?? undefined} />
      <div><strong>{title}</strong><p>{art.unavailable || '只在本机保存裁剪后的缩略图'}</p></div>
    </div>
    {sync && <div className="project-map-state">
      <span role="status">{!online ? '离线 · 上次项目快照' : status || (sync.time ?
        '项目关系更新于 ' + new Date(sync.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '等待电脑同步项目关系')}</span>
      <button className="dock-link" type="button" disabled={!online || checking} onClick={() => {
        setChecking(true);
        setStatus('正在核对对话列表…');
        void sync.check().then(() => setStatus('已核对电脑对话列表'), () => setStatus('未收到列表回执，请稍后重试')).finally(() => setChecking(false));
      }}>检查同步</button>
    </div>}
    {!!roots?.length && <details className="project-folders">
      <summary>关联文件夹 · {roots.length} <small>{online ? '电脑目录' : '上次同步'}</small></summary>
      {roots.map((root, i) => <div key={i}><small>{i === 0 ? '主目录' : '目录 ' + (i + 1)}</small><bdi>{root}</bdi></div>)}
    </details>}
    <input hidden ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label="项目封面图片"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void choose(file);
      }} />
    {error && <p className="project-art-error" role="alert">{error}</p>}
    <div className="project-art-edit">
      <button className="secondary-button" type="button" disabled={pending || !!art.unavailable}
        onClick={() => input.current?.click()}>{cover || preview ? '更换封面' : '选择封面'}</button>
      {dirty ? <button type="button" className="secondary-button" disabled={pending}
        onClick={() => { setPreview(undefined); setError(''); }}>还原</button> :
        cover && <button type="button" className="secondary-button" disabled={pending}
          onClick={() => { setPreview(null); setError(''); }}>移除封面</button>}
    </div>
    {dirty ? <button type="button" className="primary-button project-art-save" disabled={pending} onClick={() => void save()}>
      {preview === null ? '确认移除封面' : '保存封面'}
    </button> : <div className="thread-actions-list project-art-actions">
      {actions.map(action => <button key={action.label} type="button" disabled={pending}
        onClick={() => { closeDialogForHandoff(dialog.current); onClosed(); action.onSelect(); }}>
        {action.icon}{action.label}
      </button>)}
    </div>}
  </AssistantSettingsSheet>;
}
