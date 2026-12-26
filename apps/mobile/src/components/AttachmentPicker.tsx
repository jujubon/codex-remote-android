import { useId, useRef } from 'react';
import { CameraIcon, FolderIcon, PlusIcon, ClipboardIcon } from './Icons';

export function AttachmentPicker({ disabled = false, composer = false, onPrompts, onFiles }: {
  disabled?: boolean; composer?: boolean; onPrompts?: () => void; onFiles: (files: File[]) => void;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);

  function choose(kind: 'photo' | 'file') {
    popup.current?.hidePopover();
    (kind === 'photo' ? photos : files).current?.click();
  }

  return <>
    <button ref={trigger} className={composer ? 'attach-button' : 'secondary-button'} type="button" disabled={disabled}
      aria-label={onPrompts ? '添加附件或常用指令' : '添加附件'} popoverTarget={menuId}>{composer ? <PlusIcon /> : '添加附件'}</button>
    <div id={menuId} className="attachment-source-menu" ref={popup} popover="auto" role="group" aria-label="选择附件来源"
      onBeforeToggle={event => {
        const anchor = trigger.current?.getBoundingClientRect();
        if (event.newState !== 'open' || !anchor) return;
        const viewportBottom = (window.visualViewport?.height ?? window.innerHeight) + (window.visualViewport?.offsetTop ?? 0);
        event.currentTarget.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - 192))}px`;
        event.currentTarget.style.bottom = `${window.innerHeight - Math.min(anchor.top, viewportBottom) + 7}px`;
      }}>
      <button type="button" disabled={disabled} onClick={() => choose('photo')}><CameraIcon />拍照</button>
      <button type="button" disabled={disabled} onClick={() => choose('file')}><FolderIcon />选择文件</button>
      {onPrompts && <button type="button" disabled={disabled}
        onClick={() => { popup.current?.hidePopover(); onPrompts(); }}><ClipboardIcon />常用指令</button>}
    </div>
    <input ref={photos} className="file-picker-input" type="file" accept="image/*" capture="environment" aria-label="拍照附件" tabIndex={-1}
      disabled={disabled} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) onFiles([file]);
      }} />
    <input ref={files} className="file-picker-input" type="file" multiple aria-label="选择附件文件" tabIndex={-1}
      disabled={disabled} onChange={event => {
        const selected = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (selected.length) onFiles(selected);
      }} />
  </>;
}
