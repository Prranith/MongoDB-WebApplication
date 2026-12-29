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
