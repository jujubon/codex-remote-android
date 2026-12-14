import { expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrainingReviewText, trainingAnalysisSnapshot, trainingVerdict, type TrainingReviewInput } from "@codex-mobile/protocol";
import { generateTrainingReview, parseTrainingReview, trainingReviewHandler } from "../src/training-review.js";

const input = {
  period: "day", start: "2026-12-02", end: "2026-12-02",
  current: {
    days: 1, sessions: 1, workSets: 1, minutes: 32,
    parts: ["chest", "back", "shoulders", "legs"].map(part => ({
      part, sessions: part === "chest" ? 1 : 0, workSets: part === "chest" ? 1 : 0,
    })),
  },
  movements: [{ name: "卧推", load: "weight", latest: { date: "2026-12-02", reps: 8, weight: 50 } }],
};

test("passes only validated period totals and movement comparisons to the generator", async () => {
  const parsed = parseTrainingReview({ ...input, prompt: "extra instruction", identifier: "private record id" });
  expect(parsed).toBeDefined();
  const report = { summary: "记录了 1 次胸部训练。", progress: "卧推 50 kg × 8。", next: "下次记录同动作工作组。" };
  const generate = vi.fn(async (_prompt: string) => report);
  await expect(generateTrainingReview(parsed!, generate)).resolves.toEqual(report);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(generate.mock.calls[0]![0]).toContain("卧推");
  expect(generate.mock.calls[0]![0]).not.toContain("private record id");
});

test("rejects malformed dates, unbounded movement lists and incompatible loads", () => {
  expect(parseTrainingReview({ ...input, start: "2026-11-31" })).toBeUndefined();
  expect(parseTrainingReview({ ...input, movements: Array(17).fill(input.movements[0]) })).toBeUndefined();
  expect(parseTrainingReview({ ...input, movements: [{ ...input.movements[0], load: "bodyweight" }] })).toBeUndefined();
});

test("rejects incomplete model output", async () => {
  await expect(generateTrainingReview(parseTrainingReview(input)!, async () => ({ summary: "只返回一项" }))).rejects.toThrow();
});

test("retries a schema-shaped process response and only returns the actual report", async () => {
  const generate = vi.fn<(_prompt: string, _schema: object) => Promise<unknown>>()
    .mockResolvedValueOnce({
      summary: "已按要求生成包含 summary、progress 与 next 字段的简体中文 JSON。",
      progress: "已完成训练日志统计分析与文本生成，未调用任何外部资源。",
      next: "输出最终简体中文分析结果。",
    });
  const report = { summary: "当天练胸，完成 1 个工作组。", progress: "卧推记录为 50 kg × 8。", next: "下次记下相同重量的次数。" };
  generate.mockResolvedValueOnce(report);
  await expect(generateTrainingReview(parseTrainingReview(input)!, generate)).resolves.toEqual(report);
  expect(generate).toHaveBeenCalledTimes(2);
});

test("forwards only limited profile context, scoped measurements, and matching work sets", () => {
  const body = { weightKg: { current: { average: 68, samples: 2, values: [67, 69] } } };
  const context = { goal: "recomposition", experienceMonths: 2, sex: "male", heightCm: 180, body };
  const daily = parseTrainingReview({ ...input, context,
    movements: [{ ...input.movements[0], latestSets: [{ weight: 50, reps: 8 }, { weight: 50, reps: 7 }] }] });
  expect(daily?.context).toEqual({ goal: "recomposition", experienceMonths: 2 });
  expect(daily?.movements[0]?.latestSets).toEqual([{ weight: 50, reps: 8 }, { weight: 50, reps: 7 }]);
  const weekly = parseTrainingReview({ ...input, period: "week", context });
  expect(weekly?.context).toEqual({ goal: "recomposition", experienceMonths: 2,
    body: { weightKg: { current: { average: 68, samples: 2 } } } });
});

test("comprehensive review grounds the outcome in matched lifts and includes only validated body and photo evidence", async () => {
  const strength = (name: string, load: string, latest: [number, number], previous: [number, number]) => ({
    name, load, latest: { date: "2026-12-02", weight: latest[0], reps: latest[1] },
    previous: { date: "2026-11-28", weight: previous[0], reps: previous[1] },
  });
  const photos = { start: "2026-11-08", end: "2026-12-02", count: 4, observations: "照片中站姿不同。",
    limits: "光线不一致。", images: ["private fixture"] };
  const sample = (average: number) => ({ current: { average, samples: 1 } });
  const parsed = parseTrainingReview({ ...input, format: 2, context: {
    goal: "recomposition", body: { armCm: sample(32.4), chestCm: sample(96.5), waistCm: sample(999) }, photos,
  }, movements: [
    strength("引体向上", "assistance", [20, 8], [25, 8]),
    strength("卧推", "weight", [50, 7], [50, 8]),
    strength("深蹲", "weight", [80, 6], [70, 10]),
    strength("划船", "weight", [45, 10], [45, 10]),
  ] })!;
  expect(trainingVerdict(parsed.movements)).toEqual({ status: "mixed", improved: 1, declined: 1, steady: 1, unclear: 1 });
  expect(parsed.context?.body).toMatchObject({ armCm: sample(32.4), chestCm: sample(96.5), waistCm: undefined });
  expect(parsed.context?.photos).not.toHaveProperty("images");
  const text = { summary: "完成胸部训练。", progress: "同重量卧推少做 1 次。", next: "下次用相同重量复测。",
    body: "臂围录入 32.4 cm。", photos: "光线不同。", limitations: "围度只有一条记录。" };
  const generate = vi.fn(async (_prompt: string, _schema: object) => text);
  const report = await generateTrainingReview(parsed, generate);
  expect(readTrainingReviewText(JSON.parse(JSON.stringify(report)))).toEqual(report);
  expect(report.verdict?.status).toBe("mixed");
  expect(generate.mock.calls[0]![0]).toContain("每期至少两条");
  expect(generate.mock.calls[0]![0]).not.toContain("private fixture");
  expect(parseTrainingReview({ ...input, format: 2, context: { photos: { ...photos, end: "2026-12-06" } } })).toBeUndefined();
  const withObservation = (end: string) => parseTrainingReview({ ...input, format: 2, context: {
    photos: { ...photos, start: "2026-10-25", end },
  } });
  expect(withObservation("2026-11-02")?.context?.photos?.end).toBe("2026-11-02");
  expect(withObservation("2026-11-01")).toBeUndefined();
});

test("reuses reports after reconnecting and restarting, and regenerates for edited training data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "training-report-test-"));
  const report = { summary: "完成胸部训练。", progress: "卧推 50 kg × 8。", next: "下次继续记录工作组。" };
  const open = vi.fn(async () => async () => report);
  const unavailable = vi.fn(async () => undefined);
  const noRoute = vi.fn(async () => { throw new Error("unexpected live model call"); });
  const requestInput = { ...input, period: "week" } as TrainingReviewInput;
  const snapshot = createHash("sha256").update(trainingAnalysisSnapshot(requestInput)).digest("hex");
  const request = (url: string, body: object, path = "/", device = "phone") => fetch(url + path, {
    method: "POST", body: JSON.stringify(body), headers: { "x-test-device": device },
  });

  async function run(openModel: typeof open | typeof unavailable, check: (url: string) => Promise<void>) {
    const handler = trainingReviewHandler(dir, noRoute, openModel, async () => report);
    const server = createServer((req, res) => {
      const device = String(req.headers["x-test-device"]);
      void handler(req, res, device, req.url === "/saved", device === "owner");
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    try { await check(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
    finally { await new Promise<void>(done => server.close(() => done())); }
  }

  try {
    await run(open, async url => {
      const responses = await Promise.all([request(url, requestInput), request(url, requestInput)]);
      for (const response of responses) expect(await response.json()).toEqual(report);
      expect(open).toHaveBeenCalledTimes(1);
      const changed = await request(url, { ...requestInput, current: { ...requestInput.current, minutes: 36 } });
      expect(changed.status).toBe(200);
      expect(open).toHaveBeenCalledTimes(2);
      const noCopilot = await request(url, { ...requestInput, provider: "auto" }, "/", "guest");
      expect(noCopilot.status).toBe(409);
      expect(open).toHaveBeenCalledTimes(2);
      const withCopilot = await request(url, { ...requestInput, provider: "auto" }, "/", "owner");
      expect(await withCopilot.json()).toEqual(report);
      expect(open).toHaveBeenLastCalledWith("auto", undefined, dir, expect.any(AbortSignal), noRoute, "direct", expect.any(Function));
      expect(open).toHaveBeenCalledTimes(3);
    });
    await run(unavailable, async url => {
      expect(await (await request(url, { ...requestInput, end: "2026-12-03" })).json()).toEqual(report);
      expect(await (await request(url, { snapshot }, "/saved")).json()).toEqual({ report });
      expect(await (await request(url, { snapshot }, "/saved", "other-phone")).json()).toEqual({ report: null });
      expect(unavailable).not.toHaveBeenCalled();
    });
    const stored = await readFile(join(dir, "training-reports.json"), "utf8");
    expect(stored).not.toContain('"movements"');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
