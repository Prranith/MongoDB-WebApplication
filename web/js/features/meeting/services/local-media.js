/**
 * Camera, microphone and screen capture for one call.
 *
 * The outgoing stream always carries one audio and one video track. When a
 * device is missing or switched off, a silent / black placeholder track stands
 * in, so every peer connection has a sender for both kinds and turning a device
 * on later is a simple track replacement (no renegotiation). Turning the camera
 * off releases the device (its light goes out) instead of just disabling it.
 */

const VIDEO_CONSTRAINTS = {
  width: { ideal: 1280, max: 1920 },
  height: { ideal: 720, max: 1080 },
  frameRate: { ideal: 30, max: 30 },
  facingMode: 'user',
};
const AUDIO_CONSTRAINTS = {
  channelCount: 1,
  sampleRate: 48000,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/**
 * A message a person can act on for a getUserMedia/getDisplayMedia failure.
 * @param {Error} error
 * @param {string} what e.g. "camera and microphone"
 */
export function mediaErrorMessage(error, what) {
  const message = Object.hasOwn(MEDIA_ERRORS, error?.name ?? '') ? MEDIA_ERRORS[error.name] : null;
  return message ? message(what) : `Could not use the ${what}${error?.message ? `: ${error.message}` : '.'}`;
}

const blocked = (what) => `Access to the ${what} was blocked. Allow it from the camera icon in the address bar, then try again.`;
const busy = (what) => `The ${what} is in use by another app. Close apps using it and try again.`;

/** DOMException name -> what to tell the person. */
const MEDIA_ERRORS = Object.freeze({
  NotAllowedError: blocked,
  PermissionDeniedError: blocked,
  SecurityError: blocked,
  NotFoundError: (what) => `No ${what} was found. Connect one or check your system privacy settings.`,
  NotReadableError: busy,
  AbortError: busy,
  OverconstrainedError: (what) => `The ${what} does not support the requested settings. Try another device.`,
});

export class LocalMedia {
  #stream = new MediaStream();
  #mic = null;
  #camera = null;
  #placeholder = { audio: null, video: null, audioContext: null, canvas: null };
  #onTrack;
  #onDeviceLost;
  micOn = false;
  camOn = false;

  /**
   * @param {object} options
   * @param {(kind: 'audio'|'video', track: MediaStreamTrack|null) => void} options.onTrack
   * @param {(kind: 'audio'|'video') => void} [options.onDeviceLost]  a device ended on its own
   *        (unplugged, taken by another app); the placeholder is already in place
   */
  constructor({ onTrack, onDeviceLost = () => {} }) {
    this.#onTrack = onTrack;
    this.#onDeviceLost = onDeviceLost;
  }

  /** The outgoing stream (also the local preview). */
  get stream() { return this.#stream; }
  get hasMic() { return Boolean(this.#mic); }
  get hasCamera() { return Boolean(this.#camera); }

  /**
   * Ask for camera and microphone together (one prompt); fall back to
   * microphone only, then camera only, so one missing device never blocks the call.
   * @returns {Promise<Error|null>} the error when neither device is available
   */
  async start() {
    let firstError = null;
    for (const [video, audio] of [[true, true], [false, true], [true, false]]) {
      try {
        const captured = await navigator.mediaDevices.getUserMedia({
          video: video ? VIDEO_CONSTRAINTS : false, audio: audio ? AUDIO_CONSTRAINTS : false,
        });
        this.#mic = this.#watch(captured.getAudioTracks()[0] ?? null);
        this.#camera = this.#watch(captured.getVideoTracks()[0] ?? null);
        break;
      } catch (error) {
        firstError ??= error;
      }
    }
    this.micOn = Boolean(this.#mic);
    this.camOn = Boolean(this.#camera);
    this.#setOutgoing('audio', this.#mic ?? this.#silentTrack());
    this.#setOutgoing('video', this.#camera ?? this.#blackTrack());
    return this.#mic || this.#camera ? null : firstError ?? new Error('No camera or microphone');
  }

  /**
   * Mute / unmute. Without a microphone yet, unmuting asks for one.
   * @returns {Promise<void>} rejects with a media error
   */
  async setMic(on) {
    if (on && !this.#mic) {
      const captured = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
      this.#mic = this.#watch(captured.getAudioTracks()[0]);
      this.#setOutgoing('audio', this.#mic);
    }
    if (this.#mic) this.#mic.enabled = on;
    this.micOn = Boolean(on && this.#mic);
  }

  /**
   * Camera on (asks for the device) or off (releases it).
   * @returns {Promise<void>} rejects with a media error
   */
  async setCamera(on) {
    if (on) {
      if (!this.#camera || this.#camera.readyState === 'ended') {
        const captured = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS });
        this.#camera = this.#watch(captured.getVideoTracks()[0]);
      }
      this.#setOutgoing('video', this.#camera);
      this.camOn = true;
      return;
    }
    this.#camera?.stop();
    this.#camera = null;
    this.#setOutgoing('video', this.#blackTrack());
    this.camOn = false;
  }

  /**
   * Ask the browser for a screen, window or tab (with its audio when offered).
   * @returns {Promise<MediaStream>}
   */
  captureScreen() {
    return navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'always' }, audio: true });
  }

  /** Stop every device and placeholder. */
  release() {
    this.#stream.getTracks().forEach((track) => track.stop());
    this.#mic?.stop();
    this.#camera?.stop();
    this.#mic = null;
    this.#camera = null;
    this.#placeholder.audio?.stop();
    this.#placeholder.video?.stop();
    this.#placeholder.audioContext?.close().catch(() => {});
    this.#placeholder = { audio: null, video: null, audioContext: null, canvas: null };
    this.#stream = new MediaStream();
    this.micOn = false;
    this.camOn = false;
  }

  /** Fall back to the placeholder when a device ends without us stopping it. */
  #watch(track) {
    track?.addEventListener('ended', () => {
      if (track.kind === 'video' && this.#camera === track) {
        this.#camera = null;
        this.camOn = false;
        this.#setOutgoing('video', this.#blackTrack());
        this.#onDeviceLost('video');
      } else if (track.kind === 'audio' && this.#mic === track) {
        this.#mic = null;
        this.micOn = false;
        this.#setOutgoing('audio', this.#silentTrack());
        this.#onDeviceLost('audio');
      }
    }, { once: true });
    return track;
  }

  #setOutgoing(kind, track) {
    const current = kind === 'audio' ? this.#stream.getAudioTracks()[0] : this.#stream.getVideoTracks()[0];
    if (current === track) return;
    if (current) this.#stream.removeTrack(current);
    if (track) this.#stream.addTrack(track);
    this.#onTrack(kind, track ?? null);
  }

  #silentTrack() {
    if (this.#placeholder.audio) return this.#placeholder.audio;
    try {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      const context = new AudioCtx();
      this.#placeholder.audioContext = context;
      this.#placeholder.audio = context.createMediaStreamDestination().stream.getAudioTracks()[0] ?? null;
    } catch { /* no Web Audio: the call simply has no audio sender */ }
    return this.#placeholder.audio;
  }

  #blackTrack() {
    if (this.#placeholder.video?.readyState === 'live') return this.#placeholder.video;
    try {
      const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
      const context = canvas.getContext('2d');
      context.fillStyle = '#000';
      context.fillRect(0, 0, canvas.width, canvas.height);
      this.#placeholder.canvas = canvas; // keep it referenced: a collected canvas ends its track
      this.#placeholder.video = canvas.captureStream(1).getVideoTracks()[0] ?? null;
    } catch { /* no canvas capture: the mesh falls back to an upgrade call */ }
    return this.#placeholder.video;
  }
}
