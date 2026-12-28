// Turns the phone's microphone sound into what Gemini expects: 16,000 samples a
// second, 16-bit, one channel, in pieces of 40 ms (small pieces, quick answers). A plain file in
// public/ because the app's security rules only allow scripts served from the app.
class MicWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.sum = 0;
    this.count = 0;
    this.next = this.step;
    this.seen = 0;
    this.out = new Int16Array(640);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.sum += input[i];
      this.count++;
      this.seen++;
      if (this.seen >= this.next) {
        const v = Math.max(-1, Math.min(1, this.sum / this.count));
        this.out[this.n++] = v < 0 ? v * 32768 : v * 32767;
        this.sum = 0;
        this.count = 0;
        this.next += this.step;
        if (this.n === this.out.length) {
          this.port.postMessage(this.out.buffer, [this.out.buffer]);
          this.out = new Int16Array(640);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('mic-worklet', MicWorklet);
