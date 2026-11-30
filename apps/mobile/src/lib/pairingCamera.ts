import { parsePairingInvite } from './devicePairing';

type PairingInvite = ReturnType<typeof parsePairingInvite>;
const mediaPermissionErrors = new Set(['NotAllowedError', 'PermissionDeniedError', 'SecurityError']);

export function cameraErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (mediaPermissionErrors.has(error.name)) return '请允许使用相机，或从相册选择二维码。';
    if (error.name === 'NotReadableError') return '相机暂不可用，请关闭其他正在使用相机的应用后重试。';
  }
  return '当前无法使用相机，可以从相册选择二维码。';
}

export async function scanPairingCamera(video: HTMLVideoElement, signal: AbortSignal, onReady: () => void,
  onUnrecognized: () => void): Promise<PairingInvite | undefined> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 }, height: { ideal: 720 } },
  });
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) video.srcObject = null;
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) return;
    video.srcObject = stream;
    const [{ default: decode }] = await Promise.all([import('jsqr'), video.play()]);
    if (signal.aborted) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Camera frame unavailable');
    const frameContext = context;
    onReady();

    let timer = 0;
    let lastFrameTime = -1;
    return await new Promise<PairingInvite | undefined>((resolve, reject) => {
      const cleanup = () => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', canceled);
        track?.removeEventListener('ended', ended);
      };
      const canceled = () => { cleanup(); resolve(undefined); };
      const ended = () => { cleanup(); reject(new Error('Camera disconnected')); };
      const track = stream.getVideoTracks()[0];
      function readFrame() {
        try {
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth && video.currentTime !== lastFrameTime) {
            lastFrameTime = video.currentTime;
            const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
            const width = Math.max(1, Math.round(video.videoWidth * scale));
            const height = Math.max(1, Math.round(video.videoHeight * scale));
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            frameContext.drawImage(video, 0, 0, width, height);
            const pixels = frameContext.getImageData(0, 0, width, height);
            const qr = decode(pixels.data, width, height, { inversionAttempts: 'dontInvert' });
            if (qr) {
              try {
                const invite = parsePairingInvite(qr.data);
                cleanup();
                resolve(invite);
                return;
              } catch { onUnrecognized(); }
            }
          }
          timer = window.setTimeout(readFrame, 150);
        } catch (error) {
          cleanup();
          reject(error);
        }
      }
      signal.addEventListener('abort', canceled, { once: true });
      track?.addEventListener('ended', ended, { once: true });
      if (track?.readyState !== 'live') ended();
      else readFrame();
    });
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
