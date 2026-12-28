// The safety catch on sending. The assistant can ask to send, but the app only
// agrees if it heard a clear yes itself, after the draft was read out.

const YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'yes', 'yeah', 'yep', 'ok', 'okay', 'bhejo', 'bhejdo', 'send',
  'हाँ', 'हां', 'हा', 'हाँजी', 'हांजी', 'यस', 'ओके', 'भेजो', 'भेजदो', 'सेंड']);
const YES_PHRASE = /(^| )(bhej (do|dijiye|dijie|dena|de)|theek hai|thik hai|भेज (दो|दीजिए|दीजिये|देना|दे)|ठीक है)( |$)/;
// Words that may sit next to a yes without changing it. Any other word ("nahi",
// "lekin", "ruko", a new price) means it is not a plain yes, and we ask again.
const FILLER = new Set(['ji', 'bilkul', 'theek', 'thik', 'hai', 'bhej', 'do', 'dijiye', 'dijie', 'dena', 'de', 'kar', 'ab', 'abhi', 'please', 'it', 'usko', 'use', 'unko', 'unhe',
  'जी', 'बिल्कुल', 'बिलकुल', 'ठीक', 'है', 'भेज', 'दो', 'दीजिए', 'दीजिये', 'देना', 'दे', 'कर', 'अब', 'अभी', 'प्लीज', 'प्लीज़', 'उसको', 'उसे', 'उनको', 'उन्हें'].map((w) => w.normalize('NFC')));

export function isClearYes(heard: string): boolean {
  const words = heard.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 8) return false;
  if (!words.every((w) => YES.has(w) || FILLER.has(w))) return false;
  return words.some((w) => YES.has(w)) || YES_PHRASE.test(words.join(' '));
}

/** Follows the conversation about one draft and remembers whether it was approved. */
export class SendGate {
  private draftId: string | null = null;
  private readOut = false;
  private heard = '';
  private approved = false;
  /** When she last said something, so a "yes… no wait" isn't cut off half way. */
  lastHeardAt = 0;

  newDraft(id: string): void {
    this.draftId = id;
    this.readOut = false;
    this.heard = '';
    this.approved = false;
  }

  /** The assistant started talking: what she says next is a fresh answer. */
  assistantSpoke(): void {
    if (this.draftId) this.readOut = true;
    this.heard = '';
  }

  herWords(piece: string, now = Date.now()): void {
    if (!piece.trim()) return;
    this.lastHeardAt = now;
    this.heard += piece;
    this.approved = this.readOut && isClearYes(this.heard);
  }

  allows(draftId: string): boolean {
    return this.draftId !== null && this.draftId === draftId && this.approved;
  }

  clear(): void {
    this.draftId = null;
    this.readOut = false;
    this.heard = '';
    this.approved = false;
  }
}
