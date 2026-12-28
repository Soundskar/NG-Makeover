// Decides, while the assistant is talking, whether a sound is her or just the room.
// Gemini stops talking at any voice it hears. In a busy salon that would be every
// client and hair dryer, so quiet sounds are held back until they are clearly as
// loud as she is and last a moment. Nothing she says is lost: the held-back sound
// is sent along once it passes.

const QUIETEST = 0.012;
const LOUDEST_BAR = 0.09;
/** Pieces in a row, 40 ms each, before it counts as her. */
const IN_A_ROW = 4;
/** Sound kept from just before, so the start of her first word isn't cut off. */
const KEEP = 10;

export function loudness(pcm: Int16Array): number {
  let s = 0;
  for (const x of pcm) s += (x / 32768) ** 2;
  return pcm.length ? Math.sqrt(s / pcm.length) : 0;
}

export class Nearby {
  /** About how loud she is, learnt while the assistant is quiet. */
  private hers = 0;
  private held: ArrayBuffer[] = [];
  private run = 0;
  private open = false;

  /** What to send for this piece of sound. A held-back piece goes as silence. */
  pass(piece: ArrayBuffer, assistantTalking: boolean): ArrayBuffer[] {
    const loud = loudness(new Int16Array(piece));
    if (!assistantTalking) {
      this.hers = Math.max(this.hers * 0.998, loud);
      this.held = [];
      this.run = 0;
      this.open = false;
      return [piece];
    }
    if (this.open) return [piece];
    // A third of her loudest is still ordinary speech from her; across the room is quieter.
    const bar = Math.min(LOUDEST_BAR, Math.max(QUIETEST, this.hers * 0.35));
    this.run = loud >= bar ? this.run + 1 : Math.max(0, this.run - 1);
    this.held.push(piece);
    if (this.run >= IN_A_ROW) {
      this.open = true;
      const all = this.held;
      this.held = [];
      return all;
    }
    if (this.held.length > KEEP) this.held.shift();
    return [new ArrayBuffer(piece.byteLength)];
  }
}
