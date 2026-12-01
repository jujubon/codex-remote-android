import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { encodeDictation, maxDictationSeconds } from '../lib/dictation';
import { ConfirmationDialog } from './ConfirmationDialog';
import { MicrophoneIcon } from './Icons';

type Take = {
  pointer?: number;
  startY: number;
  cancelled: boolean;
  timer?: number;
  recorder?: MediaRecorder;
  audio?: Blob;
};
const consentKey = 'codex.remote.doubao-dictation-allowed';

function stopTracks(recorder: MediaRecorder) {
  for (const track of recorder.stream.getTracks()) track.stop();
}

export function DictationButton({ config, disabled, onText }: {
  config: RemoteConfig; disabled?: boolean; onText: (text: string) => void;
}) {
  const [consent, setConsent] = useState(() => {
    try { return localStorage.getItem(consentKey) === 'yes'; } catch { return false; }
  });
  const [help, setHelp] = useState(false);
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'limit' | 'cancel' | 'converting'>('idle');
  const [message, setMessage] = useState('');
  const take = useRef<Take | null>(null);
  const mounted = useRef(false);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  function finish(cancel: boolean) {
    const current = take.current;
    if (!current) return;
    take.current = null;
    window.clearTimeout(current.timer);
    current.cancelled = cancel || !current.recorder;
    if (current.recorder?.state === 'recording') current.recorder.stop();
    if (current.recorder) stopTracks(current.recorder);
    if (mounted.current) setState(current.cancelled ? 'idle' : 'converting');
    if (!current.cancelled && current.audio && mounted.current) void transcribe(current.audio);
  }

  useEffect(() => {
    mounted.current = true;
    const suspend = () => { if (document.hidden) finish(true); };
    document.addEventListener('visibilitychange', suspend);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', suspend);
      finish(true);
    };
  }, []);

  useEffect(() => { if (disabled) finish(true); }, [disabled]);

  async function prepare() {
    const result = await deviceRequest<{ configured: boolean }>(config, 'voice/dictation');
    if (!result.configured) throw new Error('请在电脑上运行 Set-DoubaoVoice.cmd 配置豆包 API Key，然后重启配套服务。');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
    stream.getTracks().forEach(track => track.stop());
    try { localStorage.setItem(consentKey, 'yes'); } catch { /* Consent still applies to this component. */ }
    setConsent(true);
    setMessage('已启用。按住说话，松开转文字。');
  }

  async function begin(pointer?: number, startY = 0) {
    if (take.current || disabled || state !== 'idle') return;
    if (!consent) { setHelp(true); return; }
    const recording: Take = { pointer, startY, cancelled: false };
    take.current = recording;
    setMessage('');
    setState('starting');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
      if (take.current !== recording) { stream.getTracks().forEach(track => track.stop()); return; }
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => {
        if (take.current === recording) finish(true);
        if (mounted.current) setMessage('录音中断，请重试。');
      };
      recorder.onstop = () => {
        const audio = new Blob(chunks, { type: recorder.mimeType });
        if (take.current === recording) recording.audio = audio;
        else if (!recording.cancelled && mounted.current) void transcribe(audio);
      };
      recorder.start();
      recording.recorder = recorder;
      recording.timer = window.setTimeout(() => {
        if (take.current !== recording || recorder.state !== 'recording') return;
        recorder.stop();
        stopTracks(recorder);
        setState(recording.cancelled ? 'cancel' : 'limit');
      }, maxDictationSeconds * 1000);
      setState('recording');
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      if (take.current === recording) {
        finish(true);
        setMessage('无法使用麦克风，请检查系统权限后再试。');
      }
    }
  }

  async function transcribe(blob: Blob) {
    try {
      const audio = await encodeDictation(blob);
      if (!mounted.current) return;
      const result = await deviceRequest<{ text: string }>(config, 'voice/dictation', { audio });
      if (!mounted.current) return;
      if (typeof result.text === 'string' && result.text.trim()) {
        onTextRef.current(result.text);
        setMessage('');
      } else setMessage('没有识别到文字，请再说一次。');
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message : '语音转写失败，请重新录制。');
    } finally {
      if (mounted.current) setState('idle');
    }
  }

  function end(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const recording = take.current;
    if (recording?.pointer === event.pointerId) {
      finish(cancelled || event.clientY < recording.startY - 52);
    }
  }

  const status = state === 'recording' ? '正在录音 · 松开转文字，上滑取消'
    : state === 'limit' ? '已录满 30 秒 · 松开转文字，上滑取消'
    : state === 'cancel' ? '松开取消' : state === 'starting' ? '正在打开麦克风…'
      : state === 'converting' ? '豆包正在转写…' : message;
  if (typeof MediaRecorder === 'undefined' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;

  return <>
    <button className="dictation-button" type="button" disabled={disabled || state === 'converting'}
      aria-label="按住语音转文字" title="按住说话，松开转文字" data-state={state}
      onContextMenu={event => event.preventDefault()}
      onPointerDown={event => {
        if (!consent || !event.isPrimary || event.button !== 0 || state !== 'idle' || take.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        void begin(event.pointerId, event.clientY);
      }}
      onPointerMove={event => {
        const recording = take.current;
        if (recording?.pointer !== event.pointerId || !recording.recorder) return;
        const cancelled = event.clientY < recording.startY - 52;
        if (cancelled === recording.cancelled) return;
        recording.cancelled = cancelled;
        setState(cancelled ? 'cancel' : recording.recorder.state === 'inactive' ? 'limit' : 'recording');
      }}
      onPointerUp={event => end(event, false)}
      onPointerCancel={event => end(event, true)}
      onLostPointerCapture={event => end(event, true)}
      onClick={event => {
        if (!consent) setHelp(true);
        else if (event.detail === 0) {
          if (take.current) finish(false);
          else void begin();
        } else if (!take.current && state === 'idle') setMessage('按住麦克风说话，松开转文字。');
      }}><MicrophoneIcon /></button>
    <span className="dictation-status" role="status" data-state={state}>{status}</span>
    {help && <ConfirmationDialog title="启用豆包语音转文字？" icon={<MicrophoneIcon />}
      confirmLabel="启用麦克风" pendingLabel="正在启用…" onClose={() => setHelp(false)} onConfirm={async () => {
        try { await prepare(); }
        catch (error) {
          if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'NotFoundError')) {
            throw new Error('请在系统设置中允许本 App 使用麦克风。');
          }
          throw error;
        }
      }}>
      <p>松手后，录音经已配对的电脑发送给火山引擎豆包。转成的文字会填进草稿，你可以编辑后再发送。</p>
    </ConfirmationDialog>}
  </>;
}
