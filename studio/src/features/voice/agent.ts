import { supabase } from '../../lib/supabase';
import type { Plan } from './actions';
import { SendGate } from './gate';
import { Nearby } from './nearby';
import type { Draft, Enquiry } from './practice';

export type VoiceState = 'off' | 'connecting' | 'listening' | 'thinking' | 'speaking';
export type VoiceProblem = 'mic' | 'connection' | 'quiet';

type Row = Record<string, unknown>;

export interface VoiceHooks {
  onState: (s: VoiceState) => void;
  onHeard: (text: string) => void;
  /** What the assistant is saying, in words. */
  onSaid?: (text: string) => void;
  /** The practice screen: made-up messages to answer. */
  practice?: {
    enquiries: () => Enquiry[];
    onDraft: (d: Draft) => void;
    /** Sends the draft. Returns true only once it has really gone. */
    send: (d: Draft) => Promise<boolean>;
  };
  /** The assistant on Home: looks things up, and does things in the app. */
  helper?: {
    lookUp: (args: Row) => Promise<Row>;
    act: (name: string, args: Row) => Promise<{ plan: Plan } | { answer: Row }>;
    /** The plan on her screen, waiting for her yes. Null once it is saved or dropped. */
    onPlan: (p: Plan | null) => void;
    onSaved: (p: Plan, error?: unknown) => void;
    /** The conversation up to now, so a new line to Gemini carries on where the last one stopped. */
    soFar?: () => string[];
    /** A plan still on her screen from before the line stopped. */
    waiting?: Plan | null;
  };
  /** The first thing the app tells the assistant. Without it, the assistant waits for her to speak. */
  opening?: string;
  onEnd: (problem: VoiceProblem | null, error?: unknown) => void;
}

interface ServerMessage {
  setupComplete?: unknown;
  toolCall?: { functionCalls?: { id: string; name: string; args?: Record<string, unknown> }[] };
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    interrupted?: boolean;
    interactionStatus?: string;
    turnComplete?: boolean;
  };
}

const SOCKET = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
/** Nobody has spoken for this long: hang up, so a forgotten phone doesn't run up a bill. */
const QUIET_MS = 120_000;
/** How often it tries again by itself when the line drops, before giving up. */
const TRIES = 3;
/** voiceIsolation cuts out the room on phones that have it; the others ignore it. */
const MIC = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, voiceIsolation: true } as MediaTrackConstraints;
/** At most about eight seconds of early speech, in 40 ms pieces. */
const EARLY = 200;
/** "Nahi, rehne do": the card goes away, even if the assistant forgets to close it. */
const NO = /^\s*(nahi|nahin|no|rehne|rahne|नहीं|नही|रहने)(?![\p{L}\p{M}])/iu;
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

async function getPass(mode: 'helper' | 'practice', soFar: string[] = []): Promise<{ token: string; model: string }> {
  const { data, error } = await supabase.functions.invoke('voice-token', { body: { mode, ...(soFar.length && { so_far: soFar }) } });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const msg = ctx instanceof Response ? ((await ctx.json().catch(() => null)) as { error?: string } | null)?.error : null;
    throw new Error(msg ?? error.message);
  }
  return data as { token: string; model: string };
}

function toBase64(buf: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s);
}

/** One spoken conversation with Gemini, from tapping the mic to hanging up. */
export class VoiceAgent {
  private ctx: AudioContext | null = null;
  private mic: MediaStream | null = null;
  private socket: WebSocket | null = null;
  private playing = new Set<AudioBufferSourceNode>();
  private playUntil = 0;
  private gate = new SendGate();
  private draft: Draft | null = null;
  private drafts = 0;
  private plan: { id: string; what: Plan; readOut?: boolean } | null = null;
  private nearby = new Nearby();
  /** What she says before the line is open. It is sent the moment it is. */
  private early: ArrayBuffer[] = [];
  private open = false;
  private talking = false;
  private heard = '';
  private said = '';
  private lastActivity = 0;
  private quietTimer = 0;
  private state: VoiceState = 'off';
  private ended = false;
  private tries = 0;

  constructor(private hooks: VoiceHooks) {
    const waiting = hooks.helper?.waiting;
    if (waiting) this.putUp(waiting);
  }

  /** A plan goes on her screen. She must hear it, and say yes to it, on this line. */
  private putUp(what: Plan): string {
    const id = `p${Date.now().toString(36)}${++this.drafts}`;
    this.plan = { id, what };
    this.gate.newDraft(id, what.yes ?? []);
    return id;
  }

  private pass(): Promise<{ token: string; model: string }> {
    const helper = this.hooks.helper;
    if (!helper) return getPass('practice');
    const p = this.plan;
    return getPass('helper', [...(helper.soFar?.() ?? []), ...(p ? [`App: still on her screen and NOT done yet, plan_id ${p.id}: ${p.what.lines.join(' / ')}`] : [])]);
  }

  /** Call straight from the tap: phones only allow sound that a tap started. */
  async start(): Promise<void> {
    this.setState('connecting');
    try {
      this.ctx = new AudioContext();
      void this.ctx.resume();
      // Everything at once, so she waits for the slowest and not for the sum.
      const pass = this.pass();
      pass.catch(() => undefined); // handled below, once the mic has answered
      const worklet = this.ctx.audioWorklet.addModule('/mic-worklet.js');
      worklet.catch(() => undefined);
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: MIC });
      } catch {
        this.end('mic');
        return;
      }
      if (this.ended) return this.release();
      await worklet;
      if (this.ended) return this.release();
      this.listen();
      const p = await pass;
      if (this.ended) return this.release();
      this.connect(p);
    } catch (e) {
      this.end('connection', e);
    }
  }

  stop(): void {
    this.end(null);
  }

  /** She opened another app: the mic goes off, but nothing is forgotten. */
  pause(): void {
    this.end(null, undefined, true);
  }

  /** She tapped Send on the screen instead of saying yes. */
  sentByTap(d: Draft): void {
    if (this.draft?.id === d.id) this.dropDraft();
    this.say(`(From the app: she tapped Send. The reply to enquiry ${d.enquiryId} has been sent. Confirm in one short sentence.)`);
  }

  private connect(pass: { token: string; model: string }): void {
    const ws = new WebSocket(`${SOCKET}?access_token=${pass.token}`);
    ws.binaryType = 'arraybuffer';
    this.socket = ws;
    ws.onopen = () => this.write({ setup: { model: pass.model } });
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      const raw = typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data);
      this.receive(JSON.parse(raw) as ServerMessage);
    };
    ws.onclose = (e) => {
      if (!this.ended) console.warn('Voice connection closed', e.code, e.reason);
      if (this.ended || this.socket !== ws) return;
      if (this.hooks.helper && this.tries < TRIES) void this.again();
      else this.end('connection');
    };
  }

  /** The line dropped. The mic stays on, and what she says meanwhile is kept. */
  private async again(): Promise<void> {
    this.open = false;
    this.setState('connecting');
    while (!this.ended) {
      try {
        await wait(400 * this.tries++);
        const p = await this.pass();
        if (!this.ended) this.connect(p);
        return;
      } catch (e) {
        if (this.tries >= TRIES) this.end('connection', e);
      }
    }
  }

  private write(msg: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }

  private say(text: string): void {
    this.write({ realtimeInput: { text } });
  }

  /** The mic is on: hear her from the first word, even while still connecting. */
  private listen(): void {
    const ctx = this.ctx!;
    const node = new AudioWorkletNode(ctx, 'mic-worklet', { numberOfOutputs: 1 });
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      if (!this.open) {
        this.early.push(e.data);
        if (this.early.length > EARLY) this.early.shift();
        return;
      }
      const talking = this.playing.size > 0 && ctx.currentTime < this.playUntil;
      for (const piece of this.nearby.pass(e.data, talking)) this.sendSound(piece);
    };
    ctx.createMediaStreamSource(this.mic!).connect(node);
    node.connect(ctx.destination); // silent, but some phones only run a node that leads somewhere
    this.lastActivity = Date.now();
    if (!this.hooks.opening) this.setState('listening');
    this.quietTimer = window.setInterval(() => {
      if (this.talking && ctx.currentTime >= this.playUntil && this.state === 'speaking') this.setState('listening');
      if (Date.now() - this.lastActivity > QUIET_MS) this.end('quiet');
    }, 250);
  }

  private sendSound(piece: ArrayBuffer): void {
    this.write({ realtimeInput: { audio: { data: toBase64(piece), mimeType: 'audio/pcm;rate=16000' } } });
  }

  private ready(): void {
    this.lastActivity = Date.now();
    this.open = true;
    this.setState('listening');
    if (this.tries) this.say('(From the app: the line dropped for a moment and is back. She heard nothing about it. If she was waiting for an answer, give it now. Otherwise say only "Ji, boliye".)');
    else if (this.hooks.opening) this.say(this.hooks.opening);
    for (const piece of this.early) this.sendSound(piece);
    this.early = [];
  }

  private receive(m: ServerMessage): void {
    if (this.ended) return;
    if (m.setupComplete) this.ready();

    const c = m.serverContent;
    if (c) {
      if (c.interrupted) this.hush();
      if (c.inputTranscription?.text) {
        this.lastActivity = Date.now();
        if (this.talking) {
          this.talking = false;
          this.heard = '';
        }
        this.heard += c.inputTranscription.text;
        this.gate.herWords(c.inputTranscription.text);
        this.hooks.onHeard(this.heard.trim());
        if (this.plan?.readOut && !this.plan.what.sends && NO.test(this.heard.normalize('NFC'))) this.dropPlan();
      }
      if (c.outputTranscription?.text) {
        this.said += c.outputTranscription.text;
        this.hooks.onSaid?.(this.said.trim());
      }
      if (c.turnComplete || c.interrupted) this.said = '';
      if (c.turnComplete) this.tries = 0; // it really works again
      for (const p of c.modelTurn?.parts ?? []) {
        if (p.inlineData?.data) this.play(p.inlineData.data);
      }
      if (c.interactionStatus === 'IN_PROGRESS' && this.state === 'listening') this.setState('thinking');
      if (c.interactionStatus === 'IDLE' && this.state === 'thinking') this.setState('listening');
    }

    const line = this.socket;
    for (const call of m.toolCall?.functionCalls ?? []) {
      void this.run(call.name, call.args ?? {}).catch((e: unknown) => {
        console.error('Voice look-up failed', call.name, e);
        return { error: 'The app could not get this just now. Tell her, and do not guess.' };
      }).then((output) => {
        if (this.socket === line) this.write({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { output } }] } });
      });
    }
  }

  /** One request from the assistant on Home. */
  private async help(name: string, args: Row): Promise<Row> {
    const helper = this.hooks.helper!;
    if (this.state === 'listening') this.setState('thinking');
    if (name === 'look_up') return helper.lookUp(args);
    if (name === 'finish') return this.finish(args);

    // She has said yes, and it is writing the same thing again instead of doing it. Asking twice drives her mad.
    const up = this.plan;
    if (up?.what.sends && name === 'whatsapp_reply' && this.gate.allows(up.id)) {
      return { plan_id: up.id, already_on_her_screen: true, next: 'She has already said yes to the reply on her screen. Call finish with this plan_id and "save" now. Do not ask again.' };
    }
    const r = await helper.act(name, args);
    if (this.ended) return { error: 'She hung up.' };
    if ('answer' in r) return r.answer;
    const id = this.putUp(r.plan);
    this.talking = false; // whatever it says next counts as reading this out
    helper.onPlan(r.plan);
    return {
      plan_id: id, saved: false, on_her_screen: r.plan.lines, ...(r.plan.careful?.length && { tell_her_first: r.plan.careful }),
      next: r.plan.link ? 'Tell her in Hindi what the message says, and to tap the green WhatsApp button. Only she can send it.'
        : r.plan.sends ? 'NOT sent yet. Tell her in Hindi exactly what the reply says, with every price, date and time, and end with "Bhej doon?". Then wait. Only after she says yes, call finish.'
        : 'NOT saved yet, so do not say it is done, booked, added or changed. Say it back in Hindi as a question: every name, amount, date and time, and end with "Kar doon?". Then wait. Only after she says yes, call finish.',
    };
  }

  private async finish(args: Row): Promise<Row> {
    const plan = this.plan;
    if (!plan && args.do === 'forget') return { saved: false, forgotten: true };
    if (!plan || plan.id !== args.plan_id) return { saved: false, error: 'That is no longer on her screen. Call the right tool again yourself with what she has already told you. Do not ask her to repeat it.' };
    if (args.do === 'forget') {
      this.dropPlan();
      return { saved: false, forgotten: true };
    }
    if (plan.what.link) return { saved: false, error: 'She sends WhatsApp messages herself, with the green button on her screen.' };
    if (!(await this.saidYes(plan.id))) return { saved: false, error: `The app did not hear a clear yes. Ask her once more: ${plan.what.sends ? 'Bhej doon' : 'Kar doon'}?` };
    if (this.ended || this.plan !== plan) return { saved: false, error: 'It changed on her screen.' };
    return this.save();
  }

  /** Her words can arrive a moment after the request, and she may still be talking. */
  private async saidYes(id: string): Promise<boolean> {
    const asked = Date.now();
    while (Date.now() - asked < 2500 && !(this.gate.allows(id) && Date.now() - this.gate.lastHeardAt > 500)) await wait(80);
    return this.gate.allows(id);
  }

  private async save(): Promise<Row> {
    const plan = this.plan!;
    this.dropPlan(); // first, so a second yes can't save it twice
    try {
      const r = await plan.what.run();
      this.hooks.helper!.onSaved(plan.what);
      return r;
    } catch (e) {
      this.hooks.helper!.onSaved(plan.what, e);
      const msg = e instanceof Error ? e.message : String(e);
      if (plan.what.sends && /not sent/i.test(msg) && !this.ended) {
        const plan_id = this.putUp(plan.what);
        this.talking = false;
        this.hooks.helper!.onPlan(plan.what);
        return { sent: false, error: msg, plan_id, next: /balance/i.test(msg) ? 'Tell her once, plainly: it was not sent, because the WhatsApp wallet is empty and has to be recharged first. Trying again now will not help, so do not ask to send it again. The reply stays on her screen.' : 'Tell her plainly it was not sent, and why. The reply is still on her screen, so never ask her to say it again. If she wants to try again, call finish with this plan_id after her yes.' };
      }
      return /fetch|network/i.test(msg)
        ? { saved: false, error: 'The internet dropped, so it is not certain whether this was saved. Look it up before trying again.' }
        : { saved: false, error: msg };
    }
  }

  /** She tapped Save (or WhatsApp) on the card instead of saying yes. */
  async saveByTap(): Promise<void> {
    if (!this.plan) return;
    const link = Boolean(this.plan.what.link);
    const r = await this.save();
    if (!link) this.say(`(From the app: she tapped Save. Result: ${JSON.stringify(r)}. Tell her in one short sentence.)`);
  }

  /** She closed the card. */
  dropByTap(): void {
    if (!this.plan) return;
    this.dropPlan();
    this.say('(From the app: she closed the card, so nothing was saved. Say okay in two or three words.)');
  }

  private dropPlan(): void {
    this.plan = null;
    this.gate.clear();
    this.hooks.helper?.onPlan(null);
  }

  private async run(name: string, args: Row): Promise<Row> {
    this.lastActivity = Date.now();
    if (this.hooks.helper) {
      const answer = await this.help(name, args);
      this.lastActivity = Date.now();
      return answer;
    }
    const practice = this.hooks.practice;
    if (!practice) return { error: 'Unknown tool.' };

    if (name === 'list_enquiries') {
      return {
        enquiries: practice.enquiries().map((q) => ({
          id: q.id, name: q.name, message: q.message, status: q.reply ? 'replied' : 'new',
        })),
      };
    }

    if (name === 'show_draft') {
      const enquiry = practice.enquiries().find((q) => q.id === args.enquiry_id);
      const english = String(args.english ?? '').trim();
      const hindi = String(args.hindi ?? '').trim();
      if (!enquiry) return { error: 'No enquiry with that id. Call list_enquiries.' };
      if (enquiry.reply) return { error: 'This enquiry already has a reply.' };
      if (!english || !hindi || /\p{Script=Devanagari}/u.test(english)) return { error: 'Give the reply in English, and the same reply in Hindi.' };
      const draft: Draft = { id: `d${++this.drafts}`, enquiryId: enquiry.id, english, hindi };
      this.draft = draft;
      this.gate.newDraft(draft.id);
      this.talking = false; // whatever it says next counts as reading out this draft
      practice.onDraft(draft);
      return { draft_id: draft.id, shown: true, next: 'Tell her in Hindi what will be sent, then ask: Bhej doon?' };
    }

    if (name === 'send_reply') {
      const draft = this.draft;
      if (!draft || draft.id !== args.draft_id) return { sent: false, error: 'That draft is not on her screen. Call show_draft.' };
      const yes = await this.saidYes(draft.id);
      if (this.ended || this.draft !== draft) return { sent: false, error: 'The draft changed.' };
      if (!yes) return { sent: false, error: 'Not confirmed. The app did not hear a clear yes. Ask her again: Bhej doon?' };
      this.dropDraft();
      const sent = await practice.send(draft);
      return sent ? { sent: true } : { sent: false, error: 'It could not be sent. Tell her.' };
    }

    return { error: 'Unknown tool.' };
  }

  private dropDraft(): void {
    this.draft = null;
    this.gate.clear();
  }

  /** Queues a piece of the assistant's voice right after the one before it. */
  private play(data: string): void {
    const ctx = this.ctx!;
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    if (!pcm.length) return;
    if (!this.talking) {
      this.talking = true;
      this.gate.assistantSpoke();
      if (this.plan) this.plan.readOut = true;
    }
    const buf = ctx.createBuffer(1, pcm.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const at = Math.max(ctx.currentTime + 0.04, this.playUntil);
    src.start(at);
    this.playUntil = at + buf.duration;
    this.lastActivity = Date.now() + (this.playUntil - ctx.currentTime) * 1000;
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);
    this.setState('speaking');
  }

  /** She started talking over it: stop at once. */
  private hush(): void {
    for (const s of this.playing) s.stop();
    this.playing.clear();
    this.playUntil = 0;
    this.lastActivity = Date.now();
    this.setState('listening');
  }

  private setState(s: VoiceState): void {
    if (s === this.state) return;
    this.state = s;
    this.hooks.onState(s);
  }

  private end(problem: VoiceProblem | null, error?: unknown, keep = problem !== null): void {
    if (this.ended) return;
    this.ended = true;
    if (this.plan && !keep) this.dropPlan();
    this.release();
    this.setState('off');
    this.hooks.onEnd(problem, error);
  }

  private release(): void {
    window.clearInterval(this.quietTimer);
    this.socket?.close();
    this.mic?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
  }
}
