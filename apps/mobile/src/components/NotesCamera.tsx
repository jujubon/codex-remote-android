import { useEffect, useRef, useState } from 'react';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';

export function NotesCamera({ onCapture, onClose }: { onCapture: (blob: Blob) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [front, setFront] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [resume, setResume] = useState(0);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const preview = video.current;
    if (!preview) return;
    let live = true;
    let stream: MediaStream | undefined;
    setReady(false);
    setError('');
    const stop = () => {
      live = false;
      stream?.getTracks().forEach(track => track.stop());
      preview.srcObject = null;
    };
    const visibility = () => {
      if (!document.hidden) return;
      stop();
      setReady(false);
      setError('相机已暂停，可以重新打开。');
    };
    document.addEventListener('visibilitychange', visibility);
    const camera = navigator.mediaDevices?.getUserMedia({
      video: { facingMode: front ? 'user' : 'environment', width: { ideal: 1280 }, height: { ideal: 1280 } },
      audio: false,
    });
    if (!camera) setError('当前设备无法打开相机。');
    else void camera.then(media => {
      if (!live) { media.getTracks().forEach(track => track.stop()); return; }
      stream = media;
      preview.srcObject = stream;
      return preview.play();
    }).catch(() => {
      if (live) {
        stop();
        setError('无法打开相机，请检查相机权限。');
      }
    });
    return () => { document.removeEventListener('visibilitychange', visibility); stop(); };
  }, [front, resume]);

  function capture() {
    const preview = video.current;
    if (!preview?.videoWidth || !preview.videoHeight) return;
    const still = document.createElement('canvas');
    still.width = preview.videoWidth;
    still.height = preview.videoHeight;
    const context = still.getContext('2d');
    if (!context) return;
    setReady(false);
    context.drawImage(preview, 0, 0);
    still.toBlob(blob => {
      still.width = still.height = 0;
      if (!dialog.current?.open) return;
      if (!blob) { setError('无法取得照片，请重试。'); return; }
      onCapture(blob);
      dialog.current.close();
    }, 'image/jpeg', .92);
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId="notes-camera-title" title="拍照" closeLabel="关闭相机"
    onClosed={onClose} className="notes-sheet">
    <div className="notes-form">
      <video ref={video} className="notes-camera" muted playsInline onPlaying={() => setReady(true)} aria-label="相机预览" />
      {error && <p className="computer-feedback" role="status">{error}</p>}
      <div className="notes-photo-actions">
        <button type="button" className="secondary-button" onClick={() => setFront(value => !value)}>{front ? '切到后置' : '切到前置'}</button>
        {error ? <button type="button" className="secondary-button" onClick={() => setResume(value => value + 1)}>重新打开</button>
          : <button type="button" className="primary-button" disabled={!ready} onClick={capture}>拍摄</button>}
      </div>
    </div>
  </AssistantSettingsSheet>;
}
