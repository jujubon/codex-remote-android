// Shared with the existing system power observer. Do not equate a user's
// reduced-motion preference with low power or persist a battery level.
let saving = false;
const listeners = new Set<() => void>();

export function setPowerSaving(next: boolean) {
  if (saving === next) return;
  saving = next;
  for (const changed of listeners) changed();
}

export function onPowerChange(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

export function linkIntervals(idle: boolean, economical = saving) {
  return idle
    ? { heartbeat: economical ? 40_000 : 30_000, lan: economical ? 45_000 : 30_000 }
    : { heartbeat: 20_000, lan: 10_000 };
}

export function statusInterval(watching: boolean, failures: number, economical = saving) {
  if (watching) return 5_000;
  if (failures) return Math.min(economical ? 60_000 : 30_000, 5_000 * 2 ** Math.min(4, Math.max(0, failures - 2)));
  return economical ? 120_000 : 60_000;
}
