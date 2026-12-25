/**
 * "Who is talking" detection for remote peers: one shared AudioContext and
 * one timer for everybody (the old code opened an AudioContext per peer and
 * browsers cap how many may exist).
 */
const SAMPLE_EVERY_MS = 200;
const TALKING_LEVEL = 0.05;

export class AudioLevels {
  #context = null;
  #meters = new Map();
  #timer = null;
  #onChange;

  /** @param {(peerId: string, talking: boolean) => void} onChange */
  constructor(onChange) {
    this.#onChange = onChange;
  }

  /** Start (or restart) metering a peer's audio. */
  watch(peerId, stream) {
    this.unwatch(peerId);
    const track = stream?.getAudioTracks?.()[0];
    if (!track) return;
    try {
      this.#context ??= new (globalThis.AudioContext ?? globalThis.webkitAudioContext)();
      if (this.#context.state === 'suspended') this.#context.resume().catch(() => {});
      const source = this.#context.createMediaStreamSource(new MediaStream([track]));
      const analyser = this.#context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      this.#meters.set(peerId, { source, analyser, track, levels: new Uint8Array(analyser.frequencyBinCount), talking: false });
      this.#timer ??= setInterval(() => this.#sample(), SAMPLE_EVERY_MS);
    } catch { /* metering is cosmetic */ }
  }

  unwatch(peerId) {
    const meter = this.#meters.get(peerId);
    if (!meter) return;
    try { meter.source.disconnect(); } catch { /* ignore */ }
    this.#meters.delete(peerId);
    if (meter.talking) this.#onChange(peerId, false);
    if (!this.#meters.size) { clearInterval(this.#timer); this.#timer = null; }
  }

  /** Resume after a user gesture (autoplay policies suspend the context). */
  resume() {
    if (this.#context?.state === 'suspended') this.#context.resume().catch(() => {});
  }

  dispose() {
    [...this.#meters.keys()].forEach((peerId) => this.unwatch(peerId));
    clearInterval(this.#timer);
    this.#timer = null;
    this.#context?.close().catch(() => {});
    this.#context = null;
  }

  #sample() {
    for (const [peerId, meter] of this.#meters) {
      meter.analyser.getByteFrequencyData(meter.levels);
      let sum = 0;
      for (const value of meter.levels) sum += value;
      const talking = sum / meter.levels.length / 255 > TALKING_LEVEL && meter.track.enabled && meter.track.readyState === 'live';
      if (talking !== meter.talking) {
        meter.talking = talking;
        this.#onChange(peerId, talking);
      }
    }
  }
}
