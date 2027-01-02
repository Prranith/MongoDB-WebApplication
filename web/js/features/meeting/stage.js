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
