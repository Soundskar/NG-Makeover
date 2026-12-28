import { supabase } from '../../lib/supabase';
import { SendGate } from './gate';
import type { Draft, Enquiry } from './practice';

export type VoiceState = 'off' | 'connecting' | 'listening' | 'thinking' | 'speaking';
export type VoiceProblem = 'mic' | 'connection' | 'quiet';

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
  /** The assistant on Home: answers one look_up. */
  lookUp?: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** The first thing the app tells the assistant. */
  opening: string;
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
const QUIET_MS = 60_000;
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

async function getPass(mode: 'assistant' | 'practice'): Promise<{ token: string; model: string }> {
  const { data, error } = await supabase.functions.invoke('voice-token', { body: { mode } });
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
  private talking = false;
  private heard = '';
  private said = '';
  private lastActivity = 0;
  private quietTimer = 0;
  private state: VoiceState = 'off';
  private ended = false;

  constructor(private hooks: VoiceHooks) {}

  /** Call straight from the tap: phones only allow sound that a tap started. */
  async start(): Promise<void> {
    this.setState('connecting');
    try {
      this.ctx = new AudioContext();
      void this.ctx.resume();
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        this.end('mic');
        return;
      }
      if (this.ended) return this.release();
      const [pass] = await Promise.all([getPass(this.hooks.lookUp ? 'assistant' : 'practice'), this.ctx.audioWorklet.addModule('/mic-worklet.js')]);
      if (this.ended) return this.release();
      this.connect(pass);
    } catch (e) {
      this.end('connection', e);
    }
  }

  stop(): void {
    this.end(null);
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
      this.end('connection');
    };
  }

  private write(msg: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }

  private say(text: string): void {
    this.write({ realtimeInput: { text } });
  }

  private ready(): void {
    const ctx = this.ctx!;
    const node = new AudioWorkletNode(ctx, 'mic-worklet', { numberOfOutputs: 1 });
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      this.write({ realtimeInput: { audio: { data: toBase64(e.data), mimeType: 'audio/pcm;rate=16000' } } });
    };
    ctx.createMediaStreamSource(this.mic!).connect(node);
    node.connect(ctx.destination); // silent, but some phones only run a node that leads somewhere
    this.lastActivity = Date.now();
    this.quietTimer = window.setInterval(() => {
      if (this.talking && ctx.currentTime >= this.playUntil && this.state === 'speaking') this.setState('listening');
      if (Date.now() - this.lastActivity > QUIET_MS) this.end('quiet');
    }, 250);
    this.setState('listening');
    this.say(this.hooks.opening);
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
      }
      if (c.outputTranscription?.text) {
        this.said += c.outputTranscription.text;
        this.hooks.onSaid?.(this.said.trim());
      }
      if (c.turnComplete || c.interrupted) this.said = '';
      for (const p of c.modelTurn?.parts ?? []) {
        if (p.inlineData?.data) this.play(p.inlineData.data);
      }
      if (c.interactionStatus === 'IN_PROGRESS' && this.state === 'listening') this.setState('thinking');
      if (c.interactionStatus === 'IDLE' && this.state === 'thinking') this.setState('listening');
    }

    for (const call of m.toolCall?.functionCalls ?? []) {
      void this.run(call.name, call.args ?? {}).catch((e: unknown) => {
        console.error('Voice look-up failed', call.name, e);
        return { error: 'The app could not get this just now. Tell her, and do not guess.' };
      }).then((output) => {
        this.write({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { output } }] } });
      });
    }
  }

  private async run(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.lastActivity = Date.now();
    if (this.hooks.lookUp) {
      if (name !== 'look_up') return { error: 'Unknown tool.' };
      if (this.state === 'listening') this.setState('thinking');
      const answer = await this.hooks.lookUp(args);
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
      // Her words can arrive a moment after the request, and she may still be talking.
      const asked = Date.now();
      while (Date.now() - asked < 2500 && !(this.gate.allows(draft.id) && Date.now() - this.gate.lastHeardAt > 700)) await wait(100);
      if (this.ended || this.draft !== draft) return { sent: false, error: 'The draft changed.' };
      if (!this.gate.allows(draft.id)) return { sent: false, error: 'Not confirmed. The app did not hear a clear yes. Ask her again: Bhej doon?' };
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

  private end(problem: VoiceProblem | null, error?: unknown): void {
    if (this.ended) return;
    this.ended = true;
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
