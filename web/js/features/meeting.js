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
