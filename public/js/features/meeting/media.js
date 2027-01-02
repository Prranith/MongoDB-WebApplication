/*
 * meeting/media.js
 * Camera, microphone and speaker of the person on this device: permissions,
 * device choice, on/off, and the level meters behind "is speaking".
 * Loaded before meeting.js, which creates one instance.
 */
window.MeetingParts = window.MeetingParts || {};

MeetingParts.createMedia = function (options) {
  "use strict";

  const { onChange, onTrack } = options;
  const PREFS_KEY = "codeleaf.meeting.devices";
  const VIDEO = { width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 }, frameRate: { ideal: 30, max: 30 } };
  const AUDIO = { channelCount: 1, sampleRate: { ideal: 48000 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const NOUN = { mic: "microphone", cam: "camera" };

  const prefs = Object.assign({ camId: "", micId: "", speakerId: "", camOn: true, micOn: true }, readPrefs());
  const tracks = { mic: null, cam: null };
  const problems = { mic: null, cam: null };
  const busy = { mic: false, cam: false };
  let devices = { cam: [], mic: [], speaker: [] };
  let running = false;
  let session = 0;          // a newer start or a stop makes older permission answers void
  let context = null;
  let selfMeter = null;

  function readPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || "null") || {}; } catch (_) { return {}; }
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
  }

  // What went wrong and what the person can do about it.
  function explain(kind, err) {
    const noun = NOUN[kind];
    const Noun = noun[0].toUpperCase() + noun.slice(1);
    const text = String((err && err.message) || "");
    switch (err && err.name) {
      case "NotAllowedError":
      case "SecurityError":
        if (/system/i.test(text)) return { title: `${Noun} is blocked by your system`, help: `Allow ${noun} access for this browser in your system's privacy settings, then try again.` };
        if (/dismissed/i.test(text)) return { title: `${Noun} needs your permission`, help: "Try again and choose Allow when the browser asks." };
        return { title: `${Noun} is blocked`, help: `Open the site controls next to the address, allow the ${noun}, then try again.` };
      case "NotFoundError":
      case "OverconstrainedError":
        return { title: `No ${noun} found`, help: "Connect one and try again, or join without it." };
      case "NotReadableError":
      case "AbortError":
        return { title: `${Noun} is in use`, help: `Close other apps that use the ${noun}, then try again.` };
      case "Unsupported":
        return { title: `${Noun} is not available`, help: "Open CodeLeaf over https in an up-to-date browser." };
      default:
        return { title: `${Noun} did not start`, help: text || "Try again." };
    }
  }

  function constraints(kind) {
    const id = kind === "cam" ? prefs.camId : prefs.micId;
    const known = id && devices[kind].some((device) => device.id === id);
    return Object.assign({}, kind === "cam" ? VIDEO : AUDIO, known ? { deviceId: { exact: id } } : kind === "cam" ? { facingMode: "user" } : {});
  }

  function capture(kinds) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(Object.assign(new Error(), { name: "Unsupported" }));
    const wanted = {};
    if (kinds.includes("cam")) wanted.video = constraints("cam");
    if (kinds.includes("mic")) wanted.audio = constraints("mic");
    return navigator.mediaDevices.getUserMedia(wanted);
  }

  function setTrack(kind, track) {
    const previous = tracks[kind];
    if (previous && previous !== track) { previous.onended = null; previous.stop(); }
    tracks[kind] = track || null;
    if (track) {
      problems[kind] = null;
      if ("contentHint" in track) track.contentHint = kind === "cam" ? "motion" : "speech";
      const id = track.getSettings ? track.getSettings().deviceId || "" : "";
      if (id) prefs[kind + "Id"] = id;
      track.onended = () => {
        if (tracks[kind] !== track) return;
        setTrack(kind, null);
        prefs[kind + "On"] = false;
        problems[kind] = { title: kind === "cam" ? "Camera was disconnected" : "Microphone was disconnected", help: "Connect it again or choose another one." };
        onChange();
      };
    }
    if (kind === "mic") {
      if (selfMeter) selfMeter.stop();
      selfMeter = track ? meter(new MediaStream([track])) : null;
    }
    onTrack(kind, tracks[kind]);
  }

  // Ask for the given kinds. One prompt for both when possible; when that
  // fails each is asked for on its own, so one missing device never blocks the other.
  async function acquire(kinds) {
    const mine = session;
    kinds.forEach((kind) => { busy[kind] = true; });
    onChange();
    const take = (stream, list) => {
      if (mine !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
      list.forEach((kind) => setTrack(kind, (kind === "cam" ? stream.getVideoTracks() : stream.getAudioTracks())[0] || null));
    };
    try {
      take(await capture(kinds), kinds);
    } catch (first) {
      for (const kind of kinds) {
        try {
          if (kinds.length === 1) throw first;
          take(await capture([kind]), [kind]);
        } catch (err) {
          if (mine === session) { setTrack(kind, null); problems[kind] = explain(kind, err); }
        }
      }
    }
    if (mine !== session) return;
    kinds.forEach((kind) => { busy[kind] = false; });
    await refreshDevices();
    onChange();
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const pick = (kind, fallback) => list.filter((device) => device.kind === kind && device.deviceId)
      .map((device, index) => ({ id: device.deviceId, label: device.label || `${fallback} ${index + 1}` }));
    devices = { cam: pick("videoinput", "Camera"), mic: pick("audioinput", "Microphone"), speaker: pick("audiooutput", "Speaker") };
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", () => { if (running) refreshDevices().then(onChange); });
  }

  const isOn = (kind) => prefs[kind + "On"] && !!tracks[kind];

  async function start() {
    if (running) return;
    running = true;
    session += 1;
    await refreshDevices();
    const wanted = ["mic", "cam"].filter((kind) => prefs[kind + "On"]);
    if (wanted.length) await acquire(wanted);
    else onChange();
  }

  function stop() {
    running = false;
    session += 1;
    ["mic", "cam"].forEach((kind) => {
      busy[kind] = false;
      problems[kind] = null;
      setTrack(kind, null);
    });
  }

  // Muting keeps the microphone open so unmuting is instant; a camera that is
  // off is really released, so its light goes out.
  async function toggle(kind, on = !isOn(kind)) {
    if (busy[kind]) return;
    prefs[kind + "On"] = on;
    savePrefs();
    if (kind === "mic" && tracks.mic) tracks.mic.enabled = on;
    else if (!on) setTrack(kind, null);
    else await acquire([kind]);
    onChange();
  }

  async function choose(kind, id) {
    prefs[kind + "Id"] = id;
    savePrefs();
    // Many phones cannot open two cameras at once.
    if (kind === "cam" && isOn("cam")) { tracks.cam.onended = null; tracks.cam.stop(); }
    if (kind !== "speaker" && isOn(kind)) await acquire([kind]);
    else if (kind === "mic") setTrack("mic", null);
    onChange();
  }

  // ─── Speaker ─────────────────────────────────────────────────────────────
  const canChooseSpeaker = "setSinkId" in HTMLMediaElement.prototype;

  function routeToSpeaker(element) {
    if (!canChooseSpeaker || !prefs.speakerId || element.sinkId === prefs.speakerId) return;
    if (devices.speaker.some((device) => device.id === prefs.speakerId)) element.setSinkId(prefs.speakerId).catch(() => {});
  }

  // Two short notes through the chosen speaker.
  function testSpeaker() {
    const ctx = audioContext();
    if (!ctx) return;
    const out = ctx.createMediaStreamDestination();
    [523, 784].forEach((frequency, index) => {
      const at = ctx.currentTime + 0.05 + index * 0.22;
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.25, at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
      tone.connect(gain).connect(out);
      tone.start(at);
      tone.stop(at + 0.32);
    });
    const player = new Audio();
    player.srcObject = out.stream;
    routeToSpeaker(player);
    player.play().catch(() => {});
    setTimeout(() => { player.srcObject = null; }, 1200);
  }

  // ─── Levels ──────────────────────────────────────────────────────────────
  function audioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!context && Ctx) context = new Ctx();
    if (context && context.state === "suspended") context.resume().catch(() => {});
    return context;
  }

  function meter(stream) {
    const ctx = audioContext();
    if (!ctx || !stream.getAudioTracks().length) return null;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return {
      /** Loudness now, 0 (silence) to 1. */
      level() {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
        return Math.min(1, Math.sqrt(sum / samples.length) * 4);
      },
      stop() { source.disconnect(); },
    };
  }

  // ─── What the other participants receive ─────────────────────────────────
  // A call always starts with one audio and one video track, silent and black
  // where a device is off. Both directions are then negotiated once, and
  // turning a device on later only swaps the track.
  let silence = null;
  let black = null;
  function outgoing() {
    if (!silence) {
      const ctx = audioContext();
      if (ctx) silence = ctx.createMediaStreamDestination().stream.getAudioTracks()[0];
    }
    if (!black) {
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
      canvas.getContext("2d").fillRect(0, 0, 320, 180);
      if (canvas.captureStream) black = canvas.captureStream(1).getVideoTracks()[0];
    }
    return new MediaStream([tracks.mic || silence, tracks.cam || black].filter(Boolean));
  }

  return {
    start, stop, toggle, choose, outgoing, meter, audioContext, routeToSpeaker, testSpeaker, canChooseSpeaker,
    get micOn() { return isOn("mic"); },
    get camOn() { return isOn("cam"); },
    get running() { return running; },
    get devices() { return devices; },
    get problems() { return problems; },
    track: (kind) => tracks[kind],
    isBusy: (kind) => busy[kind],
    chosen: (kind) => prefs[kind + "Id"],
    level: () => (selfMeter && isOn("mic") ? selfMeter.level() : 0),
  };
};
