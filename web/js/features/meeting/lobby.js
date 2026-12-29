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
