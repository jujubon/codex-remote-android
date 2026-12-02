import { expect, test, vi } from "vitest";
import { generateTrainingReview, parseTrainingReview } from "../src/training-review.js";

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
