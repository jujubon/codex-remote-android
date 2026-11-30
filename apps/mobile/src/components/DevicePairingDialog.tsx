import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { afterDialogClose } from '../lib/dialogMotion';
import { saveRemoteConfig, type RemoteConfig } from '../lib/configStore';
import { pairingRequest, preparePairing, readPairingImage } from '../lib/devicePairing';
import { cameraErrorMessage, scanPairingCamera } from '../lib/pairingCamera';
import { CloseIcon, QrCodeIcon } from './Icons';

type Candidate = Awaited<ReturnType<typeof preparePairing>>;

export function DevicePairingDialog({ onClose, onPaired }: { onClose: () => void; onPaired: (config: RemoteConfig) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const activeCamera = useRef<AbortController>(null);
  const canceled = useRef(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraHint, setCameraHint] = useState('');
  const [candidate, setCandidate] = useState<Candidate>();
  const [name, setName] = useState('我的手机');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finish = useRef(onPaired);
  useEffect(() => { finish.current = onPaired; }, [onPaired]);
  useEffect(() => {
    canceled.current = false;
    if (!dialog.current?.open) dialog.current?.showModal();
    return () => { canceled.current = true; };
  }, []);

  useEffect(() => {
    const preview = video.current;
    if (!cameraEnabled || !preview || candidate) return;
    function whenVisible() {
      activeCamera.current?.abort();
      activeCamera.current = null;
      setCameraReady(false);
      if (document.hidden || canceled.current || !preview) return;
      const controller = new AbortController();
      activeCamera.current = controller;
      setCameraHint('');
      void scanPairingCamera(preview, controller.signal, () => setCameraReady(true),
        () => setCameraHint('请扫描电脑「设备配对」窗口中的二维码。')).then(async invite => {
        if (!invite || controller.signal.aborted || canceled.current) return;
        const prepared = await preparePairing(invite);
        if (!controller.signal.aborted && !canceled.current) setCandidate(prepared);
      }).catch(failure => {
        if (controller.signal.aborted || canceled.current) return;
        setCameraEnabled(false);
        setCameraReady(false);
        setCameraHint(cameraErrorMessage(failure));
      });
    }
    const start = window.setTimeout(whenVisible, 0);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      window.clearTimeout(start);
      document.removeEventListener('visibilitychange', whenVisible);
      activeCamera.current?.abort();
      activeCamera.current = null;
    };
  }, [cameraEnabled, candidate]);

  async function readImage(image?: File) {
    if (!image || busy) return;
    activeCamera.current?.abort();
    setCameraEnabled(false);
    setCameraReady(false);
    setCameraHint('');
    setBusy(true);
    setError('');
    try {
      const decoded = await readPairingImage(image);
      const prepared = await preparePairing(decoded);
      if (!canceled.current) setCandidate(prepared);
    } catch (failure) {
      if (!canceled.current) setError(failure instanceof Error ? failure.message : '读取二维码失败，请重新选择。');
    } finally { setBusy(false); }
  }

  async function claim(event: FormEvent) {
    event.preventDefault();
    if (!candidate || busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const result = await pairingRequest(candidate.serverUrl, 'claim', {
        body: { code: candidate.code, label: name.trim(), tokenDigest: candidate.tokenDigest },
      });
      if (!result.confirmation || !/^\d{6}$/.test(result.confirmation)) throw new Error('电脑未返回核对码，请重新扫码。');
      if (!canceled.current) setConfirmation(result.confirmation);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '配对请求未完成，请重试。');
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!candidate || !confirmation) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function check() {
      if (!candidate || controller.signal.aborted) return;
      try {
        const result = await pairingRequest(candidate.serverUrl, 'status', { token: candidate.token, signal: controller.signal });
        if (controller.signal.aborted || canceled.current) return;
        if (result.stage === 'approved') {
          const config = await saveRemoteConfig({ serverUrl: candidate.serverUrl, pairingToken: candidate.token });
          if (!controller.signal.aborted && !canceled.current) finish.current(config);
        } else if (result.stage === 'pending') {
          timer = window.setTimeout(() => void check(), 2000);
        } else throw new Error('电脑已取消配对，请重新扫码。');
      } catch (failure) {
        if (!controller.signal.aborted && !canceled.current) {
          setError(failure instanceof Error ? failure.message : '状态读取失败，请重试。');
        }
      }
    }
    timer = window.setTimeout(() => void check(), 750);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [candidate, confirmation]);

  function reset() {
    setConfirmation('');
    setCandidate(undefined);
    setError('');
    setCameraReady(false);
    setCameraHint('');
    setCameraEnabled(true);
  }

  function stopScanning() {
    canceled.current = true;
    activeCamera.current?.abort();
  }

  return createPortal(<dialog ref={dialog} className="session-dialog startup-update-dialog device-pairing-dialog"
    aria-labelledby="pairing-title" onCancel={stopScanning} onClose={event => {
      stopScanning();
      afterDialogClose(event, onClose);
    }}>
    <form className="startup-update-sheet setup-form pairing-sheet" onSubmit={claim}>
      <header className="pairing-header">
        <span className="startup-update-icon" aria-hidden="true"><QrCodeIcon /></span>
        <h2 id="pairing-title">扫码配对</h2>
        <button type="button" className="nav-icon-button" aria-label="关闭扫码配对"
          onClick={() => { stopScanning(); dialog.current?.close(); }}><CloseIcon /></button>
      </header>
      {!candidate ? <>
        <p>在电脑上打开「设备配对」，将二维码对准取景框。</p>
        <div className="pairing-camera" data-ready={cameraReady}>
          <video ref={video} playsInline muted aria-hidden="true" />
          <div className="pairing-reticle" aria-hidden="true"><i /><i /><i /><i /></div>
          {!cameraReady && <span role="status">{busy ? '正在识别图片…' : cameraEnabled ? '正在打开相机…' : '相机未开启'}</span>}
        </div>
        {cameraHint && <p className="pairing-hint" role="status">{cameraHint}</p>}
        <input ref={file} type="file" accept="image/*" hidden
          onChange={event => { void readImage(event.target.files?.[0]); event.target.value = ''; }} />
        <div className="startup-update-buttons">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => file.current?.click()}>从相册选取</button>
          {!cameraEnabled && <button type="button" className="primary-button" disabled={busy}
            onClick={() => { setError(''); setCameraEnabled(true); }}>重新打开相机</button>}
        </div>
      </> : confirmation ? <>
        <p>请确认电脑显示相同的核对码，然后在电脑上选择权限并批准。</p>
        <output className="pairing-code" aria-label="配对核对码">{confirmation}</output>
        <p role="status">{error ? '配对尚未完成' : '等待电脑确认…'}</p>
        {error && <button type="button" className="secondary-button" onClick={reset}>重新扫码</button>}
      </> : <>
        <p className="pairing-endpoint">{candidate.serverUrl}</p>
        <label><span>设备名称</span><input value={name} maxLength={48} required
          enterKeyHint="go" onChange={event => setName(event.target.value)} /></label>
        <div className="startup-update-buttons">
          <button type="button" className="secondary-button" disabled={busy} onClick={reset}>重新扫码</button>
          <button type="submit" className="primary-button" disabled={busy || !name.trim()}>{busy ? '正在申请…' : '申请配对'}</button>
        </div>
      </>}
      {error && <p className="confirmation-error" role="alert">{error}</p>}
    </form>
  </dialog>, document.body);
}
