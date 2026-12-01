export const maxDictationSeconds = 30;
const sampleRate = 16_000;

export function wavDictation(samples: Float32Array): Blob {
  const count = Math.min(samples.length, sampleRate * maxDictationSeconds);
  const buffer = new ArrayBuffer(44 + count * 2);
  const data = new DataView(buffer);
  for (const [offset, name] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
    for (let index = 0; index < name.length; index++) data.setUint8(offset + index, name.charCodeAt(index));
  }
  data.setUint32(4, buffer.byteLength - 8, true);
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  data.setUint32(40, count * 2, true);
  for (let index = 0; index < count; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index]!));
    data.setInt16(44 + index * 2, sample * (sample < 0 ? 32768 : 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function appendDictation(draft: string, text: string, limit = Infinity) {
  const transcript = text.trim();
  if (!transcript) return draft;
  const separator = draft && !/\s$/.test(draft) ? ' ' : '';
  const available = limit - draft.length - separator.length;
  return available > 0 ? draft + separator + transcript.slice(0, available) : draft;
}

export async function encodeDictation(recording: Blob) {
  // decodeAudioData resamples WebView's MediaRecorder output to this context's rate.
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const decoded = await decoder.decodeAudioData(await recording.arrayBuffer());
  if (decoded.length < sampleRate / 5) throw new Error('录音太短，请按住说话。');
  const samples = decoded.getChannelData(0);
  const wav = wavDictation(samples);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取录音，请重试。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.readAsDataURL(wav);
  });
}
