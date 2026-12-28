// Matching a spoken name to a typed one. "Pooja" is also written Puja, and
// "Kavita" Kavitha, so names are compared by how they sound.

export function soundOf(name: string): string {
  return name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, '')
    .replace(/ph/g, 'f').replace(/(?<=[bcdgjkstz])h/g, '').replace(/w/g, 'v').replace(/z/g, 'j').replace(/q|ck/g, 'k').replace(/x/g, 'ks')
    .replace(/ee|y/g, 'i').replace(/oo/g, 'u').replace(/(.)\1+/g, '$1').replace(/h\b/g, '').replace(/\s+/g, ' ').trim();
}

/** Does what she said fit this name? Every word she said must start a word of the name. */
export function sameName(said: string, name: string | null | undefined): boolean {
  if (!name) return false;
  const words = soundOf(said).split(' ').filter((w) => w && w !== 'ji');
  const parts = soundOf(name).split(' ');
  return words.length > 0 && words.every((w) => parts.some((p) => p === w || (w.length >= 3 && p.startsWith(w))));
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** The nearest names, for "did you mean…?". */
export function closestNames(said: string, names: (string | null)[], n = 6): string[] {
  const s = soundOf(said);
  const far = (name: string) => Math.min(...soundOf(name).split(' ').concat(soundOf(name)).map((p) => distance(s, p)));
  return [...new Set(names.filter((x): x is string => Boolean(x)))].map((x) => [far(x), x] as const).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, x]) => x);
}
