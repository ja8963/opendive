class PCM extends AudioWorkletProcessor {
  constructor() {
    super();
    // Send 20 ms blocks at the AudioContext's native rate for this provider.
    this.chunk = new Int16Array(sampleRate / 50);
    this.offset = 0;
    this.channel = 0;
    this.gain = 1;
  }
  // Prefer the stronger channel without summing two out-of-phase signals.
  // Avoid switching sides on small variations between adjacent blocks.
  input(channels) {
    if (channels.length < 2) return channels[0];
    let best = 0;
    for (let i = 0; i < channels.length; i++) {
      let power = 0,
        sum = 0;
      for (const sample of channels[i]) {
        power += sample * sample;
        sum += sample;
      }
      const score =
        (power - (sum * sum) / channels[i].length) *
        (i === this.channel ? 2 : 1);
      if (score > best) {
        best = score;
        this.channel = i;
      }
    }
    return channels[this.channel] || channels[0];
  }
  boost() {
    let power = 0,
      peak = 0;
    for (const sample of this.chunk) {
      power += sample * sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    const rms = Math.sqrt(power / this.chunk.length);
    // Modest gain for quiet inputs, without lifting digital silence, boosting
    // the noise floor or clipping the first loud block after a soft one.
    const target = rms < 64 ? 1 : Math.min(4, 750 / rms, 32000 / peak);
    this.gain = Math.max(1, Math.min(target, this.gain + 0.5));
    if (this.gain > 1)
      for (let i = 0; i < this.chunk.length; i++) this.chunk[i] *= this.gain;
  }
  process(inputs) {
    for (const sample of this.input(inputs[0] || []) || []) {
      this.chunk[this.offset++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.offset === this.chunk.length) {
        this.boost();
        this.port.postMessage(this.chunk.buffer);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm", PCM);
