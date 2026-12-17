import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";

type Meter = { month: string; day: number; bytes: number; today: number };
const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
export class EmqxTraffic {
  private data?: Meter;
  private dirty = false;
  private timer?: NodeJS.Timeout;
  private path?: string;
  constructor(directory?: string, private now = () => new Date()) {
    if (!directory) return;
    this.path = join(directory, "emqx-traffic.json");
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      if (valid(saved.bytes) && valid(saved.today) && saved.today <= saved.bytes && valid(saved.day))
        this.data = saved;
    } catch { /* No previous estimate. */ }
  }
  private current() {
    const d = this.now();
    const month = d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2, "0");
    const day = d.getDate();
    if (this.data?.month !== month) this.data = { month, day, bytes: 0, today: 0 };
    if (this.data.day !== day) Object.assign(this.data, { day, today: 0 });
    return this.data;
  }
  snapshot() { return { ...this.current() }; }
  // Estimate both broker legs from the PC's view, including topic, QoS and TLS overhead.
  packet(size: number) { this.add(2 * (size + 200)); }
  add(amount: number) {
    if (!valid(amount)) return;
    const data = this.current();
    data.bytes += amount;
    data.today += amount;
    this.dirty = true;
    if (this.path && !this.timer)
      this.timer = setTimeout(() => this.flush(), 15000).unref();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty || !this.path) return;
    try {
      writeFileSync(this.path + ".tmp", JSON.stringify(this.current()), { mode: 0o600 });
      renameSync(this.path + ".tmp", this.path);
      this.dirty = false;
    } catch { console.warn("[emqx] Traffic estimate could not be saved."); }
  }
}

let meter: EmqxTraffic | undefined;
export function setTrafficMeter(next?: EmqxTraffic) {
  meter?.flush();
  meter = next;
}
export function emqxTraffic() { return meter?.snapshot(); }
