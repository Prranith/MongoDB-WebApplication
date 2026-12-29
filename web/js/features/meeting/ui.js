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
