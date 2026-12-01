import { expect, test, vi } from "vitest";
import { parseDictationAudio, transcribeDoubao } from "../src/doubao-dictation.js";

function audioFixture() {
  const wav = Buffer.alloc(6444);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

test("validates the bounded PCM WAV format before sending audio", () => {
  const wav = audioFixture();
  expect(parseDictationAudio(wav.toString("base64"))).toBeDefined();
  wav.writeUInt32LE(44100, 24);
  expect(parseDictationAudio(wav.toString("base64"))).toBeUndefined();
  expect(parseDictationAudio("https://example.org/test.wav")).toBeUndefined();
});

test("uses the fixed Doubao endpoint and returns only trimmed text", async () => {
  const audio = audioFixture().toString("base64");
  const fetchVoice = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ result: { text: " 测试语音。 " } }, { headers: { "X-Api-Status-Code": "20000000" } }));
  expect(await transcribeDoubao("synthetic-key", audio, new AbortController().signal, fetchVoice)).toBe("测试语音。");
  const [url, options] = fetchVoice.mock.calls[0]!;
  expect(url).toBe("https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash");
  expect(new Headers(options?.headers).get("X-Api-Key")).toBe("synthetic-key");
  expect(options?.redirect).toBe("error");
  expect(JSON.parse(String(options?.body)).audio).toEqual({ data: audio });
});

test("returns an empty transcript for silent audio", async () => {
  const fetchVoice = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { headers: { "X-Api-Status-Code": "20000003" } }));
  expect(await transcribeDoubao("synthetic-key", "audio", new AbortController().signal, fetchVoice)).toBe("");
});
