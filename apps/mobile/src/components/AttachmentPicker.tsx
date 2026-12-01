import { useRef, useState } from 'react';
import { CameraIcon, FolderIcon, PlusIcon } from './Icons';

export function AttachmentPicker({ disabled = false, composer = false, onFiles }: {
  disabled?: boolean; composer?: boolean; onFiles: (files: File[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);

  function choose(kind: 'photo' | 'file') {
    popup.current?.hidePopover();
    (kind === 'photo' ? photos : files).current?.click();
  }

  return <>
    <button className={composer ? 'attach-button' : 'secondary-button'} type="button" disabled={disabled}
      aria-label="添加附件" aria-expanded={open} onClick={event => {
        const menu = popup.current;
        if (!menu) return;
        const anchor = event.currentTarget.getBoundingClientRect();
        const viewportBottom = (window.visualViewport?.height ?? window.innerHeight) + (window.visualViewport?.offsetTop ?? 0);
        menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - 192))}px`;
        menu.style.bottom = `${window.innerHeight - Math.min(anchor.top, viewportBottom) + 7}px`;
        menu.togglePopover();
      }}>{composer ? <PlusIcon /> : '添加附件'}</button>
    <div className="attachment-source-menu" ref={popup} popover="auto" role="group" aria-label="选择附件来源"
      onToggle={event => setOpen(event.newState === 'open')}>
      <button type="button" disabled={disabled} onClick={() => choose('photo')}><CameraIcon />拍照</button>
      <button type="button" disabled={disabled} onClick={() => choose('file')}><FolderIcon />选择文件</button>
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
