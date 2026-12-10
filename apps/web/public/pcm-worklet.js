// Ravenote capture worklet: mixes all input channels to mono, resamples to 16 kHz,
// converts to PCM16 and posts ~100 ms frames (1600 samples) plus an RMS level.
class CorvoPcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.target = (options && options.processorOptions && options.processorOptions.targetRate) || 16000;
    this.ratio = sampleRate / this.target;
    this.frame = new Int16Array(this.target / 10);
    this.idx = 0;
    this.pos = 0; // fractional read position into the current input block
    this.levelAcc = 0;
    this.levelN = 0;
  }
  process(inputs) {
    // inputs: one entry per connected input node (we connect a single mixer)
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const n = input[0].length;
    const mono = new Float32Array(n);
    for (let c = 0; c < input.length; c++) {
      const ch = input[c];
      for (let i = 0; i < n; i++) mono[i] += ch[i] / input.length;
    }
    for (let i = 0; i < n; i++) {
      this.levelAcc += mono[i] * mono[i];
      this.levelN++;
    }
    // simple linear resampling (adequate for speech)
    while (this.pos < n) {
      const i0 = Math.floor(this.pos);
      const i1 = Math.min(i0 + 1, n - 1);
      const f = this.pos - i0;
      let s = mono[i0] * (1 - f) + mono[i1] * f;
      s = Math.max(-1, Math.min(1, s));
      this.frame[this.idx++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.idx === this.frame.length) {
        const rms = Math.sqrt(this.levelAcc / Math.max(1, this.levelN));
        this.port.postMessage({ pcm: this.frame.buffer, level: rms }, [this.frame.buffer]);
        this.frame = new Int16Array(this.target / 10);
        this.idx = 0;
        this.levelAcc = 0;
        this.levelN = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= n;
    return true;
  }
}
registerProcessor("corvo-pcm", CorvoPcmProcessor);
