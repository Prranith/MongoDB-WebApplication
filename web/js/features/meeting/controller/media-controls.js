/**
 * Microphone, camera and screen-share toggles for the live call.
 * Device prompts happen here, on the user's click, so the browser shows its
 * permission dialog exactly when the person asks for the device.
 *
 * A MeetingCall colleague (Mediator) with narrow ports. It owns the local
 * screen stream, and claims the PresentationArbiter before presenting so an
 * editor share stops without this class knowing about EditorControls.
 */
import { mediaErrorMessage } from '../services/local-media.js';

export class MediaControls {
  #store;
  #media;
  #transport;
  #presence;
  #activity;
  #arbiter;
  #notify;
  #busy = false;
  #localScreen = null;

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.store
   * @param {{setMic: Function, setCamera: Function, captureScreen: Function, micOn: boolean, camOn: boolean}} deps.media
   * @param {{startScreen: Function, stopScreen: Function}} deps.transport
   * @param {() => void} deps.presence  broadcast our presence
   * @param {{system: Function, announce: Function}} deps.activity
   * @param {{claim: (kind: string) => void}} deps.arbiter
   * @param {{message: Function}} deps.notify
   */
  constructor({ store, media, transport, presence, activity, arbiter, notify }) {
    this.#store = store;
    this.#media = media;
    this.#transport = transport;
    this.#presence = presence;
    this.#activity = activity;
    this.#arbiter = arbiter;
    this.#notify = notify;
  }

  /** The screen you are presenting, or null. */
  get localScreen() {
    return this.#localScreen;
  }

  async toggleMic() {
    await this.#exclusive(async () => {
      const on = !this.#store.get('mic');
      try {
        await this.#media.setMic(on);
      } catch (error) {
        this.#notify.message(mediaErrorMessage(error, 'microphone'), { kind: 'error', timeout: 7000 });
        return;
      }
      this.#store.set({ mic: this.#media.micOn });
      this.#presence();
    });
  }

  async toggleCamera() {
    await this.#exclusive(async () => {
      const on = !this.#store.get('cam');
      try {
        await this.#media.setCamera(on);
      } catch (error) {
        this.#notify.message(mediaErrorMessage(error, 'camera'), { kind: 'error', timeout: 7000 });
        return;
      }
      this.#store.set((state) => ({ cam: this.#media.camOn, mediaVersion: state.mediaVersion + 1 }));
      this.#presence();
    });
  }

  async toggleScreen() {
    if (this.#store.get('screen')) { this.stopScreen(); return; }
    await this.#exclusive(async () => {
      let stream;
      try {
        stream = await this.#media.captureScreen();
      } catch (error) {
        if (error?.name !== 'NotAllowedError') this.#notify.message(mediaErrorMessage(error, 'screen'), { kind: 'error' });
        return;
      }
      if (this.#store.get('phase') !== 'live') { stream.getTracks().forEach((t) => t.stop()); return; }
      this.#arbiter.claim('screen');
      stream.getVideoTracks()[0]?.addEventListener('ended', () => this.stopScreen());
      this.#localScreen = stream;
      this.#transport.startScreen(stream);
      this.#store.set((state) => ({ screen: true, pinned: null, mediaVersion: state.mediaVersion + 1 }));
      this.#presence();
      this.#activity.system('You started presenting');
      this.#activity.announce('screen-started');
    });
  }

  stopScreen() {
    if (!this.#store.get('screen')) return;
    this.releaseScreen();
    this.#transport.stopScreen();
    this.#store.set((state) => ({ screen: false, mediaVersion: state.mediaVersion + 1 }));
    this.#presence();
    this.#activity.system('You stopped presenting');
    this.#activity.announce('screen-stopped');
  }

  /** Stop the captured screen's tracks without any announcement (the call is being released). */
  releaseScreen() {
    this.#localScreen?.getTracks().forEach((track) => track.stop());
    this.#localScreen = null;
  }

  /** One device operation at a time (double clicks would race two prompts). */
  async #exclusive(task) {
    if (this.#busy || this.#store.get('phase') !== 'live') return;
    this.#busy = true;
    try { await task(); } finally { this.#busy = false; }
  }
}
