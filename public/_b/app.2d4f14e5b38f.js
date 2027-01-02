/* js/features/meeting/ui.js */
/*
 * meeting/ui.js
 * Small building blocks of the meeting screens: icons, menus, dialogs, notices.
 * Text from participants only ever reaches the page through textContent.
 */
window.MeetingParts = window.MeetingParts || {};

// How the connection to someone is described, on their tile and in the people list.
MeetingParts.LINK_TEXT = {
  connecting: "Connecting…", reconnecting: "Reconnecting…", failed: "Could not connect", poor: "Poor connection",
};

MeetingParts.ui = (() => {
  "use strict";

  /** An element: el("button.mt-x", { title: "…" }, child, "text"). Children are nodes or plain text. */
  function el(spec, attributes, ...children) {
    const [tag, ...classes] = spec.split(".");
    const node = document.createElement(tag || "div");
    if (classes.length) node.className = classes.join(" ");
    Object.entries(attributes || {}).forEach(([name, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? "" : value);
    });
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  }

  /** An icon from the sprite in index.html (symbols mi-<name>). */
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "mt-i");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#mi-" + name);
    svg.append(use);
    return svg;
  }

  function setIcon(node, name) {
    const use = node.querySelector("use");
    if (use && use.getAttribute("href") !== "#mi-" + name) use.setAttribute("href", "#mi-" + name);
  }

  function initials(name) {
    const words = String(name || "").trim().split(/[\s_-]+/).filter(Boolean);
    if (!words.length) return "?";
    const first = Array.from(words[0])[0];
    return (words.length > 1 ? first + Array.from(words[words.length - 1])[0] : first).toUpperCase();
  }

  function copyText(text) {
    const fallback = () => {
      const area = el("textarea", { readonly: true, style: "position:fixed;opacity:0" });
      area.value = text;
      document.body.append(area);
      area.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch (_) {}
      area.remove();
      return copied;
    };
    if (!navigator.clipboard) return Promise.resolve(fallback());
    return navigator.clipboard.writeText(text).then(() => true, fallback);
  }

  // ─── Menus ───────────────────────────────────────────────────────────────
  // One menu at a time. items: "-" (divider), { heading }, { node } (own
  // content), or { label, detail, icon, keys, checked, danger, run }.
  let menu = null;

  function closeMenu(returnFocus) {
    if (!menu) return;
    const { node, anchor } = menu;
    menu = null;
    node.remove();
    anchor.setAttribute("aria-expanded", "false");
    if (returnFocus && anchor.isConnected) anchor.focus();
  }

  function openMenu(anchor, label, items) {
    const again = menu && menu.anchor === anchor;
    closeMenu();
    if (again) return;
    const node = el("div.mt-menu", { role: "menu", "aria-label": label });
    items.filter(Boolean).forEach((item) => {
      if (item === "-") { node.append(el("div.mt-menu-line", { role: "separator" })); return; }
      if (item.heading) { node.append(el("div.mt-menu-head", null, item.heading)); return; }
      if (item.node) { node.append(item.node); return; }
      const choice = item.checked !== undefined;
      node.append(el("button.mt-menu-item" + (item.danger ? ".is-danger" : ""), {
        type: "button", tabindex: "-1",
        role: choice ? (item.toggle ? "menuitemcheckbox" : "menuitemradio") : "menuitem",
        "aria-checked": choice ? String(!!item.checked) : null,
        onclick: () => { closeMenu(true); item.run(); },
      },
      choice ? el("span.mt-menu-check", null, item.checked ? icon("check") : "") : item.icon ? icon(item.icon) : null,
      el("span.mt-menu-text", null, item.label, item.detail ? el("small", null, item.detail) : null),
      item.keys ? el("kbd.ide-kbd", null, item.keys) : null));
    });
    node.addEventListener("keydown", onMenuKey);
    (anchor.closest("#meeting-container") || document.body).append(node);
    menu = { node, anchor };
    anchor.setAttribute("aria-expanded", "true");
    placeMenu();
    const first = node.querySelector('[aria-checked="true"]') || node.querySelector("button, input");
    if (first) first.focus({ preventScroll: true });
  }

  // Below the anchor when there is room, else above; always inside the window.
  function placeMenu() {
    const at = menu.anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu.node;
    const below = at.bottom + 4 + height <= innerHeight - 8;
    const top = below ? at.bottom + 4 : Math.max(8, at.top - height - 4);
    const left = at.left + width <= innerWidth - 8 ? at.left : at.right - width;
    menu.node.style.top = top + "px";
    menu.node.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + "px";
  }

  function onMenuKey(event) {
    const controls = [...menu.node.querySelectorAll("button, input")];
    const at = controls.indexOf(document.activeElement);
    const go = (index) => { event.preventDefault(); controls[(index + controls.length) % controls.length].focus(); };
    event.stopPropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowRight") go(at + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(controls.length - 1);
    else if (event.key === "Escape") { event.preventDefault(); closeMenu(true); }
    else if (event.key === "Tab") closeMenu(true);
  }

  document.addEventListener("pointerdown", (event) => {
    if (menu && !menu.node.contains(event.target) && !menu.anchor.contains(event.target)) closeMenu();
  }, true);
  addEventListener("resize", () => closeMenu());

  // ─── Dialog ──────────────────────────────────────────────────────────────
  // The browser's own modal dialog: focus stays inside and Escape closes it.
  // Resolves to true when the action was chosen.
  function dialog({ title, body, action, danger }) {
    return new Promise((resolve) => {
      const node = el("dialog.mt-dialog", { "aria-label": title },
        el("form", { method: "dialog" },
          el("h2", null, title),
          el("div.mt-dialog-body", null, body),
          el("div.mt-dialog-actions", null,
            el("button.ide-btn", { value: "" }, action ? "Cancel" : "Close"),
            action ? el("button.ide-btn." + (danger ? "mt-btn-red" : "ide-btn-primary"), { value: "yes" }, action) : null)));
      node.addEventListener("keydown", (event) => event.stopPropagation());
      node.addEventListener("click", (event) => { if (event.target === node) node.close(""); });
      node.addEventListener("close", () => { node.remove(); resolve(node.returnValue === "yes"); });
      document.body.append(node);
      node.showModal();
    });
  }

  // ─── Notices ─────────────────────────────────────────────────────────────
  // Short messages at the top of the stage, at most three. With actions a
  // notice stays longer; the same key replaces the notice it had before.
  function notices(host) {
    function dismiss(node) { clearTimeout(node._timer); node.remove(); }
    function show(text, { tone = "", key = "", actions = [], seconds } = {}) {
      [...host.children].filter((node) => key && node.dataset.key === key).forEach(dismiss);
      while (host.children.length > 2) dismiss(host.firstElementChild);
      const node = el("div.mt-notice" + (tone ? ".is-" + tone : ""), { "data-key": key }, el("span", null, text));
      actions.forEach((action) => node.append(el("button.ide-btn", { type: "button", onclick: () => { dismiss(node); action.run(); } }, action.label)));
      if (actions.length || tone === "error") node.append(el("button.mt-icon", { type: "button", "aria-label": "Dismiss", onclick: () => dismiss(node) }, icon("close")));
      host.append(node);
      const life = seconds || (actions.length ? 12 : tone === "error" ? 8 : 4);
      if (life !== Infinity) node._timer = setTimeout(() => dismiss(node), life * 1000);
    }
    return { show, clear: () => [...host.children].forEach(dismiss), drop: (key) => [...host.children].filter((node) => node.dataset.key === key).forEach(dismiss) };
  }

  return { el, icon, setIcon, initials, copyText, openMenu, closeMenu, dialog, notices, get menuOpen() { return !!menu; } };
})();

;
/* js/features/meeting/media.js */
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

;
/* js/features/meeting/relay.js */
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

;
/* js/features/meeting/stage.js */
/*
 * meeting/stage.js
 * The video area: gallery with pages, speaker view, shared content with a
 * strip of people, self view, and the picture in the small floating window.
 * Tiles are kept and moved, never rebuilt, so videos do not flicker.
 */
window.MeetingParts = window.MeetingParts || {};

/** The largest 16:9 tiles that show `count` people in width x height. */
MeetingParts.fitTiles = function (count, width, height, gap) {
  let best = { columns: 1, width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const w = Math.floor(Math.min((width - gap * (columns - 1)) / columns, ((height - gap * (rows - 1)) / rows) * (16 / 9)));
    if (w > best.width) best = { columns, width: w, height: Math.floor((w * 9) / 16) };
  }
  return best;
};

MeetingParts.createStage = function (options) {
  "use strict";

  const { stage, people, share, onPin, openPersonMenu, onStopShare, onBackToEditor, routeToSpeaker } = options;
  const { el, icon, setIcon, initials } = MeetingParts.ui;
  const { fitTiles } = MeetingParts;
  const GAP = 8;
  const MAX_PER_PAGE = 16;

  const main = el("div.mt-main");
  const grid = el("div.mt-grid");
  const strip = el("div.mt-strip");
  const gridPager = makePager("gallery");
  const stripPager = makePager("people");
  stage.prepend(main, grid, gridPager.node, strip, stripPager.node);

  const tiles = new Map();
  const view = { mode: "gallery", pinned: "", spotlight: "", contentOnly: false, hideSelf: false, mini: false, speaker: "" };
  let content = null;       // the element showing shared content

  function makePager(noun) {
    const pager = { page: 0, pages: 1 };
    const turn = (step) => { pager.page = Math.max(0, Math.min(pager.page + step, pager.pages - 1)); render(); };
    const label = el("span", { role: "status" });
    const previous = el("button.mt-icon", { type: "button", "aria-label": `Previous ${noun} page`, onclick: () => turn(-1) }, icon("left"));
    const next = el("button.mt-icon", { type: "button", "aria-label": `Next ${noun} page`, onclick: () => turn(1) }, icon("right"));
    pager.node = el("div.mt-pager", { hidden: true }, previous, label, next);
    pager.show = (total, perPage) => {
      pager.pages = Math.max(1, Math.ceil(total / Math.max(1, perPage)));
      pager.page = Math.min(pager.page, pager.pages - 1);
      pager.node.hidden = pager.pages < 2;
      const text = `${pager.page + 1} of ${pager.pages}`;
      if (label.textContent !== text) label.textContent = text;
      previous.disabled = pager.page === 0;
      next.disabled = pager.page === pager.pages - 1;
      return pager.page * perPage;
    };
    return pager;
  }

  // ─── Tiles ───────────────────────────────────────────────────────────────
  function makeTile(id) {
    const tile = { id, stream: null };
    tile.video = el("video", { autoplay: true, playsinline: true });
    tile.video.muted = true;       // sound comes from a separate audio element
    tile.avatar = el("div.mt-avatar", { "aria-hidden": "true" });
    tile.link = el("div.mt-tile-link", { hidden: true });
    tile.hand = el("span.mt-plate-hand", { hidden: true });
    tile.mic = el("span.mt-plate-mic", { hidden: true, title: "Muted" }, icon("mic-off"));
    tile.name = el("span.mt-plate-name");
    tile.poor = el("span.mt-plate-poor", { hidden: true, title: "Poor connection" }, icon("signal"));
    tile.pin = el("span.mt-plate-pin", { hidden: true }, icon("pin"));
    tile.more = el("button.mt-icon.mt-tile-more", {
      type: "button", "aria-haspopup": "menu", "aria-expanded": "false",
      onclick: () => openPersonMenu(tile.more, id),
      ondblclick: (event) => event.stopPropagation(),
    }, icon("more"));
    tile.node = el("div.mt-tile", {
      role: "group", ondblclick: () => onPin(id),
      oncontextmenu: (event) => { event.preventDefault(); openPersonMenu(tile.more, id); },
    }, tile.video, tile.avatar, tile.link, el("div.mt-plate", null, tile.hand, tile.mic, tile.name, tile.poor, tile.pin), tile.more);
    if (id === "self") tile.node.classList.add("is-self");
    tiles.set(id, tile);
    return tile;
  }

  function updateTile(tile, person) {
    const linked = person.link === "ok" || person.link === "poor";
    const showVideo = person.camOn && linked && !!person.stream;
    const stream = showVideo ? person.stream : null;
    if (tile.stream !== stream) { tile.stream = stream; tile.video.srcObject = stream; }
    tile.video.hidden = !showVideo;
    tile.avatar.hidden = showVideo;
    tile.avatar.textContent = initials(person.name);
    tile.link.hidden = linked;
    tile.link.textContent = MeetingParts.LINK_TEXT[person.link] || "";
    tile.hand.hidden = !person.hand;
    if (person.hand && tile.hand.dataset.place !== String(person.hand)) {
      tile.hand.dataset.place = person.hand;
      tile.hand.replaceChildren(icon("hand"), String(person.hand));
      tile.hand.title = `Hand raised, number ${person.hand}`;
    }
    tile.mic.hidden = person.micOn;
    tile.poor.hidden = person.link !== "poor";
    tile.name.textContent = person.isSelf ? `${person.name} (you)` : person.name;
    const held = view.pinned === person.id ? "Pinned" : view.spotlight === person.id ? "Spotlighted" : "";
    tile.pin.hidden = !held;
    tile.pin.title = held;
    setIcon(tile.pin, held === "Spotlighted" ? "spotlight" : "pin");
    tile.more.setAttribute("aria-label", `Options for ${person.name}`);
    tile.node.setAttribute("aria-label", [tile.name.textContent, person.micOn ? "" : "muted", person.hand ? "hand raised" : "",
      person.camOn ? "" : "camera off", linked ? (person.link === "poor" ? "poor connection" : "") : tile.link.textContent, held.toLowerCase()].filter(Boolean).join(", "));
  }

  // Children of a container in the given order, moving only what must move.
  // A moved video pauses, so it is started again.
  function fill(container, nodes) {
    [...container.children].forEach((node) => { if (!nodes.includes(node)) node.remove(); });
    nodes.forEach((node, index) => {
      if (container.children[index] === node) return;
      container.insertBefore(node, container.children[index] || null);
      node.querySelectorAll("video").forEach((video) => { if (video.srcObject) video.play().catch(() => {}); });
    });
  }

  // ─── Shared content ──────────────────────────────────────────────────────
  function contentFor(shared) {
    if (!shared) { content = null; return null; }
    if (content && content._stream === shared.stream && content._name === shared.name) return content;
    // A preview of the entire screen would show itself over and over.
    const video = shared.mine && shared.surface === "monitor" ? null : el("video", { autoplay: true, playsinline: true });
    if (video) {
      video.muted = shared.mine;
      video.srcObject = shared.stream;
      if (!shared.mine) routeToSpeaker(video);
      video.play().catch(() => {});
    }
    const what = shared.kind === "editor" ? "the CodeLeaf editor" : shared.surface === "monitor" ? "your entire screen" : shared.surface === "window" ? "a window" : shared.surface === "browser" ? "a browser tab" : "your screen";
    content = el("div.mt-content" + (shared.mine ? ".is-mine" : ""), { role: "group", "aria-label": shared.mine ? "Your shared content" : `Shared by ${shared.name}` },
      video,
      shared.mine
        ? el("div.mt-content-mine", null, icon("share"), el("span", null, `You are sharing ${what}`),
          shared.kind === "editor" && el("button.ide-btn.ide-btn-primary", { type: "button", onclick: onBackToEditor }, "Back to editor"),
          el("button.ide-btn.ide-btn-danger", { type: "button", onclick: onStopShare }, "Stop sharing"))
        : el("div.mt-plate", null, icon("share"), el("span.mt-plate-name", null, `${shared.name} is sharing`)));
    content._stream = shared.stream;
    content._name = shared.name;
    return content;
  }

  // ─── Layout ──────────────────────────────────────────────────────────────
  function layout(list, shared) {
    const others = list.filter((person) => !person.isSelf);
    const has = (id) => id && list.some((person) => person.id === id);
    const speaker = has(view.speaker) && view.speaker !== "self" ? view.speaker : others.length ? others[0].id : "self";
    const held = has(view.pinned) ? view.pinned : has(view.spotlight) ? view.spotlight : "";
    if (view.mini) return { main: shared && !shared.mine ? "content" : held && held !== "self" ? held : speaker, side: [] };
    const seen = view.hideSelf && others.length ? others : [...others, ...list.filter((person) => person.isSelf)];
    if (shared) return { main: "content", side: view.contentOnly ? [] : seen.map((person) => person.id) };
    const focus = held || (view.mode === "speaker" && others.length ? speaker : "");
    if (focus) return { main: focus, side: seen.map((person) => person.id).filter((id) => id !== focus) };
    if (list.length === 1) return { main: "self", side: [] };
    if (others.length === 1) return { main: others[0].id, side: seen.length > 1 ? ["self"] : [], corner: true };
    return { main: "", grid: seen.map((person) => person.id), side: [] };
  }

  function render() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const list = people();
    const shared = share();
    tiles.forEach((tile, id) => { if (!list.some((person) => person.id === id)) { tile.video.srcObject = null; tile.node.remove(); tiles.delete(id); } });
    list.forEach((person) => updateTile(tiles.get(person.id) || makeTile(person.id), person));
    if (!width || !height) return;

    const plan = layout(list, shared);
    const node = (id) => tiles.get(id).node;
    const pad = view.mini ? 0 : width < 600 ? 6 : 10;
    const inner = { w: width - pad * 2, h: height - pad * 2 };
    let box = { left: pad, top: pad, w: inner.w, h: inner.h };

    // Strip: beside the content on wide stages, below it on tall ones.
    let shownInStrip = [];
    stripPager.node.hidden = true;
    stage.classList.toggle("has-corner", !!plan.corner);
    if (plan.corner && plan.side.length) {
      const w = Math.round(Math.max(116, Math.min(232, inner.w * 0.2)));
      shownInStrip = plan.side;
      placeBox(strip, { left: width - pad - w - 8, top: height - pad - (w * 9) / 16 - 8, w, h: (w * 9) / 16 }, w);
    } else if (plan.side.length) {
      const beside = width >= 640 && width > height * 1.15;
      const total = plan.side.length;
      if (beside) {
        const w = Math.round(Math.max(150, Math.min(248, inner.w * 0.17)));
        const each = (w * 9) / 16 + GAP;
        let fits = Math.max(1, Math.floor((inner.h + GAP) / each));
        if (total > fits) fits = Math.max(1, Math.floor((inner.h + GAP - 36) / each));
        const start = stripPager.show(total, fits);
        shownInStrip = plan.side.slice(start, start + fits);
        placeBox(strip, { left: width - pad - w, top: pad, w, h: inner.h - (stripPager.node.hidden ? 0 : 36) }, w);
        placeBox(stripPager.node, { left: width - pad - w, top: height - pad - 28, w, h: 28 });
        box.w = inner.w - w - GAP;
      } else {
        const w = Math.round(Math.min(220, Math.max(112, (inner.h * 0.18 * 16) / 9), (inner.w - GAP * 2) / 3));
        const h = Math.round((w * 9) / 16);
        let fits = Math.max(1, Math.floor((inner.w + GAP) / (w + GAP)));
        const paged = total > fits;
        const start = stripPager.show(total, fits);
        shownInStrip = plan.side.slice(start, start + fits);
        const pagerHeight = paged ? 30 : 0;
        placeBox(strip, { left: pad, top: height - pad - h - pagerHeight, w: inner.w, h }, w);
        placeBox(stripPager.node, { left: pad, top: height - pad - 26, w: inner.w, h: 26 });
        box.h = inner.h - h - GAP - pagerHeight;
      }
    }

    // Gallery: as many as stay readable per page, the rest on further pages.
    let shownInGrid = [];
    gridPager.node.hidden = true;
    if (plan.grid) {
      const smallest = width < 600 ? 150 : 216;
      const total = plan.grid.length;
      const capacity = (h) => {
        let count = Math.min(total, MAX_PER_PAGE);
        while (count > 2 && fitTiles(count, inner.w, h, GAP).width < Math.min(smallest, (inner.w - GAP) / 2)) count -= 1;
        return count;
      };
      let perPage = capacity(inner.h);
      let h = inner.h;
      if (perPage < total) { h = inner.h - 34; perPage = capacity(h); }
      const start = gridPager.show(total, perPage);
      shownInGrid = plan.grid.slice(start, start + perPage);
      // The last page keeps the tile size of a full one.
      const size = fitTiles(gridPager.pages > 1 ? perPage : shownInGrid.length, inner.w, h, GAP);
      placeBox(grid, { left: pad, top: pad, w: inner.w, h }, size.width);
      placeBox(gridPager.node, { left: pad, top: height - pad - 28, w: inner.w, h: 28 });
    }

    if (plan.main && plan.main !== "content" && !view.mini) {
      const size = fitTiles(1, box.w, box.h, 0);
      box = { left: box.left + (box.w - size.width) / 2, top: box.top + (box.h - size.height) / 2, w: size.width, h: size.height };
    }
    if (plan.main) placeBox(main, box);
    fill(main, plan.main === "content" ? [contentFor(shared)] : plan.main ? [node(plan.main)] : []);
    fill(grid, shownInGrid.map(node));
    fill(strip, shownInStrip.map(node));
    if (plan.main !== "content") contentFor(shared);
    main.hidden = !plan.main;
    grid.hidden = !plan.grid;
    strip.hidden = !shownInStrip.length;
  }

  function placeBox(node, box, tileWidth) {
    Object.assign(node.style, { left: `${Math.round(box.left)}px`, top: `${Math.round(box.top)}px`, width: `${Math.round(box.w)}px`, height: `${Math.round(box.h)}px` });
    if (tileWidth) node.style.setProperty("--tile", `${tileWidth}px`);
  }

  // ─── Reactions ───────────────────────────────────────────────────────────
  const reactions = el("div.mt-reactions", { "aria-hidden": "true" });
  stage.append(reactions);
  function react(emoji, name) {
    const node = el("div.mt-reaction", { style: `--x:${Math.round(Math.random() * 120 - 60)}px` }, el("span", null, emoji), el("small", null, name));
    reactions.append(node);
    while (reactions.children.length > 10) reactions.firstElementChild.remove();
    setTimeout(() => node.remove(), 3200);
  }

  let queued = 0;
  const observer = new ResizeObserver(() => { cancelAnimationFrame(queued); queued = requestAnimationFrame(render); });
  observer.observe(stage);

  return {
    render, react, view,
    setSpeaking(id, speaking) {
      const tile = tiles.get(id);
      if (tile) tile.node.classList.toggle("is-speaking", speaking);
    },
    /** Who is visible right now, with the width of their picture in real pixels. */
    shown() {
      const scale = Math.min(2, window.devicePixelRatio || 1);
      const sizes = new Map();
      tiles.forEach((tile, id) => { if (tile.node.isConnected && tile.node.clientWidth) sizes.set(id, tile.node.clientWidth * scale); });
      return sizes;
    },
    /** Play again what the browser held back until the person clicked. */
    resume() { stage.querySelectorAll("video").forEach((video) => { if (video.paused && video.srcObject) video.play().catch(() => {}); }); },
    reset() {
      tiles.forEach((tile) => { tile.video.srcObject = null; tile.node.remove(); });
      tiles.clear();
      content = null;
      main.replaceChildren();
      reactions.replaceChildren();
      gridPager.page = stripPager.page = 0;
      Object.assign(view, { mode: "gallery", pinned: "", spotlight: "", contentOnly: false, hideSelf: false, mini: false, speaker: "" });
    },
  };
};

;
/* js/features/meeting/panels.js */
/*
 * meeting/panels.js
 * The docked side panel: people, chat and meeting info. One is open at a time.
 */
window.MeetingParts = window.MeetingParts || {};

/** Message text as nodes: links become links, `code` and ``` blocks become code. Nothing is parsed as HTML. */
MeetingParts.messageNodes = function (text) {
  const { el } = MeetingParts.ui;
  const nodes = [];
  String(text).split(/(```[\s\S]+?```\n?|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/g).forEach((part) => {
    if (!part) return;
    if (part.startsWith("```") && part.length > 6) {
      nodes.push(el("pre", null, part.trimEnd().slice(3, -3).replace(/^\w*\n/, "").replace(/\n$/, "")));
    } else if (part.startsWith("`") && part.length > 2 && part.endsWith("`")) {
      nodes.push(el("code", null, part.slice(1, -1)));
    } else if (/^https?:\/\//.test(part)) {
      // Punctuation after an address belongs to the sentence, not the link.
      const address = part.replace(/[.,;:!?)\]}]+$/, "");
      nodes.push(el("a", { href: address, target: "_blank", rel: "noopener noreferrer nofollow" }, address), part.slice(address.length));
    } else nodes.push(part);
  });
  return nodes;
};

MeetingParts.createPanels = function (ctx) {
  "use strict";

  const { el, icon, initials } = MeetingParts.ui;
  const byId = (id) => document.getElementById(id);
  const panel = byId("meeting-panel");
  const bodies = { people: byId("meeting-people"), chat: byId("meeting-chat"), info: byId("meeting-info") };
  const titles = { people: "People", chat: "Chat", info: "Meeting info" };
  const search = byId("meeting-people-search");
  const peopleList = byId("meeting-people-list");
  const log = byId("meeting-chat-log");
  const jump = byId("meeting-chat-jump");
  const input = byId("meeting-chat-input");
  const recipient = byId("meeting-chat-to");
  const privacy = byId("meeting-chat-private");
  let current = "";
  let openedFrom = null;

  // ─── Opening and closing ─────────────────────────────────────────────────
  function open(name, focus = true) {
    if (!current && document.activeElement && document.activeElement !== document.body) openedFrom = document.activeElement;
    current = name;
    panel.hidden = false;
    panel.setAttribute("aria-label", titles[name]);
    byId("meeting-panel-title").textContent = titles[name];
    Object.entries(bodies).forEach(([key, body]) => { body.hidden = key !== name; });
    if (name === "people") renderPeople();
    if (name === "info") renderInfo();
    if (name === "chat") { renderChat(); scrollToNew(); unread = 0; }
    ctx.onChange();
    // On a touch screen a focused field would open the keyboard over the panel.
    if (focus && matchMedia("(pointer: coarse)").matches) byId("meeting-panel-close").focus({ preventScroll: true });
    else if (focus) (name === "chat" ? input : name === "people" ? search : byId("meeting-panel-close")).focus({ preventScroll: true });
  }

  function close() {
    if (!current) return;
    const inside = panel.contains(document.activeElement);
    if (current === "chat") divider = null;
    current = "";
    panel.hidden = true;
    ctx.onChange();
    if (inside && openedFrom && openedFrom.isConnected) openedFrom.focus();
    openedFrom = null;
  }

  const toggle = (name) => (current === name ? close() : open(name));

  // ─── People ──────────────────────────────────────────────────────────────
  const rows = new Map();

  function makeRow(id) {
    const row = { id };
    row.avatar = el("span.mt-face", { "aria-hidden": "true" });
    row.name = el("span.mt-row-name");
    row.note = el("small.mt-row-note");
    row.hand = el("span.mt-row-hand");
    row.mic = el("span.mt-row-mic", { role: "img" }, icon("mic"));
    row.more = el("button.mt-icon", { type: "button", "aria-haspopup": "menu", "aria-expanded": "false", onclick: () => ctx.openPersonMenu(row.more, id) }, icon("more"));
    row.node = el("li.mt-row", null, row.avatar, el("span.mt-row-text", null, row.name, row.note), row.hand, row.mic, row.more);
    rows.set(id, row);
    return row;
  }

  function renderPeople() {
    if (current !== "people") return;
    const everyone = ctx.people();
    const query = search.value.trim().toLowerCase();
    const matching = everyone.filter((person) => person.name.toLowerCase().includes(query));
    const hands = matching.filter((person) => person.hand).sort((a, b) => a.hand - b.hand);
    const rest = matching.filter((person) => !person.hand)
      .sort((a, b) => b.isSelf - a.isSelf || b.isHost - a.isHost || a.name.localeCompare(b.name));
    rows.forEach((row, id) => { if (!everyone.some((person) => person.id === id)) { row.node.remove(); rows.delete(id); } });
    const nodeFor = (person) => {
      const row = rows.get(person.id) || makeRow(person.id);
      row.avatar.textContent = initials(person.name);
      row.name.textContent = person.isSelf ? `${person.name} (you)` : person.name;
      row.note.textContent = [person.isHost ? "Organizer" : "", MeetingParts.LINK_TEXT[person.link]].filter(Boolean).join(" · ");
      row.hand.replaceChildren(...(person.hand ? [icon("hand"), String(person.hand)] : []));
      row.mic.setAttribute("aria-label", person.micOn ? "Microphone on" : "Muted");
      row.mic.title = person.micOn ? "Microphone on" : "Muted";
      row.mic.classList.toggle("is-off", !person.micOn);
      MeetingParts.ui.setIcon(row.mic, person.micOn ? "mic" : "mic-off");
      row.more.setAttribute("aria-label", `Options for ${person.name}`);
      return row.node;
    };
    const group = (title, list) => (list.length ? [el("li.mt-list-head", null, `${title} (${list.length})`), ...list.map(nodeFor)] : []);
    // Rebuilding the list must not take the keyboard focus out of it.
    const focused = peopleList.contains(document.activeElement) ? document.activeElement : null;
    peopleList.replaceChildren(...group("Raised hands", hands), ...group("In this meeting", rest),
      ...(matching.length ? [] : [el("li.mt-empty", null, "No one matches this name.")]));
    if (focused && focused.isConnected) focused.focus({ preventScroll: true });
    byId("meeting-ask-mute-all").hidden = !ctx.isHost() || !everyone.some((person) => !person.isSelf && person.micOn);
  }
  search.addEventListener("input", renderPeople);

  // ─── Chat ────────────────────────────────────────────────────────────────
  // { from, name, mine, text, at, to (private, name of the recipient), system, failed }
  let messages = [];
  let unread = 0;
  let divider = null;        // the first message that arrived while the chat was not shown
  let target = { id: "", name: "" };

  const isPrivate = (message) => !!message.to;
  const watching = () => current === "chat" && !document.hidden;
  const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  function add(message) {
    const entry = Object.assign({ at: Date.now() }, message);
    const follow = current === "chat" && (nearEnd() || entry.mine);
    if (entry.mine) divider = null;
    else if (!entry.system && (!watching() || !follow)) {
      if (!divider) divider = entry;
      if (!watching()) unread += 1;
    }
    messages.push(entry);
    if (messages.length > 1000) messages = messages.slice(-800);
    if (current === "chat") {
      renderChat();
      if (follow) log.scrollTop = log.scrollHeight;
      else jump.hidden = false;
    }
    ctx.onChange();
    return entry;
  }

  function renderChat() {
    if (!messages.length) {
      log.replaceChildren(el("p.mt-empty", null, "No messages yet. People who join later will not see earlier messages."));
      return;
    }
    let group = null;
    let last = null;
    const nodes = [];
    messages.forEach((message) => {
      if (message === divider) { nodes.push(el("div.mt-chat-new", { role: "separator" }, "New")); last = null; }
      if (message.system) {
        nodes.push(el("p.mt-chat-note", null, message.text, el("time", null, time(message.at))));
        last = null;
        return;
      }
      const joins = last && last.from === message.from && last.to === message.to && message.at - last.at < 5 * 60000;
      if (!joins) {
        const audience = !isPrivate(message) ? null : message.mine ? `Private to ${message.to}` : "Private to you";
        group = el("div.mt-chat-group" + (message.mine ? ".is-mine" : "") + (audience ? ".is-private" : ""), null,
          el("div.mt-chat-head", null, el("b", null, message.mine ? "You" : message.name), el("time", null, time(message.at)),
            audience ? el("span.mt-chat-audience", null, icon("lock"), audience) : null));
        nodes.push(group);
      }
      group.append(el("div.mt-chat-text", null, ...MeetingParts.messageNodes(message.text)));
      if (message.failed) group.append(el("div.mt-chat-failed", null, message.failed));
      last = message;
    });
    const at = log.scrollTop;
    log.replaceChildren(...nodes);
    log.scrollTop = at;
  }

  function scrollToNew() {
    const mark = log.querySelector(".mt-chat-new");
    if (mark) log.scrollTop = Math.max(0, mark.offsetTop - 12);
    else log.scrollTop = log.scrollHeight;
    jump.hidden = nearEnd();
  }
  jump.addEventListener("click", () => { log.scrollTop = log.scrollHeight; jump.hidden = true; });
  log.addEventListener("scroll", () => { if (nearEnd()) jump.hidden = true; }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (watching() && unread) { unread = 0; ctx.onChange(); } });

  function setTarget(id, name) {
    target = { id: id || "", name: id ? name : "" };
    renderRecipients();
  }

  function renderRecipients() {
    const others = ctx.people().filter((person) => !person.isSelf).sort((a, b) => a.name.localeCompare(b.name));
    // The person a private message was meant for may have left: never fall
    // back to everyone while a message is being written.
    const gone = target.id && !others.some((person) => person.id === target.id);
    recipient.replaceChildren(new Option("Everyone", ""), ...others.map((person) => new Option(person.name, person.id)),
      ...(gone ? [new Option(`${target.name} (left)`, target.id)] : []));
    recipient.value = target.id;
    privacy.hidden = !target.id;
    privacy.lastElementChild.textContent = gone ? `${target.name} has left the meeting.` : `Only ${target.name} will see this.`;
    input.placeholder = target.id ? `Message ${target.name}` : "Message everyone";
    bodies.chat.classList.toggle("is-private", !!target.id);
  }
  recipient.addEventListener("change", () => { setTarget(recipient.value, recipient.selectedOptions[0].textContent); input.focus(); });

  function fitInput() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight + 2, 140)}px`;
    byId("meeting-chat-send").disabled = !input.value.trim();
  }
  input.addEventListener("input", fitInput);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  });
  byId("meeting-chat-form").addEventListener("submit", (event) => { event.preventDefault(); send(); });

  function send() {
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    fitInput();
    ctx.sendChat(text, target);
  }

  // ─── Info ────────────────────────────────────────────────────────────────
  function renderInfo() {
    if (current !== "info") return;
    const info = ctx.info();
    byId("meeting-info-title").textContent = info.title;
    byId("meeting-info-room").textContent = info.room;
    byId("meeting-info-link").textContent = info.link;
    byId("meeting-info-host").textContent = info.host;
    byId("meeting-info-network").textContent = info.network;
  }

  return {
    open, close, toggle, add, setTarget, renderRecipients, renderInfo,
    render() { renderPeople(); renderInfo(); if (current === "chat") renderRecipients(); },
    get current() { return current; },
    get unread() { return unread; },
    reset() {
      close();
      messages = [];
      unread = 0;
      divider = null;
      search.value = "";
      input.value = "";
      fitInput();
      log.replaceChildren();
      rows.clear();
      peopleList.replaceChildren();
      setTarget("");
    },
  };
};

;
/* js/features/meeting/lobby.js */
/*
 * meeting/lobby.js
 * The screens before a meeting: start (new or join), the check of camera,
 * microphone and speaker, and the forms of both ways in.
 */
window.MeetingParts = window.MeetingParts || {};

MeetingParts.createLobby = function (options) {
  "use strict";

  const { media, onCreate, onJoin } = options;
  const { el, icon, setIcon, initials, copyText } = MeetingParts.ui;
  const byId = (id) => document.getElementById(id);
  const DRAFT_KEY = "codeleaf.meeting.createDraft";
  const nameKey = () => "codeleaf.meeting.name:" + ((window.Auth && Auth.user && Auth.user.id) || "guest");

  const modal = byId("meeting-modal");
  const choice = byId("meeting-screen-choice");
  const prejoin = byId("meeting-prejoin");
  const forms = { create: byId("meeting-screen-create"), join: byId("meeting-screen-join") };
  const names = { create: byId("meeting-create-name"), join: byId("meeting-user-name") };
  const titleInput = byId("meeting-create-title");
  const roomInput = byId("meeting-room-id");
  const quickRoom = byId("meeting-quick-room");
  const room = byId("meeting-create-room");
  const video = byId("meeting-preview-video");
  const problem = byId("meeting-preview-problem");
  const bars = byId("meeting-mic-level");
  let screen = "";           // "" (closed), "choice", "create" or "join"
  let levels = 0;

  // ─── Screens ─────────────────────────────────────────────────────────────
  function show(next) {
    screen = next;
    modal.classList.toggle("active", !!next);
    choice.style.display = next === "choice" ? "" : "none";
    forms.create.style.display = next === "create" ? "" : "none";
    forms.join.style.display = next === "join" ? "" : "none";
    prejoin.hidden = next !== "create" && next !== "join";
    byId("meeting-lobby-title").textContent = next === "create" ? "New meeting" : next === "join" ? "Join a meeting" : "Meetings";
    byId("meeting-lobby-back").setAttribute("aria-label", next === "choice" ? "Close meetings" : "Back to meetings");
    clearInterval(levels);
    say("");
    if (next === "create" || next === "join") {
      media.start();
      levels = setInterval(showLevel, 90);
      names[next].value = names[next].value || savedName();
      render();
    }
  }

  function showCreate() {
    show("create");
    const draft = readDraft();
    if (draft.name) names.create.value = draft.name;
    titleInput.value = draft.title || "";
    roomIds.start();
    titleInput.focus();
  }

  function showJoin(roomId) {
    show("join");
    if (roomId) roomInput.value = CodeLeafRoomIds.format(roomId);
    else if (!roomInput.value) roomInput.value = lastRoom();
    fieldError(roomInput, "");
    (roomInput.value ? names.join : roomInput).focus();
  }

  function showChoice() {
    media.stop();
    show("choice");
    quickRoom.value = lastRoom();
    byId("meeting-new").focus();
  }

  function close(keepMedia) {
    if (!keepMedia) media.stop();
    show("");
  }

  const lastRoom = () => { try { return CodeLeafRoomIds.format(localStorage.getItem("meeting_last_room") || ""); } catch (_) { return ""; } };
  const accountName = () => (window.Auth && Auth.user && Auth.user.name) || "";
  function savedName() {
    try { return localStorage.getItem(nameKey()) || accountName(); } catch (_) { return accountName(); }
  }
  function readDraft() {
    try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null") || {}; } catch (_) { return {}; }
  }
  function saveDraft() {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name: names.create.value, title: titleInput.value })); } catch (_) {}
  }
  names.create.addEventListener("input", saveDraft);
  titleInput.addEventListener("input", saveDraft);
  // The account name fills an empty field after signing in from here.
  addEventListener("codeleaf:auth-changed", () => {
    Object.values(names).forEach((input) => { if (!input.value) input.value = savedName(); });
    if (screen) render();
  });

  // ─── Room ID of a new meeting ────────────────────────────────────────────
  const roomIds = CodeLeafRoomIds.keep("/api/meeting/new-id", {
    active: () => screen === "create",
    onChange: (state) => {
      room.dataset.status = state.status;
      room.dataset.renewed = state.renewed ? "1" : "";
      byId("meeting-create-room-id").textContent = state.status === "ready" ? state.display : state.message;
    },
  });
  byId("meeting-room-copy").addEventListener("click", (event) => {
    const button = event.currentTarget;
    copyText(roomIds.state.display).then((copied) => {
      button.textContent = copied ? "Copied" : "Not copied";
      setTimeout(() => { button.textContent = "Copy"; }, 1500);
    });
  });
  byId("meeting-room-new").addEventListener("click", generateRoomId);
  byId("meeting-room-retry").addEventListener("click", () => roomIds.retry());
  byId("meeting-room-signin").addEventListener("click", () => roomIds.signIn());
  function generateRoomId() { roomIds.used(); roomIds.start(); }

  // ─── Devices ─────────────────────────────────────────────────────────────
  const preview = new MediaStream();
  function render() {
    if (screen !== "create" && screen !== "join") return;
    const camera = media.camOn ? media.track("cam") : null;
    if (preview.getVideoTracks()[0] !== (camera || undefined)) {
      preview.getVideoTracks().forEach((track) => preview.removeTrack(track));
      if (camera) preview.addTrack(camera);
      video.srcObject = camera ? preview : null;
      if (camera) video.play().catch(() => {});
    }
    video.hidden = !camera;
    byId("meeting-preview-off").hidden = !!camera;
    byId("meeting-preview-face").textContent = initials(names[screen].value);
    byId("meeting-preview-state").textContent = media.isBusy("cam") ? "Starting your camera…" : "Your camera is off";

    const problems = [["cam", media.problems.cam], ["mic", media.problems.mic]].filter(([, found]) => found);
    problem.hidden = !problems.length;
    problem.replaceChildren(...problems.map(([kind, found]) => el("div", null,
      el("p", null, el("b", null, found.title), " ", found.help),
      el("button.ide-btn", { type: "button", onclick: () => media.toggle(kind, true) }, "Try again"))));

    [["cam", "meeting-pre-cam", "Camera"], ["mic", "meeting-pre-mic", "Microphone"]].forEach(([kind, id, label]) => {
      const on = kind === "cam" ? media.camOn : media.micOn;
      const button = byId(id);
      button.setAttribute("aria-checked", String(on));
      button.setAttribute("aria-label", label);
      button.disabled = media.isBusy(kind);
      setIcon(button.parentElement, on ? kind : kind + "-off");
    });
    fillSelect("meeting-pick-cam", "cam", "No camera found");
    fillSelect("meeting-pick-mic", "mic", "No microphone found");
    byId("meeting-speaker-row").hidden = !media.canChooseSpeaker;
    fillSelect("meeting-pick-speaker", "speaker", "System default");
  }

  function fillSelect(id, kind, none) {
    const select = byId(id);
    const list = media.devices[kind];
    const key = JSON.stringify(list);
    if (select.dataset.key !== key) {
      select.dataset.key = key;
      select.replaceChildren(...(list.length ? list.map((device) => new Option(device.label, device.id)) : [new Option(none, "")]));
    }
    select.disabled = !list.length;
    if (list.some((device) => device.id === media.chosen(kind))) select.value = media.chosen(kind);
  }
  [["meeting-pick-cam", "cam"], ["meeting-pick-mic", "mic"], ["meeting-pick-speaker", "speaker"]].forEach(([id, kind]) => {
    byId(id).addEventListener("change", (event) => media.choose(kind, event.target.value));
  });
  byId("meeting-pre-cam").addEventListener("click", () => media.toggle("cam"));
  byId("meeting-pre-mic").addEventListener("click", () => media.toggle("mic"));
  byId("meeting-speaker-test").addEventListener("click", media.testSpeaker);
  Object.values(names).forEach((input) => input.addEventListener("input", () => { fieldError(input, ""); render(); }));

  bars.append(...Array.from({ length: 12 }, () => el("i")));
  function showLevel() {
    const lit = Math.round(Math.min(1, media.level() * 1.6) * bars.children.length);
    [...bars.children].forEach((bar, index) => bar.classList.toggle("is-lit", index < lit));
  }

  // ─── Forms ───────────────────────────────────────────────────────────────
  function fieldError(input, text) {
    const note = byId(input.id + "-error");
    input.setAttribute("aria-invalid", text ? "true" : "false");
    if (note) note.textContent = text;
    if (text) input.focus();
    return !text;
  }

  /** A message under the button of the open form. */
  function say(text, tone = "") {
    document.querySelectorAll(".meeting-form-status").forEach((node) => { node.textContent = text; node.dataset.tone = tone; });
  }

  function setBusy(label) {
    [["meeting-create-submit", "Start meeting"], ["meeting-join-submit", "Join now"]].forEach(([id, idle]) => {
      const button = byId(id);
      button.disabled = !!label;
      button.setAttribute("aria-busy", String(!!label));
      button.textContent = label || idle;
    });
  }

  function nameOf(form) {
    const name = names[form].value.trim().replace(/\s+/g, " ");
    if (!name) { fieldError(names[form], "Enter the name others will see"); return ""; }
    try { localStorage.setItem(nameKey(), name); } catch (_) {}
    return name;
  }

  // An ID, or an invite link pasted instead of the ID.
  const roomFrom = (value) => CodeLeafRoomIds.normalize((String(value).match(/\/j\/([^/?#\s]+)/) || [])[1] || value);

  function submitCreate() {
    const name = nameOf("create");
    if (name) onCreate({ name, title: titleInput.value.trim(), reserved: roomIds.current() });
  }
  function submitJoin() {
    const roomId = roomFrom(roomInput.value);
    if (!CodeLeafRoomIds.isValid(roomId)) { fieldError(roomInput, "Enter the 11-digit room ID, for example 123 4567 8901"); return; }
    const name = nameOf("join");
    if (name) onJoin({ name, roomId });
  }
  forms.create.addEventListener("submit", (event) => { event.preventDefault(); submitCreate(); });
  forms.join.addEventListener("submit", (event) => { event.preventDefault(); submitJoin(); });

  function onRoomInput(event) {
    const input = event.target;
    fieldError(input, "");
    if (input.value.includes("/j/")) input.value = CodeLeafRoomIds.format(roomFrom(input.value));
    else CodeLeafRoomIds.formatInput(input);
  }
  roomInput.addEventListener("input", onRoomInput);
  quickRoom.addEventListener("input", onRoomInput);
  byId("meeting-quick-join").addEventListener("submit", (event) => {
    event.preventDefault();
    const roomId = roomFrom(quickRoom.value);
    if (CodeLeafRoomIds.isValid(roomId)) MeetingRoom.showJoinScreen(roomId);
    else fieldError(quickRoom, "Enter the 11-digit room ID");
  });

  return {
    showChoice, showCreate, showJoin, close, render, say, setBusy, submitCreate, submitJoin, generateRoomId,
    forgetDraft() { roomIds.used(); try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) {} },
    nameError(text) { fieldError(names[screen] || names.join, text); },
    setName(name) { Object.values(names).forEach((input) => { input.value = name; }); },
    get screen() { return screen; },
  };
};

;
/* js/features/meeting.js */
/*
 * meeting.js
 * Video meetings with a small room API for the roster and the host role.
 *
 * A small meeting is a WebRTC mesh over PeerJS: every participant is connected
 * to every other one, the shortest way. A large one goes through a media server
 * (meeting/relay.js), because in a mesh everyone would send to everyone. The
 * room API says which of the two applies, and a running meeting moves from one
 * to the other person by person: the new way is opened first, and the old one
 * is closed when both sides see and hear each other over the new one. Somebody
 * who cannot reach the media server simply stays on direct links.
 *
 * This file owns the call: joining, the connections and their recovery, the
 * messages between participants, sharing, host actions and shortcuts. What is
 * drawn lives next to it: meeting/ui.js, media.js, relay.js, stage.js, panels.js, lobby.js.
 */

const MeetingRoom = (() => {
  "use strict";

  const { el, icon, setIcon, copyText, openMenu, closeMenu, dialog, notices } = MeetingParts.ui;
  const $ = (id) => document.getElementById(id);
  const container = $("meeting-container");
  const notice = notices($("meeting-notices"));

  const REACTIONS = [["👍", "Like"], ["❤️", "Love"], ["👏", "Applause"], ["😂", "Laugh"], ["😮", "Surprised"], ["🎉", "Celebrate"]];
  const DEFAULT_TITLE = "CodeLeaf Meeting";
  const GIVE_UP_AFTER = 45000;      // how long a lost participant is waited for

  // ─── State ─────────────────────────────────────────────────────────────
  const state = {
    roomId: "", title: DEFAULT_TITLE, name: "",
    peer: null, peerId: "",
    inCall: false, joining: false,
    isHost: false, hostPeerId: "",
    startedAt: 0,
    handAt: 0,
    share: null,            // what this person shares: { kind, stream, surface, calls }
    signalLost: false,      // the connection to the signalling server is down
    left: true,             // the room API knows we are not in the room
    network: "",
    mode: "mesh",           // what the server asks for: "mesh" (direct links) or "sfu" (the media server)
  };
  // Everyone else, by peer ID: { id, name, call, conn, stream, link, micOn,
  // camOn, handAt, share, audio, meter, ... }. `via` is the way their picture
  // and voice reach us now: "mesh" or "relay".
  let people = {};
  const seen = {};          // peer ID -> when the roster first named it
  const givenUp = {};       // peer ID -> not dialled again before this time

  const media = MeetingParts.createMedia({ onChange: onMediaChange, onTrack: onLocalTrack });
  const stage = MeetingParts.createStage({
    stage: $("meeting-stage"), people: roster, share: currentShare,
    onPin: togglePin, openPersonMenu, onStopShare: stopShare, onBackToEditor: minimizeMeeting, routeToSpeaker: media.routeToSpeaker,
  });
  const panels = MeetingParts.createPanels({
    people: roster, isHost: () => state.isHost, openPersonMenu, sendChat, info: meetingInfo,
    onChange: () => { if (panels.current === "chat") notice.drop("chat"); renderControls(); },
  });
  const relay = MeetingParts.createRelay({
    openSession: openMediaSession, micOn: () => media.micOn, onPresent: onRelayPresent, onGone: onRelayGone, onTrack: onRelayTrack, onTrackGone: onRelayTrackGone,
    onMessage: (id, data) => onMessage(personFor(id), data), onLink: onRelayLink, onClosed: onRelayClosed,
  });
  const lobby = MeetingParts.createLobby({ media, onCreate: createMeeting, onJoin: joinMeeting });

  // ─── Small helpers ─────────────────────────────────────────────────────
  const others = () => Object.values(people).filter((person) => !person.quiet);
  const formatRoom = (id) => CodeLeafRoomIds.format(id);
  const inviteLink = () => CodeLeafRoomIds.inviteUrl(state.roomId);
  const plain = (value, limit) => String(value === undefined || value === null ? "" : value).slice(0, limit);

  async function api(path, body) {
    const response = await fetch("/api/meeting/" + path, body && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (response.headers.get("Date")) state.clockOffset = Date.parse(response.headers.get("Date")) - Date.now();
    return Object.assign({ httpStatus: response.status }, data);
  }

  let selfView = null;
  function selfStream() {
    const track = media.track("cam");
    if (!track) return null;
    if (!selfView || selfView.getVideoTracks()[0] !== track) selfView = new MediaStream([track]);
    return selfView;
  }

  /** Everyone in the meeting as the stage and the panels show them, in joining order. */
  function roster() {
    const hands = [{ id: "self", handAt: state.handAt }, ...others()].filter((person) => person.handAt).sort((a, b) => a.handAt - b.handAt);
    const place = (id) => hands.findIndex((person) => person.id === id) + 1;
    return [
      { id: "self", name: state.name, isSelf: true, stream: selfStream(), micOn: media.micOn, camOn: media.camOn, hand: place("self"), link: "ok", isHost: state.isHost },
      ...others().map((person) => ({
        id: person.id, name: person.name || "Joining…", isSelf: false, stream: person.stream, micOn: person.micOn,
        camOn: person.camOn && (person.via !== "relay" || !!person.relay.cam),
        hand: place(person.id), link: person.link === "ok" && person.poor ? "poor" : person.link, isHost: person.id === state.hostPeerId,
      })),
    ];
  }

  let renderQueued = 0;
  /** Draw everything from the state, once per frame however often it is asked for. */
  function render() {
    if (renderQueued) return;
    renderQueued = requestAnimationFrame(() => {
      renderQueued = 0;
      if (!state.inCall) return;
      stage.render();
      panels.render();
      renderControls();
      offerInvite();
      showToRelay();
    });
  }

  // ─── Devices of this person ────────────────────────────────────────────
  function onLocalTrack(kind, track) {
    Object.values(people).forEach((person) => replaceTrack(person.call, kind === "cam" ? "video" : "audio", track));
    if (state.inCall) relay.publish(kind, track);
  }

  function replaceTrack(call, kind, track) {
    const connection = call && call.peerConnection;
    if (!connection) return;
    const transceiver = connection.getTransceivers().find((item) => item.receiver.track && item.receiver.track.kind === kind);
    if (transceiver) transceiver.sender.replaceTrack(track || null).then(tuneSenders, () => {});
  }

  let announced = "";
  function onMediaChange() {
    lobby.render();
    if (!state.inCall) return;
    const now = `${media.micOn}${media.camOn}`;
    if (now !== announced) {
      announced = now;
      broadcast({ type: "mic-toggle", micOn: media.micOn, silent: sendsNothing() });
      broadcast({ type: "video-toggle", videoOn: media.camOn });
    }
    render();
  }

  async function toggleDevice(kind) {
    await media.toggle(kind);
    if (!state.inCall) return;
    const problem = media.problems[kind];
    if (problem) notice.show(`${problem.title}. ${problem.help}`, { tone: "error", key: "device-" + kind });
    else {
      notice.drop("device-" + kind);
      announce(kind === "mic" ? (media.micOn ? "Microphone on" : "Microphone off") : media.camOn ? "Camera on" : "Camera off");
    }
  }
  const toggleMic = () => toggleDevice("mic");
  const toggleCamera = () => toggleDevice("cam");

  /** For screen readers only: the buttons already show it to everyone else. */
  function announce(text) { $("meeting-announcer").textContent = text; }

  // ─── Creating and joining ──────────────────────────────────────────────
  let created = null;       // a room that was created but could not be entered yet

  async function createMeeting({ name, title, reserved }) {
    if (state.joining) return;
    if (window.Auth && !Auth.user) { Auth.require(lobby.submitCreate, { title: "Start your meeting", detail: "The details you entered are kept." }); return; }
    lobby.setBusy("Starting…");
    lobby.say("");
    try {
      if (!created) {
        const data = await api("create", { hostName: name, roomTitle: title || DEFAULT_TITLE, preferredRoomId: reserved.roomId, preferredRoomIdToken: reserved.token });
        if (data.status !== "ok") {
          if (data.httpStatus === 409) lobby.generateRoomId();
          throw new Error(data.error || "The meeting could not be created. Try again.");
        }
        created = { roomId: data.roomId, title: data.roomTitle || title || DEFAULT_TITLE };
        lobby.forgetDraft();
      }
      state.title = created.title;
      if (await startCall(created.roomId, name)) created = null;
    } catch (err) {
      lobby.say(err instanceof TypeError ? "The server did not answer. Check your connection and try again." : err.message, "error");
    } finally {
      lobby.setBusy("");
    }
  }

  async function joinMeeting({ name, roomId }) {
    if (state.joining) return;
    if (window.Auth && !Auth.user) { Auth.require(lobby.submitJoin, { title: "Join the meeting", detail: `Room ${formatRoom(roomId)}` }); return; }
    lobby.setBusy("Joining…");
    lobby.say("");
    state.title = DEFAULT_TITLE;
    await startCall(roomId, name);
    lobby.setBusy("");
  }

  /** Connect to signalling, enter the room on the server, then open the call. True when it opened. */
  async function startCall(roomId, name) {
    state.joining = true;
    endConnections();
    Object.assign(state, { roomId, name, left: false });
    try { localStorage.setItem("meeting_last_room", roomId); } catch (_) {}
    try {
      const [, data] = await Promise.all([media.start(), openPeer().then(() => joinRoom())]);
      if (data.status !== "ok") { refuseEntry(data); return false; }
      enterCall(data);
      return true;
    } catch (err) {
      endConnections();
      showProblem(err instanceof TypeError ? "The server did not answer. Check your connection and try again." : err.message);
      return false;
    } finally {
      state.joining = false;
    }
  }

  const joinRoom = () => api("join", { roomId: state.roomId, participantName: state.name, peerId: state.peerId });

  function refuseEntry(data) {
    forgetActiveCall();
    endConnections();
    const message = {
      MEETING_NOT_FOUND: "No meeting has this room ID. It may have ended.",
      MEETING_ENDED: "This meeting has ended.",
      DISPLAY_NAME_TAKEN: "Someone in the meeting already uses this name",
      ACCOUNT_ALREADY_JOINED: "You are already in this meeting in another window. Leave it there first; after a crash this clears within a minute.",
      CREATOR_ALREADY_PRESENT: "You are already in this meeting in another window. Leave it there first; after a crash this clears within a minute.",
      REMOVED_FROM_MEETING: "You were removed from this meeting.",
    }[data.code] || data.error || "The meeting could not be joined. Try again.";
    if (data.code === "DISPLAY_NAME_TAKEN" && lobby.screen) { lobby.nameError(message); return; }
    showProblem(message);
  }

  function showProblem(message) {
    if (lobby.screen !== "create" && lobby.screen !== "join") lobby.showJoin(state.roomId);
    lobby.say(message, "error");
  }

  function enterCall(data) {
    state.inCall = true;
    state.title = data.roomTitle || state.title;
    state.isHost = !!data.isHost;
    state.hostPeerId = data.hostPeerId || "";
    state.startedAt = Date.now();
    lobby.close(true);
    $("meeting-exit-screen").hidden = true;
    container.hidden = false;
    document.body.classList.add("meeting-active");
    rememberActiveCall();
    setAddress(callAddress());
    announced = `${media.micOn}${media.camOn}`;
    inviteOffered = false;
    panels.add({ system: true, text: "You joined" });
    startTimers();
    setMode(data.mediaMode);
    stage.render();
    render();
    ["mic", "cam"].forEach((kind) => {
      const problem = media.problems[kind];
      if (problem) notice.show(`${problem.title}. ${problem.help}`, { tone: "error", key: "device-" + kind });
    });
    $("meeting-mic").focus({ preventScroll: true });
    pollStatus(true);
  }

  // ─── Signalling ────────────────────────────────────────────────────────
  // The signalling service sometimes does not answer the first time, so a
  // failed first attempt is repeated once before anybody is told.
  async function openPeer() {
    try { return await signIn(7000); } catch (err) {
      if (err.final) throw err;
      const failed = state.peer;
      state.peer = null;
      if (failed) { try { failed.destroy(); } catch (_) {} }
      return signIn(12000);
    }
  }

  // The signalling service passes on about three messages a second, so every one that is not needed makes
  // connecting slower. Sound and video share one path (max-bundle), and TCP addresses are left out: two
  // browsers cannot reach each other over them, because neither of them listens.
  function sendFewerCandidates(peer) {
    const socket = peer.socket;
    if (!socket || typeof socket.send !== "function") return;
    const send = socket.send.bind(socket);
    socket.send = (message) => {
      const candidate = message && message.type === "CANDIDATE" && message.payload && message.payload.candidate;
      if (!candidate || !/ tcp /i.test(candidate.candidate || "")) send(message);
    };
  }

  function signIn(patience) {
    const final = (text) => Object.assign(new Error(text), { final: true });
    return new Promise((resolve, reject) => {
      if (typeof Peer === "undefined") { reject(final("The calling component did not load. Check your connection and reload the page.")); return; }
      state.peerId = "peer-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const peer = new Peer(state.peerId, {
        debug: 0,
        config: { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }], bundlePolicy: "max-bundle" },
      });
      state.peer = peer;
      sendFewerCandidates(peer);
      const timer = setTimeout(() => reject(new Error("The call service did not answer. Try again in a moment.")), patience);
      peer.on("open", () => { clearTimeout(timer); setSignalLost(false); resolve(); });
      peer.on("call", onIncomingCall);
      peer.on("connection", (conn) => adoptConnection(personFor(conn.peer), conn));
      peer.on("disconnected", () => {
        if (state.peer !== peer || peer.destroyed || !state.inCall) return;
        setSignalLost(true);
      });
      peer.on("error", (err) => {
        if (state.peer !== peer) return;
        if (!state.inCall) {
          clearTimeout(timer);
          reject(err.type === "browser-incompatible" ? final("This browser does not support video calls.") : new Error("The call service cannot be reached. Check your connection and try again."));
          return;
        }
        // "Could not connect to peer <id>": that browser is gone.
        const gone = err.type === "peer-unavailable" && people[(String(err.message).match(/peer-[0-9a-z]+$/i) || [])[0]];
        if (gone && gone.link !== "ok") forget(gone, 60000);
      });
    });
  }

  // While the signalling server is away existing connections keep working;
  // only new people cannot be reached, so it is retried until it is back.
  function setSignalLost(lost) {
    if (state.signalLost !== lost) { state.signalLost = lost; render(); }
    clearTimeout(state.signalTimer);
    if (!lost) return;
    state.signalTimer = setTimeout(() => {
      const peer = state.peer;
      if (!peer || peer.destroyed || !state.inCall) return;
      if (peer.disconnected) { try { peer.reconnect(); } catch (_) {} }
      if (state.signalLost) setSignalLost(true);
    }, 3000);
  }

  // ─── Connections to the others ─────────────────────────────────────────
  function personFor(id) {
    return people[id] || (people[id] = {
      id, name: "", call: null, conn: null, stream: null, link: "connecting", since: Date.now(),
      micOn: true, camOn: true, handAt: 0, share: null, poor: false,
      quiet: !!givenUp[id],      // someone who could not be reached before is shown once connected
      via: "mesh", relay: {},    // relay: what the media server delivers from them, { mic, cam, screen, sound }
    });
  }

  function dial(person) {
    if (!state.peer || state.peer.disconnected || state.peer.destroyed) return;
    person.dialledAt = Date.now();
    const call = state.peer.call(person.id, media.outgoing(), { metadata: { kind: "camera", name: state.name }, sdpTransform: voiceQuality });
    if (call) adoptCall(person, call, true);
    if (!person.conn || !person.conn.open) {
      const conn = state.peer.connect(person.id, { reliable: true });
      if (conn) adoptConnection(person, conn);
    }
  }

  function onIncomingCall(call) {
    const kind = call.metadata && call.metadata.kind;
    if (kind === "screen" || kind === "editor-screen") { onIncomingShare(call); return; }
    const person = personFor(call.peer);
    if (!person.name && call.metadata) person.name = plain(call.metadata.name, 60);
    // Two people who dial each other at the same moment keep one call: the
    // one started by the smaller peer ID.
    const mine = person.call;
    if (mine && person.dialled && (person.link !== "ok" || person.via === "relay") && Date.now() - person.dialledAt < 8000 && state.peerId < call.peer) return;
    call.answer(media.outgoing(), { sdpTransform: voiceQuality });
    adoptCall(person, call, false);
  }

  function adoptCall(person, call, dialled) {
    const previous = person.call;
    person.call = call;
    person.dialled = dialled;
    person.callAt = Date.now();
    person.direct = null;
    if (previous && previous !== call) { try { previous.close(); } catch (_) {} }
    call.on("stream", (stream) => {
      if (person.call !== call) return;
      person.direct = stream;
      if (person.via === "relay") { if (!call.peerConnection || isConnected(call.peerConnection)) backToDirect(person); return; }
      person.stream = stream;
      attachSound(person, stream);
      // The stream is announced before the browsers have found a way to each other.
      if (!call.peerConnection || isConnected(call.peerConnection)) setLink(person, "ok");
    });
    call.on("close", () => { if (person.call === call) onCallLost(person); });
    call.on("error", (err) => console.warn("[Meeting] Call problem with", person.id, err && err.type));
    const connection = call.peerConnection;
    if (connection) {
      connection.addEventListener("iceconnectionstatechange", () => {
        if (person.call !== call) return;
        if (person.via === "relay") { if (isConnected(connection) && person.direct) backToDirect(person); return; }
        if (connection.iceConnectionState === "disconnected") setLost(person);
        else if (isConnected(connection) && person.stream) setLink(person, "ok");
        else if (isConnected(connection) && person.direct) useDirect(person);      // the media server went away meanwhile
      });
    }
    render();
  }

  const isConnected = (connection) => ["connected", "completed"].includes(connection.iceConnectionState);

  // Someone never reached is still being connected to, not reconnected to.
  function setLost(person) {
    if (person.link !== "failed") setLink(person, person.reached ? "reconnecting" : "connecting");
    else render();
  }

  function setLink(person, link) {
    if (person.link !== link) {
      person.since = Date.now();
      person.link = link;
      if (link === "ok") {
        delete givenUp[person.id];
        person.quiet = false;
        person.reached = true;
        if (person.name) greet(person);
        if (person.via === "mesh") openShareCall(person);
        tuneSenders();
      }
    }
    render();
  }

  function greet(person) {
    if (person.welcomed) return;
    person.welcomed = true;
    panels.add({ system: true, text: `${person.name} joined` });
    if (Date.now() - state.startedAt > 6000) notice.show(`${person.name} joined`);
  }

  function onCallLost(person) {
    person.call = null;
    person.direct = null;
    if (person.via === "relay" && !person.goodbye && state.inCall) return;
    person.stream = null;
    if (person.goodbye || !state.inCall) { forget(person); return; }
    setLost(person);
  }

  /** Take someone out of the meeting on this screen. `pause`: do not dial them again for so many ms. */
  function forget(person, pause) {
    if (people[person.id] !== person) return;
    delete people[person.id];
    delete seen[person.id];
    if (pause) givenUp[person.id] = Date.now() + pause;
    ["call", "conn"].forEach((key) => { const link = person[key]; person[key] = null; if (link) { try { link.close(); } catch (_) {} } });
    if (person.share && person.share.call) { try { person.share.call.close(); } catch (_) {} }
    if (state.share && state.share.calls[person.id]) { try { state.share.calls[person.id].close(); } catch (_) {} delete state.share.calls[person.id]; }
    if (person.meter) person.meter.stop();
    if (person.audio) { person.audio.srcObject = null; person.audio.remove(); }
    if (person.welcomed && state.inCall) panels.add({ system: true, text: `${person.name} left` });
    panels.renderRecipients();
    if (state.inCall) tuneSenders();       // the others can have a better picture now
    render();
  }

  // In the meeting, but no connection to them can be made (a firewall, a VPN).
  // They stay on the list, so both sides know who is missing.
  function setUnreachable(person) {
    if (person.link === "failed") return;
    setLink(person, "failed");
    notice.show(`Could not connect to ${person.name || "a participant"}. A firewall or VPN may block the call. Still trying.`, { tone: "error" });
  }

  // After a change of network the picture comes back first; messages and shared content have links of their own.
  function keepComplete(person, now) {
    if (!state.peer || state.peer.disconnected || state.peer.destroyed) return;
    if ((!person.conn || !person.conn.open) && state.peerId < person.id && now - Math.max(person.connAt || 0, person.callAt || 0) > 10000) {
      person.connAt = now;
      const conn = state.peer.connect(person.id, { reliable: true });
      if (conn) adoptConnection(person, conn);
    }
    openShareCall(person);
  }

  // Every two seconds: dial people the roster names and we are not connected
  // to, retry lost connections, give up on those that stay away.
  function superviseLinks() {
    const now = Date.now();
    Object.values(people).forEach((person) => {
      if (person.link === "ok") { if (person.via === "mesh") keepComplete(person, now); return; }
      if (awaitingRelay(person)) return;
      if (person.link === "failed") { if (now - (person.dialledAt || 0) > 30000) dial(person); return; }
      const waited = now - person.since;
      if (waited > (person.stream || person.welcomed ? GIVE_UP_AFTER : 25000)) {
        if (person.listed && !person.quiet) setUnreachable(person); else forget(person, 60000);
        return;
      }
      // An answered call may still be looking for a way through; it reports its own failure.
      const stuck = !person.call || now - (person.dialledAt || person.since) > (person.stream ? 20000 : 9000);
      // Only one side redials at first, the one that called before, so the two attempts do not collide.
      const mine = person.call ? person.dialled : state.peerId < person.id;
      if (stuck && now - (person.dialledAt || 0) > 4000 && (mine || waited > 14000)) dial(person);
    });
  }

  function onRoster(ids, first) {
    const now = Date.now();
    const mine = ids.indexOf(state.peerId);
    ids.forEach((id, place) => {
      if (!id || id === state.peerId || people[id] || (givenUp[id] || 0) > now) return;
      seen[id] = seen[id] || now;
      // A newcomer dials everyone who came before (the list is in joining order), so two people who join at the
      // same moment do not call each other twice. The others only step in when that did not happen.
      if (!(first && place < mine) && !givenUp[id] && now - seen[id] <= 6000) return;
      const person = personFor(id);
      if (first) person.welcomed = true;       // was here before us: no "joined" message
      if (person.link !== "ok" && !awaitingRelay(person)) dial(person);
    });
    Object.values(people).forEach((person) => { person.listed = ids.includes(person.id); });
    Object.values(people).forEach((person) => { if (!person.listed && person.link !== "ok" && (person.relayLostAt || Date.now() - person.since > 3000)) forget(person); });
  }

  // Over direct links everyone sends their video to everyone, so the picture
  // sent gets smaller as the meeting grows: [people, bits per second, height].
  const DIRECT_QUALITY = [[1, 5000000, 1080], [2, 3000000, 1080], [4, 1500000, 720], [6, 900000, 540], [12, 400000, 360], [Infinity, 200000, 270]];
  const VOICE_BITRATE = 96000;
  const SHARED_SOUND_BITRATE = 256000;

  const directQuality = (count) => DIRECT_QUALITY.find(([people]) => count <= people);

  function tuneSenders() {
    const direct = others().filter((person) => person.call);
    const [, rate, height] = directQuality(direct.length);
    direct.forEach((person) => tuneCall(person.call, rate, height, VOICE_BITRATE));
    if (state.share) {
      const calls = Object.values(state.share.calls);
      calls.forEach((call) => tuneCall(call, calls.length <= 2 ? 6000000 : calls.length <= 4 ? 4000000 : 2000000, 0, SHARED_SOUND_BITRATE, "maintain-resolution"));
    }
  }

  // What each side asks the other to send: Opus at a high rate, with a spare
  // copy of each moment so that a lost packet is not heard. Browsers settle
  // for about 32 kbit/s when nothing is said.
  // A browser starts at 300 kbit/s and needs about 20 seconds to trust a good line. Told where to start, the
  // picture is sharp from the first seconds; on a slow line it still goes down at once.
  const quickStart = MeetingParts.quickStart;
  const opus = (settings) => (sdp) => {
    const found = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
    if (!found) return sdp;
    return sdp.replace(new RegExp(`a=fmtp:${found[1]} (.*)`), (line, given) => {
      const values = new Map(given.trim().split(";").map((pair) => pair.trim().split("=")).filter(([key]) => key));
      Object.entries(settings).forEach(([key, value]) => values.set(key, value));
      return `a=fmtp:${found[1]} ${[...values].map(([key, value]) => `${key}=${value}`).join(";")}`;
    });
  };
  const voice = opus({ maxaveragebitrate: VOICE_BITRATE, maxplaybackrate: 48000, useinbandfec: 1 });
  const voiceQuality = (sdp) => quickStart(Math.min(2500, directQuality(others().length)[1] / 2000))(voice(sdp));
  const sharedSound = opus({ maxaveragebitrate: SHARED_SOUND_BITRATE, maxplaybackrate: 48000, useinbandfec: 1, stereo: 1, "sprop-stereo": 1 });
  const sharedSoundQuality = (sdp) => quickStart(1500)(sharedSound(sdp));

  /** `height`: the tallest picture to send, 0 for the original size. */
  function tuneCall(call, rate, height, soundRate, preference = "maintain-framerate") {
    const connection = call && call.peerConnection;
    if (!connection) return;
    connection.getSenders().forEach((sender) => {
      if (!sender.track) return;
      const parameters = sender.getParameters();
      if (!parameters.encodings || !parameters.encodings.length) return;
      if (sender.track.kind === "audio") {
        parameters.encodings[0].maxBitrate = soundRate;
        sender.setParameters(parameters).catch(() => {});
        return;
      }
      const original = sender.track.getSettings().height || height;
      const scale = height ? Math.max(1, original / height) : 1;
      Object.assign(parameters.encodings[0], { maxBitrate: rate, scaleResolutionDownBy: scale, maxFramerate: 30 });
      parameters.degradationPreference = preference;
      sender.setParameters(parameters).catch(() => {});
    });
  }

  // ─── The media server ──────────────────────────────────────────────────
  let relayRetryAt = 0;
  let relayFailures = 0;
  let directSince = 0;      // since when everybody is reached directly again

  /** The room API says which way this meeting goes now. */
  function setMode(mode) {
    const next = mode === "sfu" ? "sfu" : "mesh";
    if (state.mode !== next) { state.mode = next; state.modeAt = Date.now(); relayRetryAt = 0; relayFailures = 0; directSince = 0; }
    followMode();
  }

  async function openMediaSession() {
    const data = await api("media", { roomId: state.roomId, peerId: state.peerId });
    if (data.status !== "ok") throw new Error(data.error || "No access to the media server.");
    return data;
  }

  function followMode() {
    if (!state.inCall) return;
    const now = Date.now();
    if (state.mode === "sfu") {
      if (!relay.connected && !relay.connecting && now >= relayRetryAt) joinRelay();
      if (relay.connected) Object.values(people).forEach((person) => {
        if (person.via !== "relay") settle(person);
        else if (person.call) relay.send([person.id], { type: "relay-ready" });
      });
      return;
    }
    if (!relay.connected) return;
    // Small again: reach everyone directly, and only then let go of the server.
    let waiting = false;
    Object.values(people).forEach((person) => {
      if (person.via !== "relay") { waiting = waiting || (person.link !== "ok" && person.link !== "failed"); return; }
      waiting = true;
      person.returnSince = person.returnSince || now;
      if (person.direct && person.call && isConnected(person.call.peerConnection)) { backToDirect(person); return; }
      // One side dials first, so the two attempts do not collide.
      const mine = state.peerId < person.id || now - person.returnSince > 7000;
      if (mine && now - (person.dialledAt || 0) > 20000) dial(person);
    });
    // Shared content also needs its direct link first. Not for ever: the other side may have stopped it.
    if (now - state.modeAt < 25000) waiting = waiting || sharesOnRelay();
    if (waiting) directSince = 0;
    else if (!directSince) directSince = now;
    else if (now - directSince > 6000) { directSince = 0; leaveRelay(); }
  }

  const isShareConnected = (call) => !!call && !!call.peerConnection && isConnected(call.peerConnection);
  function sharesOnRelay() {
    return others().some((person) => person.link !== "failed" && ((person.share && person.share.relay) || (state.share && !isShareConnected(state.share.calls[person.id]))));
  }

  function leaveRelay() {
    relay.leave();
    Object.values(people).forEach((person) => {
      Object.assign(person, { relay: {}, relaySeenAt: 0, relayReady: false, seesRelayShare: false });
      if (person.share && person.share.relay) endRemoteShare(person);
    });
    render();
  }

  async function joinRelay() {
    relay.publish("mic", media.track("mic"));
    relay.publish("cam", media.track("cam"));
    if (state.share) relay.share(state.share.stream, shareLabel(state.share));
    try {
      await relay.connect();
      relayFailures = 0;
      if (!relay.connected) return;
      // Whoever is not there yet is called directly, as in a small meeting, so nobody waits.
      Object.values(people).forEach((person) => { if (person.link !== "ok" && !relay.has(person.id) && !person.call) dial(person); });
    } catch (err) {
      relayFailures += 1;
      relayRetryAt = Date.now() + Math.min(60000, 4000 * 2 ** relayFailures);
      console.warn("[Meeting] No media server, staying on direct links:", err && err.message);
      superviseLinks();
    }
  }

  // Someone who will probably arrive through the media server is not called directly as well.
  function awaitingRelay(person) {
    if (state.mode !== "sfu") return false;
    const now = Date.now();
    if (relay.connecting) return now - person.since < 8000;
    if (!relay.connected) return false;
    if (relay.has(person.id)) return now - person.since < 12000;
    return now - (person.relayLostAt || 0) < 5000;
  }

  /** Neither a microphone nor a camera: the others need not wait for a picture or a voice. */
  const sendsNothing = () => !media.track("mic") && !media.track("cam");

  function hello() {
    return {
      type: "hello", name: state.name, silent: sendsNothing(), micOn: media.micOn, camOn: media.camOn, handAt: state.handAt, mode: state.mode,
      spotlight: state.isHost ? stage.view.spotlight === "self" ? state.peerId : stage.view.spotlight : undefined,
    };
  }

  /** `already`: they were connected before us. */
  function onRelayPresent(id, already) {
    if (already && !people[id]) personFor(id).welcomed = true;       // no "joined" message
    const person = personFor(id);
    if (!person.conn || !person.conn.open) relay.send([id], Object.assign({ from: state.name, ask: !person.greeted }, hello()));
    settle(person);
    render();
  }

  function onRelayTrack(id, kind, track, name) {
    const person = personFor(id);
    person.relay[kind] = track;
    if (kind === "cam") showToRelay();
    if (kind === "screen") { onRelayShare(person, name); return; }
    if (kind === "sound") {
      const share = person.share;
      if (share && share.relay && !share.stream.getTracks().includes(track)) share.stream.addTrack(track);
      return;
    }
    if (person.via === "relay") showRelay(person); else settle(person);
  }

  function onRelayTrackGone(id, kind, track) {
    const person = people[id];
    if (!person || person.relay[kind] !== track) return;
    person.relay[kind] = null;
    if (kind === "screen") { if (person.share && person.share.relay) endRemoteShare(person); return; }
    if (person.via === "relay" && kind !== "sound") showRelay(person);
  }

  // Resolves when a video really shows pictures, so changing over leaves no black gap.
  function firstPicture(track) {
    return new Promise((resolve) => {
      const video = el("video", { autoplay: true, playsinline: true });
      const done = () => { clearTimeout(timer); video.srcObject = null; resolve(); };
      const timer = setTimeout(done, 3000);
      video.muted = true;
      video.addEventListener("loadeddata", done, { once: true });
      video.srcObject = new MediaStream([track]);
      video.play().catch(() => {});
    });
  }

  // Everything this person sends arrives through the media server: change over.
  async function settle(person) {
    if (person.via === "relay" || person.settling || state.mode !== "sfu" || !relay.complete(person.id)) return;
    // They may still be starting to send. Someone without a microphone never sends sound, so this wait ends.
    const sending = person.relay.mic && (person.relay.cam || !person.camOn);
    person.relaySeenAt = person.relaySeenAt || Date.now();
    if (person.stream && !sending && Date.now() - person.relaySeenAt < 4000) return;
    // A direct link that works is never given up for nothing.
    if (person.stream && person.link === "ok" && !person.relay.mic && !person.relay.cam && !person.silent) return;
    person.settling = true;
    // Pictures come only for people on the screen; the others change over at once.
    if (person.relay.cam && person.stream && stage.shown().has(person.id)) await firstPicture(person.relay.cam);
    person.settling = false;
    if (people[person.id] !== person || state.mode !== "sfu" || !relay.complete(person.id)) return;
    person.via = "relay";
    person.relayAt = Date.now();
    person.returnSince = 0;
    showRelay(person);
    setLink(person, "ok");
    relay.send([person.id], { type: "relay-ready" });
    closeDirect(person);
  }

  function showRelay(person) {
    const { mic, cam } = person.relay;
    const shows = person.stream && person.stream.getVideoTracks()[0];
    if (!person.stream || (shows || null) !== (cam || null)) person.stream = new MediaStream(cam ? [cam] : []);
    if (mic) {
      const plays = person.audio && person.audio.srcObject && person.audio.srcObject.getAudioTracks()[0];
      if (plays !== mic) attachSound(person, new MediaStream([mic]));
    } else if (person.audio) {
      person.audio.srcObject = null;
      if (person.meter) { person.meter.stop(); person.meter = null; }
    }
    render();
  }

  // The direct link goes only when both sides have changed over.
  function closeDirect(person) {
    if (person.via !== "relay" || !person.relayReady || state.mode !== "sfu") return;
    const old = [person.call, person.conn].filter(Boolean);
    person.call = person.conn = person.direct = null;
    // What is still on its way gets a moment to arrive.
    setTimeout(() => old.forEach((link) => { try { link.close(); } catch (_) {} }), 1500);
    tuneSenders();
  }

  // A direct link to somebody we hear through the media server is up. It takes
  // over when the meeting is small again, or when they called because they lost the server.
  async function backToDirect(person) {
    if (person.returning || (state.mode === "sfu" && person.callAt < person.relayAt)) return;
    const { call, direct } = person;
    person.returning = true;
    const picture = direct.getVideoTracks()[0];
    if (picture && person.camOn && stage.shown().has(person.id)) await firstPicture(picture);
    person.returning = false;
    if (people[person.id] !== person || person.call !== call || person.direct !== direct || person.via !== "relay") return;
    useDirect(person);
  }

  function useDirect(person) {
    Object.assign(person, { via: "mesh", relayReady: false, returnSince: 0, stream: person.direct });
    attachSound(person, person.direct);
    setLink(person, "ok");
    openShareCall(person);
    tuneSenders();
  }

  let askWhy = 0;
  function onRelayGone(id) {
    const person = people[id];
    if (!person) return;
    const shared = person.share && person.share.relay;
    person.relay = {};
    person.relayReady = false;
    person.relaySeenAt = 0;
    person.seesRelayShare = false;
    if (shared) endRemoteShare(person);
    if (person.via !== "relay") return;
    if (person.direct && person.call && isConnected(person.call.peerConnection)) { useDirect(person); return; }
    person.via = "mesh";
    person.stream = null;
    person.relayLostAt = person.since = Date.now();
    setLost(person);
    clearTimeout(askWhy);       // did they leave, or only lose the server?
    askWhy = setTimeout(pollStatus, 700);
  }

  function onRelayLink(up) {
    Object.values(people).forEach((person) => { if (person.via === "relay") setLink(person, up ? "ok" : "reconnecting"); });
  }

  // The server is gone for us: try again at once, and call everyone directly if that fails.
  function onRelayClosed(reason) {
    if (reason === "removed") { finish("removed"); return; }
    if (reason === "ended") { if (!state.ending) finish("ended", (people[state.hostPeerId] || {}).name); return; }
    Object.keys(people).forEach(onRelayGone);
    relayRetryAt = 0;
    followMode();
  }

  let hiddenSince = 0;
  document.addEventListener("visibilitychange", () => { hiddenSince = document.hidden ? Date.now() : 0; showToRelay(); });
  /** Ask the media server only for pictures that are on this screen, in the size they have there. */
  function showToRelay() {
    if (!relay.connected) return;
    relay.show(hiddenSince && Date.now() - hiddenSince > 10000 ? new Map() : stage.shown());
  }

  // ─── Sound ─────────────────────────────────────────────────────────────
  // Voices play through their own audio elements, so a tile on another page
  // or behind shared content is still heard.
  function attachSound(person, stream) {
    if (!person.audio) {
      person.audio = el("audio", { autoplay: true, "data-meeting-audio": person.id });
      document.body.append(person.audio);
    }
    if (person.audio.srcObject !== stream) {
      person.audio.srcObject = stream;
      if (person.meter) person.meter.stop();
      person.meter = media.meter(stream);
    }
    media.routeToSpeaker(person.audio);
    person.audio.play().catch(() => {
      notice.show("Your browser is holding back the sound.", { key: "sound", seconds: Infinity, actions: [{ label: "Turn on sound", run: resumeSound }] });
    });
  }

  function resumeSound() {
    if (!state.inCall) return;
    media.audioContext();
    document.querySelectorAll("audio[data-meeting-audio]").forEach((audio) => { if (audio.paused) audio.play().then(() => notice.drop("sound"), () => {}); });
    stage.resume();
  }
  document.addEventListener("pointerdown", resumeSound, { passive: true });
  document.addEventListener("keydown", resumeSound, { passive: true });

  // Who is speaking, from the real sound level. The green outline follows the
  // voice; the large picture changes only when somebody else keeps talking.
  let lastSpoke = {};
  let candidate = { id: "", since: 0 };
  function watchVoices() {
    const now = Date.now();
    let loudest = { id: "", level: 0 };
    const listen = (id, level, on) => {
      const speaking = on && level > 0.045;
      if (speaking) lastSpoke[id] = now;
      stage.setSpeaking(id, on && now - (lastSpoke[id] || 0) < 500);
      if (speaking && id !== "self" && level > loudest.level) loudest = { id, level };
    };
    listen("self", media.level(), media.micOn);
    others().forEach((person) => listen(person.id, person.meter ? person.meter.level() : 0, person.micOn));
    if (loudest.id !== candidate.id) candidate = { id: loudest.id, since: now };
    const currentQuiet = now - (lastSpoke[stage.view.speaker] || 0) > 1200;
    if (candidate.id && candidate.id !== stage.view.speaker && now - candidate.since > 450 && (currentQuiet || now - candidate.since > 2500)) {
      stage.view.speaker = candidate.id;
      render();
    }
  }

  // Packet loss and round-trip time, from the browser's own statistics.
  async function measureLinks() {
    let worstTrip = 0;
    let worstLoss = 0;
    await Promise.all(others().map(async (person) => {
      const connection = person.call && person.call.peerConnection;
      const relayed = person.via === "relay";
      if ((!connection && !relayed) || person.link !== "ok") return;
      const reports = (relayed ? await relay.stats(person.id) : [await connection.getStats().catch(() => null)]).filter(Boolean);
      if (!reports.length) return;
      let lost = 0;
      let received = 0;
      let trip = 0;
      reports.forEach((report) => report.forEach((entry) => {
        if (entry.type === "inbound-rtp") { lost += entry.packetsLost || 0; received += entry.packetsReceived || 0; }
        if (entry.type === "candidate-pair" && entry.nominated && entry.currentRoundTripTime) trip = entry.currentRoundTripTime;
      }));
      const before = person.packets || { lost, received };
      person.packets = { lost, received };
      const newlyLost = Math.max(0, lost - before.lost);
      const total = newlyLost + Math.max(0, received - before.received);
      const loss = total > 20 ? newlyLost / total : 0;
      const bad = loss > 0.08 || trip > 0.5 || (relayed && relay.weak(person.id));
      const poor = bad && person.wasBad;       // two bad readings in a row
      person.wasBad = bad;
      worstTrip = Math.max(worstTrip, trip);
      worstLoss = Math.max(worstLoss, loss);
      if (poor !== person.poor) { person.poor = poor; render(); }
    }));
    state.network = others().some((person) => person.link === "ok")
      ? `${worstLoss > 0.08 || worstTrip > 0.5 ? "Poor" : worstLoss > 0.02 || worstTrip > 0.25 ? "Fair" : "Good"} (${Math.round(worstTrip * 1000)} ms, ${(worstLoss * 100).toFixed(worstLoss ? 1 : 0)}% lost), ${others().some((person) => person.via === "relay") ? "through the media server" : "direct"}`
      : "";
    panels.renderInfo();
  }

  // ─── Messages between participants ─────────────────────────────────────
  function adoptConnection(person, conn) {
    const ready = () => {
      person.conn = conn;
      send(person, hello());
      if (state.share) {
        send(person, { type: "screen-toggle", sharing: true, name: state.name });
        openShareCall(person);
      }
      panels.renderRecipients();
    };
    if (conn.open) ready(); else conn.on("open", ready);
    conn.on("data", (data) => { if (data && typeof data === "object" && people[person.id] === person) onMessage(person, data); });
    conn.on("close", () => { if (person.conn === conn) person.conn = null; });
    conn.on("error", () => {});
  }

  function send(person, message) {
    if (!person.conn || !person.conn.open) return relay.has(person.id) && relay.send([person.id], Object.assign({ from: state.name }, message));
    try { person.conn.send(Object.assign({ from: state.name }, message)); return true; } catch (_) { return false; }
  }

  /** To everyone; the media server takes one message for all it reaches. */
  function broadcast(message) {
    const relayed = [];
    Object.values(people).forEach((person) => {
      if (person.conn && person.conn.open) send(person, message);
      else if (relay.has(person.id)) relayed.push(person.id);
    });
    if (relayed.length) relay.send(relayed, Object.assign({ from: state.name }, message));
  }

  function onMessage(person, data) {
    const fromHost = person.id === state.hostPeerId;
    switch (data.type) {
      case "hello":
        person.name = plain(data.name, 60) || person.name || "Participant";
        if (data.micOn !== undefined) person.micOn = !!data.micOn;
        if (data.camOn !== undefined) person.camOn = !!data.camOn;
        person.silent = data.silent === true;
        person.handAt = Number(data.handAt) || 0;
        person.greeted = true;
        if (data.ask === true && relay.has(person.id)) relay.send([person.id], Object.assign({ from: state.name }, hello()));
        // They already know that the meeting moved to the media server.
        if (data.mode === "sfu" && state.mode !== "sfu") pollStatus();
        if (fromHost && typeof data.spotlight === "string") applySpotlight(data.spotlight);
        if (person.link === "ok") greet(person);
        panels.renderRecipients();
        break;
      case "chat": {
        if (data.targetPeerId && data.targetPeerId !== state.peerId) return;
        const text = plain(data.message, 8000).trim();
        if (!text) return;
        const name = person.name || "Participant";
        panels.add({ from: person.id, name, text, to: data.targetPeerId ? state.name : "" });
        if (panels.current !== "chat") {
          const short = text.replace(/\s+/g, " ");
          notice.show(`${name}${data.targetPeerId ? " (private)" : ""}: ${short.length > 60 ? short.slice(0, 60) + "…" : short}`, { key: "chat", seconds: 6, actions: [{ label: "Open", run: () => { restoreMeeting(); panels.open("chat"); } }] });
        }
        return;
      }
      case "mic-toggle": person.micOn = !!data.micOn; person.silent = data.silent === true; break;
      case "video-toggle": person.camOn = !!data.videoOn; break;
      case "hand": {
        const up = !!data.handUp;
        if (up && !person.handAt) notice.show(`${person.name || "Someone"} raised a hand`, { key: "hand-" + person.id });
        if (!up) notice.drop("hand-" + person.id);
        person.handAt = up ? Number(data.handAt) || Date.now() : 0;
        break;
      }
      case "reaction":
        if (REACTIONS.some(([emoji]) => emoji === data.emoji)) stage.react(data.emoji, person.name || "Someone");
        return;
      case "screen-toggle":
        if (data.sharing) break;
        person.endedShare = Number(data.order) || 0;
        if (person.share && person.share.order <= (person.endedShare || Infinity)) endRemoteShare(person);
        break;
      // They see and hear us through the media server.
      case "relay-ready": person.relayReady = true; closeDirect(person); return;
      case "relay-share": person.seesRelayShare = true; closeShareCall(person); return;
      case "bye": person.goodbye = true; forget(person); return;
      // Requests and orders count only when they come from the host.
      case "ask-mute":
        if (fromHost && media.micOn) {
          notice.show(`${person.name} asks you to mute your microphone.`, { key: "ask-mute", actions: [{ label: "Mute", run: () => { if (media.micOn) toggleMic(); } }] });
        }
        return;
      case "lower-hand": if (fromHost && state.handAt) toggleHand(); return;
      case "spotlight": if (fromHost) applySpotlight(plain(data.peerId, 64)); break;
      case "force-leave":
        if (fromHost) finish("removed");
        else pollStatus();
        return;
      case "meeting-ended":
        if (fromHost) finish("ended", person.name);
        else pollStatus();
        return;
      default: return;
    }
    render();
  }

  // ─── Roster, host role and heartbeat ───────────────────────────────────
  // People come, go and end the meeting over the links between the browsers. The server's list settles what a
  // link could not tell, so it is read often only while someone is still connecting.
  const SETTLED_STATUS_MS = 10000;
  let statusAskedAt = 0;
  function pollWhenNeeded() {
    const connecting = Object.values(people).some((person) => person.link !== "ok" && person.link !== "failed");
    if (connecting || Date.now() - statusAskedAt >= SETTLED_STATUS_MS) pollStatus();
  }

  async function pollStatus(first) {
    if (!state.inCall || state.ending) return;
    statusAskedAt = Date.now();
    const room = state.roomId;
    let data;
    try {
      data = await api(`status/${encodeURIComponent(room)}?peerId=${encodeURIComponent(state.peerId)}`);
    } catch (_) { return; }
    if (!state.inCall || state.ending || state.roomId !== room) return;
    if (data.code === "REMOVED_FROM_MEETING") { finish("removed"); return; }
    if (data.code === "MEETING_NOT_FOUND" || (data.status === "ok" && data.isOpen === false)) { finish("ended", data.endedBy); return; }
    if (data.status !== "ok") return;
    if (data.createdAt) state.createdAt = Date.parse(data.createdAt) || 0;
    if (data.roomTitle) state.title = data.roomTitle;
    if (data.hostPeerId) setHost(data.hostPeerId, !!data.isHost);
    setMode(data.mediaMode);
    const members = data.participants || await namelessRoster();
    if (!state.inCall || state.roomId !== room) return;
    if (members.some((member) => member.peerId === state.peerId)) {
      onRoster(members.map((member) => member.peerId), first === true);
      members.forEach((member) => { const person = people[member.peerId]; if (person && !person.name) person.name = plain(member.name, 60); });
    }
    render();
  }

  // A server from before the status answer listed the participants.
  async function namelessRoster() {
    const data = await api(`peers?roomId=${encodeURIComponent(state.roomId)}&peerId=${encodeURIComponent(state.peerId)}`).catch(() => ({}));
    return data.status === "ok" ? [...data.peerIds, state.peerId].map((peerId) => ({ peerId })) : [];
  }

  function setHost(hostPeerId, isHost) {
    if (hostPeerId === state.hostPeerId && isHost === state.isHost) return;
    const became = isHost && !state.isHost;
    state.hostPeerId = hostPeerId;
    state.isHost = isHost;
    if (became) notice.show("You are now the organizer of this meeting.");
    render();
  }

  // Joining again with the same peer ID keeps this participant on the roster. The server drops one it has not
  // heard from for 60 s (MEETING_STALE_PEER_SECONDS), so one lost request is harmless.
  const PRESENCE_MS = 25000;
  async function heartbeat() {
    if (!state.inCall) return;
    rememberActiveCall();
    try {
      const data = await joinRoom();
      if (state.inCall && data.status === "ok") { setHost(data.hostPeerId || state.hostPeerId, !!data.isHost); setMode(data.mediaMode); }
    } catch (_) {}
  }

  let timers = [];
  function startTimers() {
    stopTimers();
    timers = [
      setInterval(pollWhenNeeded, 4000), setInterval(heartbeat, PRESENCE_MS), setInterval(superviseLinks, 2000), setInterval(followMode, 2000), setInterval(showToRelay, 1000),
      setInterval(watchVoices, 120), setInterval(measureLinks, 3000), setInterval(showTime, 1000),
    ];
    showTime();
  }
  function stopTimers() { timers.forEach(clearInterval); timers = []; }

  function showTime() {
    const now = Date.now() + (state.clockOffset || 0);
    const from = state.createdAt && state.createdAt <= now ? state.createdAt : state.startedAt + (state.clockOffset || 0);
    const total = Math.max(0, Math.floor((now - from) / 1000));
    const two = (value) => String(value).padStart(2, "0");
    const hours = Math.floor(total / 3600);
    const text = (hours ? hours + ":" : "") + two(Math.floor((total % 3600) / 60)) + ":" + two(total % 60);
    document.querySelectorAll(".mt-time").forEach((node) => { node.textContent = text; });
  }

  // ─── Sharing ───────────────────────────────────────────────────────────
  const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  function currentShare() {
    const remote = others().filter((person) => person.share && person.share.stream).sort((a, b) => b.share.order - a.share.order)[0];
    if (remote) return { id: remote.id, name: remote.name, kind: remote.share.kind, stream: remote.share.stream, mine: false };
    if (state.share) return { id: "self", name: state.name, kind: state.share.kind, stream: state.share.stream, surface: state.share.surface, mine: true };
    return null;
  }

  async function startShare(kind, withSound = true) {
    if (!state.inCall || !canShare) return;
    if (state.share) stopShare();
    const editor = kind === "editor";
    // This tab also plays the voices of the others. They must not go back to them, so the editor is shared
    // with sound only where the browser can leave out what the page itself plays.
    const withoutOwnSound = navigator.mediaDevices.getSupportedConstraints && !!navigator.mediaDevices.getSupportedConstraints().restrictOwnAudio;
    const sound = withSound && (withoutOwnSound || !editor);
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(Object.assign({
        video: { frameRate: { ideal: 30, max: 30 }, width: { max: 2560 }, height: { max: 1440 } },
        // Shared sound is music or a film, not a voice: none of the speech filters, and both channels.
        audio: sound && { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, sampleRate: 48000 },
      }, editor ? { preferCurrentTab: true, selfBrowserSurface: "include" } : { surfaceSwitching: "include", systemAudio: "include" }));
    } catch (err) {
      if (!err || err.name === "NotAllowedError" || err.name === "AbortError") {
        // Closing the browser's picker is a choice, not a problem.
        if (err && /system/i.test(err.message || "")) notice.show("Your system blocks screen sharing for this browser. Allow it in the system settings, then try again.", { tone: "error" });
      } else notice.show(`Sharing did not start: ${err.message || "the browser refused"}.`, { tone: "error" });
      return;
    }
    if (!state.inCall) { stream.getTracks().forEach((track) => track.stop()); return; }
    const track = stream.getVideoTracks()[0];
    if ("contentHint" in track) track.contentHint = "detail";     // keep text sharp
    track.addEventListener("ended", () => { if (state.share && state.share.stream === stream) stopShare(); });
    // Later than every share seen so far, so all browsers agree which one is the newest.
    const order = Math.max(Date.now() + (state.clockOffset || 0), ...others().map((person) => (person.share ? person.share.order + 1 : 0)));
    state.share = { kind, stream, order, surface: (track.getSettings().displaySurface || ""), calls: {} };
    broadcast({ type: "screen-toggle", sharing: true, name: state.name });
    relay.share(stream, shareLabel(state.share));
    Object.values(people).forEach(openShareCall);
    panels.add({ system: true, text: "You started sharing" });
    if (editor) minimizeMeeting();
    render();
  }

  /** What the media server tells the viewers about a share: "editor|1735800000000". */
  const shareLabel = (share) => `${share.kind}|${share.order}`;

  function openShareCall(person) {
    if (!state.share || state.share.calls[person.id] || !state.peer || state.peer.destroyed) return;
    if (state.mode === "sfu" && (person.via === "relay" || person.seesRelayShare)) return;       // they get it from the media server
    const share = state.share;
    const call = state.peer.call(person.id, share.stream, { metadata: { kind: "screen", content: share.kind, order: share.order, name: state.name }, sdpTransform: sharedSoundQuality });
    if (!call) return;
    share.calls[person.id] = call;
    const drop = () => { if (share.calls[person.id] === call) { delete share.calls[person.id]; tuneSenders(); } };
    call.on("close", drop);
    call.on("error", drop);
    setTimeout(tuneSenders, 1500);
  }

  function closeShareCall(person) {
    const call = state.share && state.share.calls[person.id];
    if (!call) return;
    delete state.share.calls[person.id];
    try { call.close(); } catch (_) {}
    tuneSenders();
  }

  function stopShare() {
    const share = state.share;
    if (!share) return;
    state.share = null;
    share.stream.getTracks().forEach((track) => track.stop());
    Object.values(share.calls).forEach((call) => { try { call.close(); } catch (_) {} });
    relay.share(null);
    broadcast({ type: "screen-toggle", sharing: false, order: share.order });
    panels.add({ system: true, text: "You stopped sharing" });
    container.classList.remove("is-bar");
    if (share.kind === "editor") restoreMeeting();
    render();
  }

  function onIncomingShare(call) {
    const person = personFor(call.peer);
    const running = person.share && person.share.relay && person.share;
    if (person.share && person.share.call) { const old = person.share.call; person.share = null; try { old.close(); } catch (_) {} }
    const { content, order } = call.metadata || {};
    // The news that it stopped can be faster than the call itself.
    if (Number(order) && Number(order) <= (person.endedShare || 0)) { call.answer(); call.close(); return; }
    const share = { call, kind: content || "screen", stream: null, order: Number(order) || Date.now() };
    if (!running) person.share = share;
    call.answer(new MediaStream(), { sdpTransform: sharedSoundQuality });
    call.on("stream", (stream) => {
      if (share.stream) return;
      share.stream = stream;
      if (running) takeOver(person, running, share);
      else if (person.share === share) showShare(person);
    });
    const lost = () => {
      if (person.share !== share) return;
      const { screen } = person.relay;
      if (!screen || screen.readyState === "ended") { endRemoteShare(person); return; }
      person.share = null;      // it still arrives through the media server
      onRelayShare(person, shareLabel(share), true);
    };
    call.on("close", lost);
    call.on("error", lost);
  }

  // The same content, until now through the media server, changes the way when the direct one shows a picture.
  async function takeOver(person, running, share) {
    const connection = share.call.peerConnection;
    if (connection && !isConnected(connection)) {
      await new Promise((resolve) => connection.addEventListener("iceconnectionstatechange", () => { if (isConnected(connection)) resolve(); }));
    }
    await firstPicture(share.stream.getVideoTracks()[0]);
    if (people[person.id] !== person || (person.share && person.share !== running) || !share.call.open) return;
    person.share = share;
    render();
  }

  // Shared content from the media server: new, or what a direct call already shows.
  async function onRelayShare(person, label, again) {
    const [kind, order] = String(label || "").split("|");
    // Going back to direct links: what already came that way stays.
    const isDirect = () => state.mode !== "sfu" && person.share && person.share.call;
    if (isDirect()) return;
    const { screen } = person.relay;
    const before = person.share && person.share.stream ? person.share : null;
    if (before && before.call) await firstPicture(screen);
    if (people[person.id] !== person || person.relay.screen !== screen || isDirect()) return;
    const old = person.share;
    person.share = { relay: true, kind: kind === "editor" ? "editor" : "screen", stream: new MediaStream([screen, person.relay.sound].filter(Boolean)), order: Number(order) || Date.now() };
    if (old && old.call) {
      try { old.call.close(); } catch (_) {}
      send(person, { type: "relay-share" });
    }
    if (before || again) render(); else showShare(person);
  }

  function showShare(person) {
    // One presentation at a time, as in any meeting: the newest wins.
    const mine = state.share;
    if (mine && (person.share.order < mine.order || (person.share.order === mine.order && person.id < state.peerId))) { render(); return; }      // they stop theirs
    if (mine) {
      stopShare();
      notice.show(`${person.name || "Someone"} started sharing, so your sharing stopped.`);
    }
    panels.add({ system: true, text: `${person.name || "Someone"} started sharing` });
    render();
  }

  function endRemoteShare(person) {
    const share = person.share;
    person.share = null;
    if (share && share.call) { try { share.call.close(); } catch (_) {} }
    if (share && share.stream && state.inCall) panels.add({ system: true, text: `${person.name || "Someone"} stopped sharing` });
    render();
  }

  // ─── Pin and spotlight ─────────────────────────────────────────────────
  function togglePin(id) {
    stage.view.pinned = stage.view.pinned === id ? "" : id;
    render();
  }

  /** The host shows one person large for everyone. `peerId` is "" for nobody. */
  function applySpotlight(peerId) { stage.view.spotlight = peerId === state.peerId ? "self" : peerId; }

  function spotlight(id) {
    stage.view.spotlight = stage.view.spotlight === id ? "" : id;
    broadcast({ type: "spotlight", peerId: stage.view.spotlight === "self" ? state.peerId : stage.view.spotlight });
    render();
  }

  // ─── Hand, reactions, chat ─────────────────────────────────────────────
  function toggleHand() {
    state.handAt = state.handAt ? 0 : Date.now();
    broadcast({ type: "hand", handUp: !!state.handAt, handAt: state.handAt, name: state.name });
    announce(state.handAt ? "Hand raised" : "Hand lowered");
    render();
  }

  function sendReaction(emoji) {
    stage.react(emoji, "You");
    broadcast({ type: "reaction", emoji, name: state.name });
    recordEvent("reaction", { emoji });
  }

  function recordEvent(eventType, payload) {
    if (state.inCall) api("event", { roomId: state.roomId, peerId: state.peerId, eventType, payload }).catch(() => {});
  }

  function sendChat(text, target) {
    const message = { type: "chat", message: text };
    let failed = "";
    if (target.id) {
      const person = people[target.id];
      failed = person && send(person, Object.assign(message, { targetPeerId: target.id, targetName: target.name })) ? "" : `Not sent: ${target.name} is not connected.`;
    } else broadcast(message);
    panels.add({ from: "self", mine: true, name: state.name, text, to: target.id ? target.name : "", failed });
    if (!failed) recordEvent("chat", { message: text, targetPeerId: target.id || null });
  }

  // ─── Host actions ──────────────────────────────────────────────────────
  async function removePerson(person) {
    const sure = await dialog({ title: `Remove ${person.name}?`, body: "They leave the meeting now. They can come back with the room ID.", action: "Remove", danger: true });
    if (!sure || !state.isHost || !people[person.id]) return;
    let result;
    try { result = await api("remove", { roomId: state.roomId, peerId: state.peerId, targetPeerId: person.id }); } catch (_) { result = {}; }
    if (result.status !== "ok" && result.code !== "PARTICIPANT_NOT_FOUND") {
      notice.show(result.error || `${person.name} could not be removed. Try again.`, { tone: "error" });
      return;
    }
    // The server knows first; then that browser is told to leave.
    send(people[person.id], { type: "force-leave" });
    givenUp[person.id] = Date.now() + 15000;
    setTimeout(() => { if (people[person.id]) forget(people[person.id], 15000); }, 600);
  }

  function askToMute(id) {
    const asked = others().filter((person) => person.micOn && (!id || person.id === id)).filter((person) => send(person, { type: "ask-mute" }));
    if (asked.length) notice.show(id ? `${asked[0].name} was asked to mute.` : `Asked ${asked.length === 1 ? asked[0].name : asked.length + " people"} to mute.`);
  }

  function openPersonMenu(anchor, id) {
    const person = roster().find((item) => item.id === id);
    if (!person) return;
    const pinned = stage.view.pinned === id;
    const lit = stage.view.spotlight === id;
    openMenu(anchor, `Options for ${person.name}`, [
      { label: pinned ? "Unpin" : "Pin for me", icon: "pin", run: () => togglePin(id) },
      state.isHost && { label: lit ? "Stop spotlight" : "Spotlight for everyone", icon: "spotlight", run: () => spotlight(id) },
      person.isSelf && others().length && { label: "Hide my video from my view", icon: "eye-off", run: () => { stage.view.hideSelf = true; render(); } },
      !person.isSelf && { label: "Send private message", icon: "chat", run: () => { panels.setTarget(id, person.name); panels.open("chat"); } },
      state.isHost && !person.isSelf && "-",
      state.isHost && !person.isSelf && person.micOn && { label: "Ask to mute", icon: "mic-off", run: () => askToMute(id) },
      state.isHost && !person.isSelf && person.hand && { label: "Lower hand", icon: "hand", run: () => send(people[id], { type: "lower-hand" }) },
      state.isHost && !person.isSelf && { label: "Remove from meeting", icon: "remove", danger: true, run: () => removePerson(person) },
    ]);
  }

  // ─── Command bar ───────────────────────────────────────────────────────
  function renderControls() {
    if (!state.inCall) return;
    document.querySelectorAll(".mt-title").forEach((node) => { node.textContent = state.title; });
    const lost = $("meeting-signal");
    lost.hidden = !state.signalLost;
    [["mic", media.micOn, "microphone", "Ctrl+Shift+M"], ["cam", media.camOn, "camera", "Ctrl+Shift+O"]].forEach(([kind, on, noun, keys]) => {
      const label = `Turn ${noun} ${on ? "off" : "on"}`;
      document.querySelectorAll(`[data-mt="${kind}"]`).forEach((button) => {
        setIcon(button, on ? kind : kind + "-off");
        button.classList.toggle("is-off", !on);
        button.classList.toggle("has-problem", !!media.problems[kind]);
        button.disabled = media.isBusy(kind);
        button.setAttribute("aria-label", label);
        button.title = `${label} (${keys})`;
      });
    });
    ["chat", "people", "info"].forEach((name) => {
      const open = panels.current === name;
      const button = $("meeting-open-" + name);
      button.classList.toggle("is-active", open);
      button.setAttribute("aria-expanded", String(open));
    });
    const count = others().length + 1;
    $("meeting-people-count").textContent = count;
    $("meeting-open-people").setAttribute("aria-label", `People, ${count} in the meeting`);
    document.querySelectorAll(".mt-unread").forEach((badge) => {
      badge.hidden = !panels.unread;
      badge.textContent = panels.unread > 99 ? "99+" : panels.unread;
    });
    $("meeting-open-chat").setAttribute("aria-label", panels.unread ? `Chat, ${panels.unread} unread` : "Chat");
    const hand = $("meeting-hand");
    hand.classList.toggle("is-active", !!state.handAt);
    hand.setAttribute("aria-pressed", String(!!state.handAt));
    hand.lastElementChild.textContent = state.handAt ? "Lower" : "Raise";
    const share = $("meeting-share");
    share.hidden = !canShare;
    share.classList.toggle("is-stop", !!state.share);
    setIcon(share, state.share ? "share-stop" : "share");
    share.lastElementChild.textContent = state.share ? "Stop" : "Share";
    share.title = state.share ? "Stop sharing" : "Share your screen, a window, a tab or the CodeLeaf editor (S)";
    share.setAttribute("aria-label", state.share ? "Stop sharing" : "Share");
    $("meeting-leave-more").hidden = !state.isHost;
    const sharingEditor = !!(state.share && state.share.kind === "editor");
    container.classList.toggle("is-bar", stage.view.mini && sharingEditor);
    container.classList.toggle("is-sharing-editor", sharingEditor);
    container.classList.toggle("is-sharing", !!state.share);
    keepInWindow();
    $("meeting-mini-stop").hidden = !state.share;
    $("meeting-mini-text").textContent = sharingEditor ? "Sharing your editor" : state.title;
    const joinButton = $("btn-join-meeting");
    if (joinButton) { joinButton.classList.add("active"); joinButton.dataset.tip = "Back to the meeting"; }
  }

  function openViewMenu(anchor) {
    const alone = !others().length;
    const speaker = stage.view.mode === "speaker";
    const setMode = (mode) => { stage.view.mode = mode; stage.view.pinned = ""; render(); };
    openMenu(anchor, "View", [
      { label: "Gallery", checked: !speaker, run: () => setMode("gallery") },
      { label: "Speaker", detail: "The person talking is shown large", checked: speaker, run: () => setMode("speaker") },
      "-",
      currentShare() && { label: "Only shared content", toggle: true, checked: stage.view.contentOnly, run: () => { stage.view.contentOnly = !stage.view.contentOnly; render(); } },
      !alone && { label: "Hide my video from my view", toggle: true, checked: stage.view.hideSelf, run: () => { stage.view.hideSelf = !stage.view.hideSelf; render(); } },
      document.documentElement.requestFullscreen && { label: "Full screen", keys: "F", toggle: true, checked: !!document.fullscreenElement, run: toggleFullscreen },
    ]);
  }

  function reactionRow() {
    return el("div.mt-reaction-row", null, ...REACTIONS.map(([emoji, name]) =>
      el("button", { type: "button", role: "menuitem", tabindex: "-1", "aria-label": name, title: name, onclick: () => { closeMenu(true); sendReaction(emoji); } }, emoji)));
  }

  function openShareMenu(anchor) {
    if (state.share) { stopShare(); return; }
    let sound = true;
    openMenu(anchor, "Share", [
      { label: "Screen, window or tab", keys: "S", icon: "screen", run: () => startShare("screen", sound) },
      { label: "CodeLeaf editor", detail: "Others see this tab. The meeting moves to a small bar.", keys: "E", icon: "code", run: () => startShare("editor", sound) },
      "-",
      { node: el("label.mt-menu-switch", null, el("input", { type: "checkbox", checked: true, onchange: (event) => { sound = event.target.checked; } }), "Include sound") },
    ]);
  }

  function openDeviceMenu(anchor, kinds) {
    const heading = { cam: "Camera", mic: "Microphone", speaker: "Speaker" };
    const items = kinds.filter((kind) => kind !== "speaker" || media.canChooseSpeaker).flatMap((kind) => [
      { heading: heading[kind] },
      ...(media.devices[kind].length
        ? media.devices[kind].map((device, index) => ({
          label: device.label, checked: media.chosen(kind) ? device.id === media.chosen(kind) : index === 0,
          run: () => media.choose(kind, device.id).then(() => { if (kind === "speaker") routeEveryone(); }),
        }))
        : [{ node: el("p.mt-menu-note", null, "None found") }]),
    ]);
    openMenu(anchor, kinds.map((kind) => heading[kind]).join(" and "), items);
  }

  function routeEveryone() {
    document.querySelectorAll("audio[data-meeting-audio], .mt-content video").forEach((element) => { if (!element.muted) media.routeToSpeaker(element); });
  }

  // On a narrow window the bar holds only the main controls; the rest is here.
  function openMoreMenu(anchor) {
    const narrow = matchMedia("(max-width: 720px)").matches;
    const compact = matchMedia("(max-width: 900px)").matches;
    const later = (run) => () => setTimeout(run);       // a menu that opens another menu
    openMenu(anchor, "More", [
      narrow && { node: reactionRow() },
      narrow && { label: `People (${others().length + 1})`, icon: "people", run: () => panels.open("people") },
      narrow && { label: state.handAt ? "Lower hand" : "Raise hand", icon: "hand", run: toggleHand },
      narrow && canShare && { label: state.share ? "Stop sharing" : "Share", icon: "share", run: later(() => openShareMenu(anchor)) },
      narrow && { label: "View", icon: "view", run: later(() => openViewMenu(anchor)) },
      narrow && { label: "Camera, microphone and speaker", icon: "settings", run: later(() => openDeviceMenu(anchor, ["cam", "mic", "speaker"])) },
      compact && { label: "Meeting info", icon: "info", run: () => panels.open("info") },
      compact && "-",
      { label: "Copy invite link", icon: "link", run: copyInvite },
      { label: "Copy room ID", icon: "copy", run: () => copyWithNotice(formatRoom(state.roomId), "Room ID copied.") },
      { label: "Back to editor", detail: "The meeting stays in a small window", icon: "mini", run: minimizeMeeting },
      !narrow && { label: "Keyboard shortcuts", keys: "?", icon: "keyboard", run: showShortcuts },
    ]);
  }

  function openLeaveMenu(anchor) {
    openMenu(anchor, "Leave", [
      { label: "Leave", detail: others().length ? "The next person becomes the organizer" : "", icon: "leave", run: () => endMeeting(false) },
      { label: "End for everyone", icon: "remove", danger: true, run: () => endMeeting(true) },
    ]);
  }

  async function copyWithNotice(text, done) {
    const copied = await copyText(text);
    notice.show(copied ? done : `Copy it yourself: ${text}`, { key: "copy", seconds: copied ? 3 : 15 });
  }
  const copyInvite = () => copyWithNotice(inviteLink(), "Invite link copied.");

  // Alone in the room: the next step is to invite somebody.
  let inviteOffered = false;
  function offerInvite() {
    if (others().length) { inviteOffered = true; notice.drop("alone"); }
    if (inviteOffered) return;
    inviteOffered = true;
    notice.show("No one else is here yet.", { key: "alone", seconds: Infinity, actions: [{ label: "Copy invite link", run: copyInvite }] });
  }

  function meetingInfo() {
    const host = state.isHost ? `${state.name} (you)` : (people[state.hostPeerId] || {}).name || "Not in the meeting";
    return { title: state.title, room: formatRoom(state.roomId), link: inviteLink(), host, network: state.signalLost ? "Reconnecting to the call service…" : state.network || "No one else is connected yet" };
  }

  // ─── Small window and full screen ──────────────────────────────────────
  // The page address follows what is on the screen, so a reload comes back to the same place.
  const callAddress = () => `/meeting/${encodeURIComponent(state.roomId)}/${encodeURIComponent(state.peerId)}`;
  const isMeetingAddress = () => /^\/(meeting|createMeet|joinmeet|j)(\/|$)/.test(location.pathname);
  function setAddress(address, replace) { if (window.CodeLeafRouter) CodeLeafRouter.navigate(address, replace); }

  // Behind the meeting may be the start page or a guide; coding needs the editor.
  function showEditor() {
    if (document.body.classList.contains("workspace-content-active") && typeof window.closeWorkspaceContent === "function") window.closeWorkspaceContent({ restore: false });
    if (typeof window.showView === "function") window.showView("ide");
    if (isMeetingAddress()) setAddress("workspace", true);
  }

  /** Back and Forward during a call go between it and the editor. False when there is no call, "behind" when
      only the page behind the small window has to follow. */
  function followAddress() {
    if (!state.inCall) return false;
    if (isMeetingAddress()) restoreMeeting();
    else if (stage.view.mini) return "behind";
    else minimizeMeeting();
    return true;
  }

  function minimizeMeeting() {
    if (!state.inCall || stage.view.mini) return;
    showEditor();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    closeMenu();
    panels.close();
    stage.view.mini = true;
    container.classList.add("is-mini");
    renderControls();
    keepInWindow();
    render();
  }

  function restoreMeeting() {
    if (!stage.view.mini) return;
    stage.view.mini = false;
    container.classList.remove("is-mini", "is-bar");
    container.style.left = container.style.top = "";
    if (state.inCall) setAddress(callAddress(), true);
    render();
    if (state.inCall) $("meeting-mic").focus({ preventScroll: true });
  }

  // The small window is dragged by its title row and stays inside the page.
  const miniBar = $("meeting-mini-bar");
  let place = null;
  function keepInWindow() {
    if (!stage.view.mini || !place) return;
    container.style.left = Math.max(4, Math.min(place.x, innerWidth - container.offsetWidth - 4)) + "px";
    container.style.top = Math.max(4, Math.min(place.y, innerHeight - container.offsetHeight - 4)) + "px";
  }
  miniBar.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    const box = container.getBoundingClientRect();
    const grip = { x: event.clientX - box.left, y: event.clientY - box.top };
    miniBar.setPointerCapture(event.pointerId);
    const move = (next) => { place = { x: next.clientX - grip.x, y: next.clientY - grip.y }; keepInWindow(); };
    const stop = () => { miniBar.removeEventListener("pointermove", move); miniBar.removeEventListener("lostpointercapture", stop); };
    miniBar.addEventListener("pointermove", move);
    miniBar.addEventListener("lostpointercapture", stop);
  });
  miniBar.addEventListener("dblclick", (event) => { if (!event.target.closest("button")) restoreMeeting(); });
  addEventListener("resize", keepInWindow);
  $("meeting-stage").addEventListener("click", (event) => { if (stage.view.mini && !event.target.closest("button")) restoreMeeting(); });

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => notice.show("The browser did not allow full screen.", { tone: "error" }));
  }

  // ─── Leaving ───────────────────────────────────────────────────────────
  // Sent as a beacon because it must also get through while the tab closes.
  function notifyLeave() {
    if (state.left || !state.roomId) return;
    state.left = true;
    const body = JSON.stringify({ roomId: state.roomId, peerId: state.peerId });
    if (navigator.sendBeacon && navigator.sendBeacon("/api/meeting/leave", new Blob([body], { type: "application/json" }))) return;
    fetch("/api/meeting/leave", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  }
  addEventListener("pagehide", () => {
    if (!state.inCall) return;
    broadcast({ type: "bye" });
    notifyLeave();
    relay.leave();
  });

  async function endMeeting(forEveryone) {
    if (!state.inCall) return;
    if (!forEveryone) { finish("left"); return; }
    if (!state.isHost) return;
    const count = others().length;
    if (count && !await dialog({ title: "End the meeting for everyone?", body: `${count === 1 ? "The other person leaves" : `All ${count} other people leave`} and the room ID stops working.`, action: "End meeting", danger: true })) return;
    let result;
    state.ending = true;       // the media server may say so before the answer is here
    try { result = await api("end", { roomId: state.roomId, peerId: state.peerId }); } catch (_) { result = {}; }
    if (result.status !== "ok") { state.ending = false; notice.show(result.error || "The meeting could not be ended. Try again.", { tone: "error" }); return; }
    broadcast({ type: "meeting-ended", endedBy: state.name });
    state.left = true;
    // Give the last message a moment to leave before the connections close.
    setTimeout(() => finish("ended-by-me"), 150);
  }

  /** Close the call and say why. */
  function finish(reason, by) {
    if (!state.inCall) return;
    if (reason === "left") broadcast({ type: "bye" });
    if (reason !== "left") state.left = true;
    notifyLeave();
    forgetActiveCall();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const { roomId, title } = state;
    leftWhileCoding = stage.view.mini;
    endConnections(true);
    const texts = {
      left: ["You left the meeting", ""],
      ended: ["The meeting has ended", by && by !== "the host" ? `${by} ended it for everyone.` : "It was ended for everyone."],
      "ended-by-me": ["You ended the meeting", "The room ID no longer works."],
      removed: ["You were removed from the meeting", "Ask the organizer if this was a mistake."],
    }[reason];
    $("meeting-exit-title").textContent = texts[0];
    $("meeting-exit-message").textContent = [title, texts[1]].filter(Boolean).join(". ");
    const rejoin = $("meeting-exit-rejoin");
    rejoin.hidden = reason !== "left";
    rejoin.onclick = () => { closeExit(); publicApi.showJoinScreen(roomId); };
    $("meeting-exit-screen").hidden = false;
    (rejoin.hidden ? $("meeting-exit-return") : rejoin).focus();
  }

  let leftWhileCoding = false;
  function closeExit() { $("meeting-exit-screen").hidden = true; }
  $("meeting-exit-return").addEventListener("click", () => {
    closeExit();
    if (typeof window.showView === "function") window.showView(leftWhileCoding ? "ide" : "intro");
  });

  /** Everything that belongs to a call goes; used before a new one as well. */
  function endConnections(gracefully) {
    stopTimers();
    clearTimeout(state.signalTimer);
    closeMenu();
    const wasInCall = state.inCall;
    state.inCall = false;
    if (state.share) { state.share.stream.getTracks().forEach((track) => track.stop()); state.share = null; }
    const peer = state.peer;
    state.peer = null;
    if (gracefully) setTimeout(() => { if (!state.inCall && !state.joining) relay.leave(); }, 250); else relay.leave();
    Object.values(people).forEach((person) => {
      if (person.meter) person.meter.stop();
      if (person.audio) { person.audio.srcObject = null; person.audio.remove(); }
    });
    people = {};
    [seen, givenUp].forEach((map) => Object.keys(map).forEach((id) => delete map[id]));
    // A last message ("bye") needs a moment before its channel closes.
    if (peer) setTimeout(() => { try { peer.destroy(); } catch (_) {} }, gracefully ? 250 : 0);
    Object.assign(state, { isHost: false, hostPeerId: "", handAt: 0, signalLost: false, createdAt: 0, network: "", mode: "mesh", ending: false });
    lastSpoke = {};
    candidate = { id: "", since: 0 };
    if (!wasInCall) return;
    media.stop();
    stage.reset();
    panels.reset();
    notice.clear();
    container.classList.remove("is-mini", "is-bar");
    container.style.left = container.style.top = "";
    container.hidden = true;
    document.body.classList.remove("meeting-active");
    const joinButton = $("btn-join-meeting");
    if (joinButton) { joinButton.classList.remove("active"); joinButton.dataset.tip = "Join Video Call"; }
  }

  // ─── Coming back after a reload ────────────────────────────────────────
  // The call is remembered per browser tab, so a reload rejoins the same
  // meeting while other tabs are unaffected. Leaving forgets it.
  const ACTIVE_CALL_KEY = "codeleaf.meeting.activeCall";
  function rememberActiveCall() {
    try { sessionStorage.setItem(ACTIVE_CALL_KEY, JSON.stringify({ roomId: state.roomId, name: state.name, roomTitle: state.title, savedAt: Date.now() })); } catch (_) {}
  }
  function forgetActiveCall() { try { sessionStorage.removeItem(ACTIVE_CALL_KEY); } catch (_) {} }
  function savedCall() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(ACTIVE_CALL_KEY) || "null");
      return saved && saved.roomId && Date.now() - Number(saved.savedAt || 0) < 12 * 60 * 60 * 1000 ? saved : null;
    } catch (_) { return null; }
  }

  async function tryResume() {
    const saved = savedCall();
    if (!saved) return false;
    if (window.Auth && !Auth.user) { Auth.require(() => { tryResume(); }); return false; }
    const same = (id) => CodeLeafRoomIds.normalize(id) === CodeLeafRoomIds.normalize(saved.roomId);
    const invite = window.__CODELEAF_INVITE;
    const asked = (window.__CODELEAF_MEETING_ROOM && window.__CODELEAF_MEETING_ROOM.meetingId) || (invite && invite.kind === "meeting" && invite.roomId);
    if (asked && !same(asked)) return false;
    if (state.inCall || state.joining) return true;
    state.title = saved.roomTitle || DEFAULT_TITLE;
    lobby.showJoin(saved.roomId);
    lobby.setName(saved.name || "");
    lobby.setBusy("Rejoining…");
    await startCall(saved.roomId, saved.name || "Participant");
    lobby.setBusy("");
    return true;
  }

  // Reloading another page while in a meeting: offer the way back.
  function offerReturn() {
    const saved = savedCall();
    const route = (window.__CODELEAF_ROUTE && window.__CODELEAF_ROUTE.initial) || "home";
    if (!saved || window.__CODELEAF_INVITE || /meeting/.test(route) || Date.now() - saved.savedAt > 10 * 60 * 1000) return;
    const bar = el("div.mt-return", { role: "status" }, el("span", null, `You were in ${saved.roomTitle || "a meeting"}.`),
      el("button.ide-btn.ide-btn-primary", { type: "button", onclick: () => { bar.remove(); tryResume(); } }, "Rejoin"),
      el("button.ide-btn.ide-btn-quiet", { type: "button", onclick: () => { bar.remove(); forgetActiveCall(); } }, "Dismiss"));
    document.body.append(bar);
  }

  // ─── Ways in ───────────────────────────────────────────────────────────
  // The activity bar button: opens the start screen, or the running meeting.
  function toggleMeeting() {
    if (state.inCall) { restoreMeeting(); return; }
    if (lobby.screen) closeMeeting(); else lobby.showChoice();
  }

  function closeMeeting() {
    if (state.joining) return;
    lobby.close();
    created = null;
    if (isMeetingAddress() && window.CodeLeafRouter) CodeLeafRouter.navigate("home", true);
  }

  function goBack() { if (lobby.screen === "choice") closeMeeting(); else showChoiceScreen(); }
  $("meeting-lobby-back").addEventListener("click", goBack);

  function showCreateScreen() { if (!state.inCall && !state.joining) { created = null; lobby.showCreate(); } }
  function showJoinScreen(roomId) { if (!state.inCall && !state.joining) lobby.showJoin(typeof roomId === "string" ? roomId : queryRoom()); }
  function showChoiceScreen() { if (!state.inCall && !state.joining) lobby.showChoice(); }

  // Older invite links: ?room=<id> on any page.
  const queryRoom = () => CodeLeafRoomIds.normalize(new URLSearchParams(location.search).get("room") || new URLSearchParams(location.hash.slice(1)).get("room") || "");

  // An invite link (/j/<id>): rejoin when this tab was already in the call,
  // otherwise the join screen with the room filled in.
  async function openInvite(roomId) {
    if (window.Auth && !Auth.user) { Auth.require(() => { openInvite(roomId); }); return true; }
    if (await tryResume()) return true;
    showJoinScreen(CodeLeafRoomIds.normalize(roomId));
    return true;
  }

  // ─── Shortcuts ─────────────────────────────────────────────────────────
  const SHORTCUTS = [
    ["M or Ctrl+Shift+M", "Microphone on or off"], ["V or Ctrl+Shift+O", "Camera on or off"],
    ["S or Ctrl+Shift+E", "Share a screen, window or tab"], ["E", "Share the CodeLeaf editor"],
    ["H or Ctrl+Shift+K", "Raise or lower your hand"], ["C", "Chat"], ["P", "People"],
    ["G", "Gallery or speaker view"], ["F", "Full screen"], ["Ctrl+Shift+H", "Leave"], ["Esc", "Close the panel"], ["?", "This list"],
  ];
  function showShortcuts() {
    dialog({ title: "Keyboard shortcuts", body: el("dl.mt-keys", null, ...SHORTCUTS.map(([keys, text]) => el("div", null, el("dt", null, text),
      el("dd", null, ...keys.split(" or ").flatMap((key, index) => [index ? " or " : "", el("kbd.ide-kbd", null, key)]))))) });
  }

  const toggleShareNow = (kind) => (state.share ? stopShare() : startShare(kind));
  const CALL_KEYS = {
    m: toggleMic, v: toggleCamera, s: () => toggleShareNow("screen"), e: () => toggleShareNow("editor"),
    c: () => panels.toggle("chat"), p: () => panels.toggle("people"), h: toggleHand, f: toggleFullscreen, "?": showShortcuts,
    g: () => { stage.view.mode = stage.view.mode === "gallery" ? "speaker" : "gallery"; stage.view.pinned = ""; render(); },
  };
  const CONTROL_KEYS = { KeyM: toggleMic, KeyO: toggleCamera, KeyE: () => toggleShareNow("screen"), KeyK: toggleHand, KeyH: () => endMeeting(false) };

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || document.querySelector("dialog[open]")) return;
    const typing = event.target.closest && event.target.closest("input, textarea, select, [contenteditable]");
    if (!state.inCall) {
      if (lobby.screen && event.key === "Escape" && !document.querySelector("#auth-overlay:not([hidden])")) {
        event.preventDefault();
        goBack();
      } else if (event.key.toLowerCase() === "m" && !typing && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat && !document.querySelector(".exam-overlay.active")) {
        event.preventDefault();
        toggleMeeting();
      }
      return;
    }
    const mini = stage.view.mini;
    if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
      // While coding with the meeting in its small window only the microphone and camera keys are taken.
      const run = (!mini || event.code === "KeyM" || event.code === "KeyO") && CONTROL_KEYS[event.code];
      if (run && !event.repeat) { event.preventDefault(); run(); }
      return;
    }
    if (mini || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && panels.current) { event.preventDefault(); panels.close(); return; }
    if (typing || event.repeat) return;
    const run = CALL_KEYS[event.key.toLowerCase()];
    if (run) { event.preventDefault(); run(); }
  });

  // The meeting screens cover the page, so Tab goes round inside them. The
  // small window leaves the page usable and does not hold the focus.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    const exit = $("meeting-exit-screen");
    const layer = !exit.hidden ? exit : state.inCall ? (stage.view.mini ? null : container) : lobby.screen ? $("meeting-modal") : null;
    const at = document.activeElement;
    if (!layer || (at && at !== document.body && !layer.contains(at))) return;
    const stops = [...layer.querySelectorAll("button, input, select, textarea, a[href], [tabindex='0']")]
      .filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (event.shiftKey ? at === first || at === document.body : at === last || at === document.body) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  // ─── Wiring ────────────────────────────────────────────────────────────
  const COMMANDS = {
    mic: toggleMic, cam: toggleCamera, hand: toggleHand, mini: minimizeMeeting, restore: restoreMeeting,
    chat: () => panels.toggle("chat"), people: () => panels.toggle("people"), info: () => panels.toggle("info"),
    react: (button) => openMenu(button, "Reactions", [{ node: reactionRow() }]),
    view: openViewMenu, more: openMoreMenu, share: openShareMenu, "stop-share": stopShare,
    "cam-menu": (button) => openDeviceMenu(button, ["cam"]), "mic-menu": (button) => openDeviceMenu(button, ["mic", "speaker"]),
    leave: () => endMeeting(false), "leave-menu": openLeaveMenu, "close-panel": () => panels.close(),
    "copy-link": copyInvite, "copy-room": () => copyWithNotice(formatRoom(state.roomId), "Room ID copied."),
    "ask-mute-all": () => askToMute(),
  };
  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-mt]");
    if (button) COMMANDS[button.dataset.mt](button);
  });

  const invited = queryRoom();
  if (invited) setTimeout(() => showJoinScreen(invited));
  setTimeout(offerReturn, 600);

  // Also used by routes.js (window.MeetingRoom), which adds the page address
  // to the ways in; the buttons in the shell use this object without it.
  const publicApi = {
    toggleMeeting, closeMeeting, showChoiceScreen, showCreateScreen, showJoinScreen, openInvite, tryResume,
    generateRoomId: lobby.generateRoomId, minimizeMeeting, restoreMeeting, followAddress,
  };
  window.MeetingRoom = Object.assign({}, publicApi);
  return publicApi;
})();

;
/* js/core/routes.js */
/* Page-wise URLs for the existing feature-complete CodeLeaf shell. */
(function () {
  const PATHS = {
    home: '/', workspace: '/workspaceide', resources: '/workspaceide', db: '/dbexplorer', history: '/history',
    guide: '/guide', search: '/search', examportal: '/examportal',
    'create-room': '/createRoom', 'create-exam': '/createExam', leaderboard: '/liveLeaderBoard',
    'join-exam': '/joinexam', 'exam-paper': '/exampaper', 'offline-viewer': '/offlineViewer',
    meeting: '/meeting', 'create-meeting': '/createMeet', 'join-meeting': '/joinmeet'
  };

  let showing = false;      // a page is shown because of the address, so the address stays
  function navigate(name, replace) {
    if (showing) return;
    const path = PATHS[name] || name || '/';
    if (window.location.pathname !== path) {
      window.history[replace ? 'replaceState' : 'pushState']({ codeleafRoute: path }, '', path);
    }
  }

  function setPanel(name) {
    if (typeof showView === 'function') showView(name === 'home' ? 'intro' : 'ide');
    if (name !== 'home' && typeof setSidePanel === 'function') setSidePanel(name === 'workspace' ? 'files' : name);
  }

  // Back and Forward between the editor's pages while a call runs in its small window.
  function showInPlace(path) {
    const name = ['home', 'workspace', 'db', 'history', 'guide', 'search'].find((key) => PATHS[key] === path);
    showing = true;
    try {
      if (path.startsWith('/workspaceide/') && typeof openWorkspaceContent === 'function') { openWorkspaceContent(path, { history: false }); return; }
      if (!name) return;
      if (document.body.classList.contains('workspace-content-active') && typeof closeWorkspaceContent === 'function') closeWorkspaceContent({ history: false });
      setPanel(name === 'guide' ? 'snippets' : name);
    } finally { showing = false; }
  }

  // Exam and meeting pages first try to resume the user's room (reload or
  // accidental tab close); otherwise they open their normal start screen.
  async function resumeOr(resume, fallback) {
    try {
      if (resume && await resume()) return;
    } catch (err) {
      console.warn('[CodeLeaf] Resume failed:', err);
    }
    fallback();
  }

  // Zoom-style invite links (/j/<id>). The server tells us whether the ID
  // is an exam or a meeting; sign-in (if needed) happens on the way in.
  function bootInvite(invite) {
    if (invite.kind === 'exam' && window.ExamPortal?.openInvite) return window.ExamPortal.openInvite(invite.roomId);
    if (invite.kind === 'meeting' && window.MeetingRoom?.openInvite) return window.MeetingRoom.openInvite(invite.roomId);
    setPanel('home');
    const note = document.createElement('div');
    note.className = 'exam-resume-toast is-visible';
    note.setAttribute('role', 'status');
    note.textContent = invite.roomId
      ? `Room ${invite.display || invite.roomId} was not found. It may have ended or expired.`
      : 'This invite link is not valid.';
    document.body.appendChild(note);
    setTimeout(() => note.remove(), 6000);
  }

  function bootRoute() {
    if (window.__CODELEAF_INVITE) return bootInvite(window.__CODELEAF_INVITE);
    const route = window.__CODELEAF_ROUTE || { initial: 'home' };
    const examResume = () => window.ExamPortal?.tryResume?.(route.initial);
    const meetingResume = () => window.MeetingRoom?.tryResume?.();
    switch (route.initial) {
      case 'home': return setPanel('home');
      case 'workspace':
        setPanel('workspace');
        if (route.content && typeof openWorkspaceContent === 'function') {
          return openWorkspaceContent(route.content, { history: false });
        }
        return;
      case 'db': return setPanel('db');
      case 'history': return setPanel('history');
      case 'guide': return setPanel('snippets');
      case 'search': return setPanel('search');
      case 'examportal': return resumeOr(examResume, () => window.ExamPortal?.showRoleSelection?.());
      case 'create-room': return resumeOr(examResume, () => window.ExamPortal?.selectRole?.('mentor'));
      case 'create-exam': return resumeOr(examResume, () => { window.ExamPortal?.selectRole?.('mentor'); navigate('create-exam', true); });
      case 'join-exam': return resumeOr(examResume, () => window.ExamPortal?.selectRole?.('student'));
      case 'exam-paper': return resumeOr(examResume, () => { window.ExamPortal?.selectRole?.('student'); navigate('exam-paper', true); });
      case 'offline-viewer':
        window.ExamPortal?.showRoleSelection?.();
        return document.getElementById('file-import-session')?.click();
      case 'leaderboard': return resumeOr(examResume, () => { window.ExamPortal?.showRoleSelection?.(); navigate('leaderboard', true); });
      case 'meeting': return resumeOr(meetingResume, () => window.MeetingRoom?.toggleMeeting?.());
      case 'create-meeting': return resumeOr(meetingResume, () => { window.MeetingRoom?.toggleMeeting?.(); window.MeetingRoom?.showCreateScreen?.(); });
      case 'join-meeting':
        return resumeOr(meetingResume, () => {
          window.MeetingRoom?.toggleMeeting?.();
          window.MeetingRoom?.showJoinScreen?.();
          if (window.__CODELEAF_MEETING_ROOM?.meetingId) {
            const input = document.getElementById('meeting-room-id');
            if (input) input.value = window.CodeLeafRoomIds ? CodeLeafRoomIds.format(window.__CODELEAF_MEETING_ROOM.meetingId) : window.__CODELEAF_MEETING_ROOM.meetingId.toUpperCase();
          }
        });
      default: return setPanel('home');
    }
  }

  function installNavigationHooks() {
    const originalShowView = window.showView;
    if (originalShowView && !originalShowView.__codeleafRouted) {
      const wrapped = function (name) {
        const result = originalShowView.apply(this, arguments);
        if (name === 'intro') navigate('home');
        else if (name === 'ide' && !['db', 'history', 'snippets', 'search'].includes(typeof S !== 'undefined' ? S.sidePanel : '')) navigate('workspace');
        return result;
      };
      wrapped.__codeleafRouted = true;
      window.showView = wrapped;
    }
    const originalPanel = window.setSidePanel;
    if (originalPanel && !originalPanel.__codeleafRouted) {
      const wrapped = function (name) {
        const result = originalPanel.apply(this, arguments);
        const route = name === 'files' ? 'workspace' : name === 'snippets' ? 'guide' : name;
        if (PATHS[route]) navigate(route);
        return result;
      };
      wrapped.__codeleafRouted = true;
      window.setSidePanel = wrapped;
    }
    if (window.ExamPortal && !window.ExamPortal.__codeleafRouted) {
      const originalRole = window.ExamPortal.showRoleSelection;
      const originalSelect = window.ExamPortal.selectRole;
      window.ExamPortal.showRoleSelection = function () { navigate('examportal'); return originalRole.apply(this, arguments); };
      window.ExamPortal.selectRole = function (role) { navigate(role === 'mentor' ? 'create-room' : 'join-exam'); return originalSelect.apply(this, arguments); };
      window.ExamPortal.__codeleafRouted = true;
    }
    if (window.MeetingRoom && !window.MeetingRoom.__codeleafRouted) {
      const originalToggle = window.MeetingRoom.toggleMeeting;
      const originalCreate = window.MeetingRoom.showCreateScreen;
      const originalJoin = window.MeetingRoom.showJoinScreen;
      window.MeetingRoom.toggleMeeting = function () { navigate('meeting'); return originalToggle.apply(this, arguments); };
      window.MeetingRoom.showCreateScreen = function () { navigate('create-meeting'); return originalCreate.apply(this, arguments); };
      window.MeetingRoom.showJoinScreen = function () { navigate('join-meeting'); return originalJoin.apply(this, arguments); };
      window.MeetingRoom.__codeleafRouted = true;
    }
  }

  window.CodeLeafRouter = { navigate, bootRoute };
  window.addEventListener('DOMContentLoaded', () => setTimeout(() => { installNavigationHooks(); bootRoute(); }, 0), { once: true });
  window.addEventListener('popstate', () => {
    // Loading the page again would end a running call and what it shares.
    const followed = window.MeetingRoom?.followAddress?.();
    if (followed === 'behind') showInPlace(window.location.pathname);
    if (followed) return;
    window.location.reload();
  });
})();

;
