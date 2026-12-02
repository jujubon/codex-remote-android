import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { bodyReviewHandler } from "../src/body-review.js";

async function serve(config: string | undefined, model: typeof fetch, exercise: (url: string) => Promise<void>) {
  const handler = bodyReviewHandler(config, model);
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
      expect(await (await fetch(url)).json()).toEqual({ available: true });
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
});
