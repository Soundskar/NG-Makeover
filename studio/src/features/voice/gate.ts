// The safety catch on sending and saving. The assistant can ask to, but the app
// only agrees if it heard a clear yes itself, after the details were read out.

const YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'yes', 'yeah', 'yep', 'ok', 'okay', 'bhejo', 'bhejdo', 'bhejiye', 'bhejie', 'send', 'done',
  'हाँ', 'हां', 'हा', 'हाँजी', 'हांजी', 'यस', 'ओके', 'भेजो', 'भेजदो', 'भेजिए', 'भेजिये', 'सेंड', 'सेन्ड', 'डन', 'येस']);
const YES_PHRASE = /(^| )(bhej (do|dijiye|dijie|dena|de)|theek hai|thik hai|भेज (दो|दीजिए|दीजिये|देना|दे)|ठीक है)( |$)/;
// Words that may sit next to a yes without changing it. Any other word ("nahi",
// "lekin", "ruko", a new price) means it is not a plain yes, and we ask again.
/** "Kar do", "save kar do": a yes to "kar doon?", which is what it asks before saving. */
const DO_IT = /(^| )(kar (do|dijiye|dijie|dena|de)|karo|kardo|save|कर (दो|दीजिए|दीजिये|देना|दे)|करो|करदो|सेव)( |$)/;
const DO_WORDS = ['karo', 'kardo', 'save', 'sahi', 'करो', 'करदो', 'सेव', 'सही'].map((w) => w.normalize('NFC'));
/** "Haan bana do": may sit next to a yes when something is being added or changed, never when it is being cancelled or removed. */
const MAKE_WORDS = ['bana', 'banao', 'banado', 'jod', 'jodo', 'laga', 'likh', 'likho', 'add', 'renew', 'बना', 'बनाओ', 'बनादो', 'जोड़', 'जोड़ो', 'लगा', 'लिख', 'लिखो', 'ऐड', 'रिन्यू'].map((w) => w.normalize('NFC'));
const FILLER = new Set(['ji', 'bilkul', 'theek', 'thik', 'hai', 'bhej', 'do', 'dijiye', 'dijie', 'dena', 'de', 'kar', 'ab', 'abhi', 'please', 'it', 'usko', 'use', 'unko', 'unhe',
  'this', 'that', 'the', 'message', 'msg', 'reply', 'jawab', 'yeh', 'ye', 'yahi', 'isko', 'ise', 'aap', 'na', 'sahi',
  'इट', 'दिस', 'दैट', 'द', 'मैसेज', 'मेसेज', 'मेसज', 'रिप्लाई', 'जवाब', 'यह', 'ये', 'यही', 'इसको', 'इसे', 'आप', 'ना', 'सही', 'दें',
  'जी', 'बिल्कुल', 'बिलकुल', 'ठीक', 'है', 'भेज', 'दो', 'दीजिए', 'दीजिये', 'देना', 'दे', 'कर', 'अब', 'अभी', 'प्लीज', 'प्लीज़', 'उसको', 'उसे', 'उनको', 'उन्हें'].map((w) => w.normalize('NFC')));

/** `also`: for saving, words that fit this one job, such as "cancel" when that is what was asked. */
export function isClearYes(heard: string, also?: string[]): boolean {
  const words = heard.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 10) return false;
  const extra = also && [...DO_WORDS, ...(also.length ? [] : MAKE_WORDS), ...also.map((w) => w.normalize('NFC'))];
  if (!words.every((w) => YES.has(w) || FILLER.has(w) || extra?.includes(w))) return false;
  const said = words.join(' ');
  return words.some((w) => YES.has(w)) || YES_PHRASE.test(said) || Boolean(also && DO_IT.test(said));
}

/** Follows the conversation about one draft and remembers whether it was approved. */
export class SendGate {
  private draftId: string | null = null;
  private readOut = false;
  private heard = '';
  private approved = false;
  private also: string[] | undefined;
  /** When she last said something, so a "yes… no wait" isn't cut off half way. */
  lastHeardAt = 0;

  newDraft(id: string, also?: string[]): void {
    this.draftId = id;
    this.also = also;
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
    this.approved = this.readOut && isClearYes(this.heard, this.also);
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
