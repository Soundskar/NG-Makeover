/** How many days of videos stay in the app. */
export const KEEP = 14;

/** A real day such as 2026-12-30, or null. */
export function realDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
}

/** The files to remove: every file of a day older than the newest KEEP days. */
export function tooOld(names: string[], keep = KEEP): string[] {
  const days = [...new Set(names.map((n) => n.slice(0, 10)).filter((d) => realDay(d)))].sort().reverse();
  const last = new Set(days.slice(keep));
  return names.filter((n) => last.has(n.slice(0, 10)));
}
