/**
 * Remote voices play from hidden <audio> elements, one per peer, independent
 * of the tiles: a tile may be off-screen (Others viewer, minimized dock) and
 * browsers may suspend audio of hidden videos.
 */
export class AudioSink {
  #host;
  #players = new Map();
  #unlock;

  /** @param {HTMLElement} host a hidden container inside the dock */
  constructor(host) {
    this.#host = host;
    // Autoplay policies may block playback until the next user gesture.
    this.#unlock = () => this.#players.forEach((audio) => audio.paused && audio.play().catch(() => {}));
    document.addEventListener('pointerdown', this.#unlock, { passive: true });
    document.addEventListener('keydown', this.#unlock, { passive: true });
  }

  /** @param {Map<string, MediaStream>} streams peerId -> remote camera/mic stream */
  sync(streams) {
    for (const [peerId, audio] of this.#players) {
      if (streams.has(peerId)) continue;
      audio.srcObject = null;
      audio.remove();
      this.#players.delete(peerId);
    }
    for (const [peerId, stream] of streams) {
      if (!stream.getAudioTracks().length) continue;
      let audio = this.#players.get(peerId);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        this.#host.appendChild(audio);
        this.#players.set(peerId, audio);
      }
      if (audio.srcObject !== stream) {
        audio.srcObject = stream;
        audio.play().catch(() => {});
      }
    }
  }

  destroy() {
    this.sync(new Map());
    document.removeEventListener('pointerdown', this.#unlock);
    document.removeEventListener('keydown', this.#unlock);
  }
}
