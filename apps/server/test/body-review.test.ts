import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { bodyReviewHandler, type BodyVisionProvider } from "../src/body-review.js";

async function serve(config: string | undefined, model: typeof fetch, exercise: (url: string) => Promise<void>,
  cloud?: Partial<Record<"antigravity" | "copilot", BodyVisionProvider>>) {
  const handler = bodyReviewHandler(config, model, cloud);
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await exercise(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

describe("private photo review", () => {
  it("sends only the selected JPEGs and approved context to the local model", async () => {
    const report = { observations: "可见变化不明显。", limits: "光线有差异。", next: "下次保持光线相同。" };
    const local = vi.fn<typeof fetch>().mockImplementation(async url => String(url).endsWith("/api/tags")
      ? Response.json({ models: [{ name: "vision:latest", size: 100 }] })
      : Response.json({ response: JSON.stringify(report) }));
    await serve("vision", local, async url => {
      expect(await (await fetch(url)).json()).toEqual({
        available: true, maxPhotos: 6, timeline: true, providers: { local: true, antigravity: false, copilot: false },
      });
      const image = Buffer.from([255, 216, 255, 217]).toString("base64");
      const result = await fetch(url, { method: "POST", body: JSON.stringify({
        dates: ["2026-11-04", "2026-12-02"], images: [image, image], angle: "back",
        training: { sessions: 7, workSets: 98, measurements: [], note: "private context" },
        note: "ordinary note text",
      }) });
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual(report);
      const [target, request] = local.mock.calls.at(-1)!;
      expect(target).toBe("http://127.0.0.1:11434/api/generate");
      const input = JSON.parse(String(request?.body));
      expect(input.images).toEqual([image, image]);
      expect(input.prompt).toContain('"workSets":98');
      expect(input.prompt).not.toMatch(/ordinary note text|private context/);
    });
  });

  it("declines a cloud model without sending photos", async () => {
    const local = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      models: [{ name: "vision:latest", size: 100, remote_host: "https://example.test" }],
    }));
    await serve("vision", local, async url => {
      const result = await fetch(url, { method: "POST", body: "{}" });
      expect(result.status).toBe(409);
      expect(local).toHaveBeenCalledTimes(1);
    });
  });

  it("sends ordered selected photos only to the confirmed cloud provider", async () => {
    const local = vi.fn<typeof fetch>();
    const report = { observations: "变化不明显。", limits: "光线不同。", next: "保持同一位置。" };
    const antigravity = vi.fn(async () => report);
    const copilot = vi.fn(async () => report);
    await serve(undefined, local, async url => {
      const dates = ["2026-09-01", "2026-10-01", "2026-12-01"];
      const images = [1, 2, 3].map(value => Buffer.from([255, 216, value, 255, 217]).toString("base64"));
      const input = { dates, images, angle: "front", provider: "copilot" };
      const post = (body: object) => fetch(url, { method: "POST", body: JSON.stringify(body) });
      expect(await (await fetch(url)).json()).toMatchObject({ providers: { local: false, antigravity: true, copilot: true } });
      expect((await post(input)).status).toBe(400);
      expect(copilot).not.toHaveBeenCalled();
      expect(await (await post({ ...input, cloudConsent: true })).json()).toEqual(report);
      expect(copilot).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify(dates)), expect.any(Object), images, expect.any(AbortSignal));
      expect((await post({ ...input, dates: [...dates].reverse(), cloudConsent: true })).status).toBe(400);
      expect((await post({ ...input, dates: Array(7).fill(dates[0]), images: Array(7).fill(images[0]), cloudConsent: true })).status).toBe(400);
      expect(antigravity).not.toHaveBeenCalled();
      expect(local).not.toHaveBeenCalled();
      expect(await (await post({ ...input, provider: "antigravity", cloudConsent: true })).json()).toEqual(report);
      expect(antigravity).toHaveBeenCalledTimes(1);
      expect(copilot).toHaveBeenCalledTimes(1);
    }, {
      antigravity: { available: async () => true, generate: antigravity },
      copilot: { available: async () => true, generate: copilot },
    });
  });

  it("includes angles with one photo and synthesizes checked reports without resending images", async () => {
    const report = { observations: "可见情况。", limits: "拍摄角度不同。", next: "统一拍摄条件。" };
    const generate = vi.fn(async () => report);
    const photo = Buffer.from([255, 216, 255, 217]).toString("base64");
    const start = "2026-11-01";
    const end = "2026-12-01";
    await serve(undefined, vi.fn<typeof fetch>(), async url => {
      const post = (body: object) => fetch(url, { method: "POST", body: JSON.stringify({ provider: "copilot", cloudConsent: true, ...body }) });
      expect((await post({ kind: "timeline-batch", dates: [start], images: [photo], angle: "side" })).status).toBe(200);
      const parts = [{ angle: "front", start, end, report }, { angle: "side", start, end: start, report }];
      expect((await post({ kind: "timeline-summary", parts, cloudConsent: false })).status).toBe(400);
      expect((await post({ kind: "timeline-summary", parts, images: [photo] })).status).toBe(400);
      expect((await post({ kind: "timeline-summary", parts: Array(9).fill(parts[0]) })).status).toBe(400);
      expect(await (await post({ kind: "timeline-summary", parts })).json()).toEqual(report);
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate).toHaveBeenLastCalledWith(expect.stringContaining(JSON.stringify(parts)), expect.any(Object), [], expect.any(AbortSignal));
    }, { copilot: { available: async () => true, generate } });
  });
});
