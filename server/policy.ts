export const hourMs = 3_600_000;
export type Gate = { hour: number; used: number; next: number; limit: number };
export function forecast(start: number, count: number, delay: number, hourly: number, sender: Gate) {
  const batch = { hour: -1, used: 0, next: start, limit: hourly };
  const gates = [{ ...sender }, batch];
  const windows: { first: number; last: number; count: number }[] = [];
  for (let i = 0; i < count; i++) {
    const time = availableAt(batch.next, gates);
    const hour = Math.floor(time / hourMs);
    for (const gate of gates) {
      gate.used = gate.hour === hour ? gate.used + 1 : 1;
      gate.hour = hour;
      gate.next = time + delay;
    }
    const previous = windows.at(-1);
    if (previous && Math.floor(previous.first / hourMs) === hour) {
      previous.last = time;
      previous.count++;
    } else windows.push({ first: time, last: time, count: 1 });
  }
  return windows;
}
export function availableAt(now: number, gates: Gate[]) {
  const hour = Math.floor(now / hourMs);
  return Math.max(
    now,
    ...gates.map((g) =>
      Math.max(
        g.next,
        g.hour === hour && g.used >= g.limit ? (hour + 1) * hourMs : now,
      ),
    ),
  );
}
