/*
 * meeting/relay.js
 * The connection to the media server that large meetings use. Instead of
 * sending the video to every other person, this browser sends it once and the
 * server passes it on, each viewer getting the size their window needs.
 *
 * It only moves sound, video, shared content and messages; who is in the
 * meeting and which way each person is reached is decided in meeting.js. The
 * LiveKit client is loaded the first time it is needed, so a small meeting
 * never downloads it.
 */
window.MeetingParts = window.MeetingParts || {};

/** An SDP change that tells the other browser to start sending video at so many kbit/s. */
MeetingParts.quickStart = (rate) => (sdp) => {
  const setting = `x-google-start-bitrate=${Math.round(rate)}`;
  return sdp.replace(/a=rtpmap:(\d+) VP8\/90000\r\n/g, (line, type) => {
    if (sdp.includes(`a=fmtp:${type} `)) return line;      // some browsers describe VP8 themselves
    return `${line}a=fmtp:${type} ${setting}\r\n`;
  });
};

MeetingParts.createRelay = function (options) {
  "use strict";

  const { openSession, micOn, onPresent, onGone, onTrack, onTrackGone, onMessage, onLink, onClosed } = options;
  const CLIENT = "/js/vendor/livekit-client-2.26.3.js";

  // Sent next to the full picture; the server picks one per viewer. Layers
  // nobody looks at are not encoded at all (dynacast).
  const CAMERA_LAYERS = [[480, 270, 300000, 24], [960, 540, 1000000, 30]];
  const SHARE_LAYERS = [[1280, 720, 1200000, 15]];
  // A lost connection is tried again at once, but not for long: direct links are the better wait.
  const RECONNECT = { nextRetryDelayInMs: ({ retryCount, elapsedMs }) => (elapsedMs > RECONNECT_FOR ? null : retryCount * 400) };
  const RECONNECT_FOR = 5000;
  const VOICE_BITRATE = 96000;
  const SHARED_SOUND_BITRATE = 256000;

  let LK = null;
  let loading = null;
  let room = null;
  let joining = null;
  let attempt = 0;            // a newer connect or a leave makes older ones void

  // What this person sends. `wanted` is set at once; each kind is then brought
  // in line on its own, one step after the other.
  const wanted = { mic: null, cam: null, screen: null, sound: null };
  const sent = { mic: null, cam: null, screen: null, sound: null };
  const jobs = { mic: Promise.resolve(), cam: Promise.resolve(), screen: Promise.resolve(), sound: Promise.resolve() };
  let shareKind = "screen";

  function loadClient() {
    if (window.LivekitClient) { LK = window.LivekitClient; return Promise.resolve(); }
    loading = loading || new Promise((resolve, reject) => {
      const script = Object.assign(document.createElement("script"), { src: CLIENT, async: true });
      script.onload = () => { LK = window.LivekitClient; LK.setLogLevel("error"); resolve(); };
      script.onerror = () => { loading = null; script.remove(); reject(new Error("The component for large meetings did not load.")); };
      document.head.append(script);
    });
    return loading;
  }

  // ─── Connecting ──────────────────────────────────────────────────────────
  function connect() {
    if (room) return Promise.resolve();
    joining = joining || open(++attempt).finally(() => { joining = null; });
    return joining;
  }

  async function open(mine) {
    const [session] = await Promise.all([openSession(), loadClient()]);
    if (mine !== attempt) return;
    const next = new LK.Room({
      adaptiveStream: false,             // the stage says what is shown, see show()
      dynacast: true,
      stopLocalTrackOnUnpublish: false,  // the devices belong to media.js
      disconnectOnPageLeave: false,      // it would stop the devices, even when the person stays; see pagehide in meeting.js
      reconnectPolicy: RECONNECT,
    });
    listen(next);
    try {
      await next.connect(session.url, session.token, { autoSubscribe: true, maxRetries: 1, websocketTimeout: 8000, peerConnectionTimeout: 12000 });
    } catch (err) {
      next.removeAllListeners();
      next.disconnect().catch(() => {});
      throw err;
    }
    window.removeEventListener("freeze", next.onPageLeave);      // added whatever disconnectOnPageLeave says
    if (mine !== attempt) { next.disconnect(false).catch(() => {}); return; }
    room = next;
    ["mic", "cam", "screen", "sound"].forEach(sync);
    next.remoteParticipants.forEach((participant) => {
      onPresent(participant.identity, true);
      participant.trackPublications.forEach((publication) => { if (publication.track) arrived(publication, participant); });
    });
  }

  function leave() {
    attempt += 1;
    clearTimeout(giveUp);
    shown = new Map();
    Object.keys(wanted).forEach((kind) => { wanted[kind] = null; sent[kind] = null; });
    const old = room;
    room = null;
    if (!old) return;
    old.removeAllListeners();
    old.disconnect(false).catch(() => {});
  }

  function listen(next) {
    const { RoomEvent, ConnectionQuality, DisconnectReason } = LK;
    const on = (event, handler) => next.on(event, (...args) => { if (room === next) handler(...args); });
    on(RoomEvent.ParticipantConnected, (participant) => onPresent(participant.identity));
    on(RoomEvent.ParticipantActive, (participant) => onPresent(participant.identity));
    on(RoomEvent.ParticipantDisconnected, (participant) => onGone(participant.identity));
    on(RoomEvent.TrackSubscribed, (track, publication, participant) => arrived(publication, participant));
    on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => onTrackGone(participant.identity, kindOf(publication), track.mediaStreamTrack));
    on(RoomEvent.DataReceived, (payload, participant) => {
      // The server names the sender, so nobody can speak for somebody else.
      if (!participant) return;
      let data;
      try { data = JSON.parse(new TextDecoder().decode(payload)); } catch (_) { return; }
      if (data && typeof data === "object") onMessage(participant.identity, data);
    });
    on(RoomEvent.Reconnecting, () => {
      onLink(false);
      clearTimeout(giveUp);
      giveUp = setTimeout(() => { if (room === next) { next.removeAllListeners(); next.disconnect(false).catch(() => {}); lost(""); } }, RECONNECT_FOR + 3000);
    });
    on(RoomEvent.Reconnected, () => { clearTimeout(giveUp); onLink(true); });
    on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
      participant.mtWeak = quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost;
    });
    on(RoomEvent.Disconnected, (reason) => lost({ [DisconnectReason.PARTICIPANT_REMOVED]: "removed", [DisconnectReason.ROOM_DELETED]: "ended" }[reason] || ""));
  }

  let giveUp = 0;
  function lost(reason) {
    clearTimeout(giveUp);
    attempt += 1;
    room = null;
    shown = new Map();
    Object.keys(sent).forEach((kind) => { sent[kind] = null; });
    onClosed(reason);
  }

  function kindOf(publication) {
    const { Source } = LK.Track;
    return { [Source.Camera]: "cam", [Source.Microphone]: "mic", [Source.ScreenShare]: "screen", [Source.ScreenShareAudio]: "sound" }[publication.source] || "";
  }

  function arrived(publication, participant) {
    const kind = kindOf(publication);
    if (!kind) return;
    onTrack(participant.identity, kind, publication.track.mediaStreamTrack, publication.trackName);
  }

  const participantOf = (id) => room && room.remoteParticipants.get(id);

  // ─── Sending ─────────────────────────────────────────────────────────────
  function publish(kind, track) {
    wanted[kind] = track || null;
    sync(kind);
  }

  /** `label`: told to the viewers with the track, see onRelayShare in meeting.js. */
  function share(stream, label) {
    shareKind = label || "screen";
    publish("screen", stream ? stream.getVideoTracks()[0] : null);
    publish("sound", stream ? stream.getAudioTracks()[0] : null);
  }

  function sync(kind) {
    jobs[kind] = jobs[kind].then(() => bringInLine(kind)).catch((err) => console.warn("[Meeting] The media server did not take the", kind, err && err.message));
  }

  async function bringInLine(kind) {
    const target = room;
    const track = wanted[kind];
    const current = sent[kind];
    if (!target || (current ? current.source === track : !track)) return;
    // Another microphone goes into the running channel, so the voice is not interrupted.
    if (current && track && kind === "mic") {
      await current.publication.track.replaceTrack(track, { userProvidedTrack: true });
      track.enabled = micOn();
      if (room === target) sent[kind] = { source: track, publication: current.publication };
      return;
    }
    if (current) {
      sent[kind] = null;
      await target.localParticipant.unpublishTrack(current.source, false);
    }
    if (!track || track.readyState === "ended" || room !== target) return;
    const publication = await target.localParticipant.publishTrack(kind === "mic" ? await keepMuted(track) : track, settingsFor(kind, track));
    if (kind === "mic") track.enabled = micOn();
    if (room === target) sent[kind] = { source: track, publication };
  }

  // Muting is `enabled = false` on the track itself. LiveKit switches every track it takes over on, a moment
  // after it got it, so the microphone is handed over first and published only when it is muted again.
  async function keepMuted(track) {
    const own = new LK.LocalAudioTrack(track, undefined, true);
    track.enabled = micOn();
    await new Promise((resolve) => setTimeout(resolve));
    track.enabled = micOn();
    return own;
  }

  function settingsFor(kind, track) {
    const { Source } = LK.Track;
    const layers = (list, height) => list.filter((layer) => layer[1] < height).map(([w, h, rate, fps]) => new LK.VideoPreset(w, h, rate, fps));
    if (kind === "mic") return { source: Source.Microphone, audioPreset: { maxBitrate: VOICE_BITRATE, priority: "high" }, dtx: true, red: true };
    if (kind === "sound") return { source: Source.ScreenShareAudio, audioPreset: { maxBitrate: SHARED_SOUND_BITRATE }, dtx: false, red: false, forceStereo: true };
    const height = track.getSettings().height || 720;
    if (kind === "screen") {
      return {
        source: Source.ScreenShare, name: shareKind, videoCodec: "vp8", simulcast: true, degradationPreference: "maintain-resolution",
        screenShareEncoding: { maxBitrate: 6000000, maxFramerate: 30 }, screenShareSimulcastLayers: layers(SHARE_LAYERS, height),
      };
    }
    return {
      source: Source.Camera, videoCodec: "vp8", simulcast: true, degradationPreference: "maintain-framerate",
      videoEncoding: { maxBitrate: height >= 1000 ? 4500000 : height >= 700 ? 2500000 : 1200000, maxFramerate: 30 },
      videoSimulcastLayers: layers(CAMERA_LAYERS, height),
    };
  }

  /** Send a message to some people, or to everyone connected here. True when it was handed over. */
  function send(ids, message) {
    if (!room || !ids.length) return false;
    room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), { reliable: true, destinationIdentities: ids })
      .catch((err) => console.warn("[Meeting] A message was not sent", err && err.message));
    return true;
  }

  // ─── Receiving only what is shown ────────────────────────────────────────
  let shown = new Map();      // person -> width of their picture in real pixels

  /** `sizes`: person -> width of their picture on this screen; people without an entry are not visible. */
  function show(sizes) {
    shown = sizes;
    if (room) room.remoteParticipants.forEach((participant, id) => {
      const publication = participant.getTrackPublication(LK.Track.Source.Camera);
      if (publication && publication.track) fit(id, publication);
    });
  }

  function fit(id, publication) {
    // A little under a layer's size is not worth the next larger one.
    const width = Math.round((shown.get(id) || 0) * 0.9);
    const step = !width ? 0 : width <= 480 ? 480 : width <= 960 ? 960 : 1920;
    if (publication.mtStep === step) return;
    publication.mtStep = step;
    if (!step) { publication.setEnabled(false); return; }
    publication.setEnabled(true);
    publication.setVideoDimensions({ width: step, height: (step * 9) / 16 });
  }

  return {
    connect, leave, publish, share, send, show,
    get connected() { return !!room; },
    get connecting() { return !!joining; },
    has: (id) => !!participantOf(id),
    /** Their connection for sound and video stands; before that they are only announced. */
    active: (id) => !!(participantOf(id) || {}).isActive,
    /** Nothing that person sends is still on its way to us. */
    complete(id) {
      const participant = participantOf(id);
      return !!participant && participant.isActive && [...participant.trackPublications.values()].every((publication) => publication.track);
    },
    weak: (id) => !!(participantOf(id) || {}).mtWeak,
    stats(id) {
      const participant = participantOf(id);
      const tracks = participant ? [...participant.trackPublications.values()].map((publication) => publication.track).filter(Boolean) : [];
      return Promise.all(tracks.map((track) => track.getRTCStatsReport().catch(() => null)));
    },
  };
};
