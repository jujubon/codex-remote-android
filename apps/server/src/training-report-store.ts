import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readTrainingReviewText, type TrainingReviewText } from "@codex-mobile/protocol";

const reportLimit = 1500;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const reportKey = (device: string, snapshot: string) => digest(`training-report-v1:${device}:${snapshot}`);

export class TrainingReportStore {
  private reports?: Promise<Map<string, TrainingReviewText>>;

  constructor(private readonly file: string) {}

  async read(device: string, snapshot: string) {
    return (await this.load()).get(reportKey(device, snapshot));
  }

  async save(device: string, snapshot: string, report: TrainingReviewText) {
    const reports = await this.load();
    const key = reportKey(device, snapshot);
    const updated = Object.fromEntries([...reports, [key, report]].slice(-reportLimit));
    const temporary = this.file + "." + randomUUID() + ".tmp";
    await mkdir(dirname(this.file), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(updated), { flag: "wx", mode: 0o600 });
      await rename(temporary, this.file);
      this.reports = Promise.resolve(new Map(Object.entries(updated)));
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private load() {
    this.reports ??= this.readFile().catch(error => {
      this.reports = undefined;
      throw error;
    });
    return this.reports;
  }

  private async readFile() {
    const saved = await readFile(this.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return "{}";
    });
    const data: unknown = JSON.parse(saved);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid training report store");
    const reports = new Map<string, TrainingReviewText>();
    for (const [key, value] of Object.entries(data).slice(-reportLimit)) {
      if (!/^[a-f0-9]{64}$/.test(key)) continue;
      const report = readTrainingReviewText(value);
      if (report) reports.set(key, report);
    }
    return reports;
  }
}
