/* CodeLeaf AI: conversations kept in this browser, per account.

   A turn: { text, sent, mode, file, lines, steps: [{ label, detail }], reply, truncated, rejected, change, error,
   status: working | done | stopped | failed }. `change` is a review change set (see review.js).

   The browser's storage also holds the user's own files, so chats use a fixed, small part of it: when that is
   full, the two versions of a file behind the oldest changes go first, then the oldest chats. */
const AssistantChats = (() => {
  const KEY = 'codeleaf_assistant_chats';
  const MAX_CHATS = 20;
  const MAX_TURNS = 40;
  const MAX_CHANGE = 80000;            // characters of before + after worth keeping for a later look at the diff
  const MAX_STORED = 1000000;          // characters of all chats together; browsers allow about 5 million per site
  const HISTORY_TURNS = 6;
  const HISTORY_CHARS = 2000;
  let chats = [];
  let active = null;
  let account = '';                     // the storage key the chats were read from

  const fresh = () => ({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, title: '', at: Date.now(), turns: [] });
  const storageKey = () => (typeof accountStorageKey === 'function' ? accountStorageKey(KEY) : KEY);

  function load() {
    account = storageKey();
    active = fresh();
    chats = [];
    sync();
  }

  /** A stored chat as it is used on the page. */
  function unpacked(chat) {
    chat.turns.forEach(turn => {
      if (turn.status === 'working') turn.status = 'stopped';
      if (!turn.change) return;
      const states = turn.change.states || [];
      turn.change.hunks = turn.change.before != null
        ? AssistantDiff.lines(turn.change.before, turn.change.after).map((hunk, index) => ({ ...hunk, state: states[index] || 'dropped' }))
        : states.map(state => ({ at: 0, del: [], add: [], state: state === 'pending' ? 'dropped' : state }));
    });
    return chat;
  }

  /** Take over what other tabs of this account have stored, added or deleted since. */
  function sync() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(account)); } catch (_) { /* unavailable */ }
    if (!Array.isArray(saved)) return;
    const mine = new Map(chats.map(chat => [chat.id, chat]));
    chats = saved.filter(chat => chat && Array.isArray(chat.turns) && chat.turns.length).map(chat => {
      const own = chat.id === active.id ? active : mine.get(chat.id);
      return own && (own === active || own.at >= chat.at) ? own : unpacked(chat);
    });
  }

  function packed(turn) {
    if (!turn.change) return turn;
    const { hunks, ...rest } = turn.change;
    return { ...turn, change: { ...rest, before: null, after: null, states: (hunks || []).map(hunk => hunk.state) } };
  }

  /** The newest `count` chats within the room there is: all their text first, then the versions behind the changes. */
  function stored(count) {
    let room = MAX_STORED;
    const kept = [];
    for (const chat of chats.slice(0, count)) {
      const turns = chat.turns.map(packed);
      room -= JSON.stringify(turns).length;
      if (room < 0 && kept.length) break;
      kept.push({ ...chat, turns });
    }
    kept.forEach((chat, index) => {
      for (let at = chat.turns.length - 1; at >= 0; at -= 1) {
        const { change } = chats[index].turns[at];
        if (!change || change.before == null || change.before.length + change.after.length > MAX_CHANGE) continue;
        room -= JSON.stringify([change.before, change.after]).length;
        if (room < 0) return;
        Object.assign(chat.turns[at].change, { before: change.before, after: change.after });
      }
    });
    return kept;
  }

  function write() {
    let count = chats.length;
    do {
      try {
        localStorage.setItem(account, JSON.stringify(stored(count)));
        return;
      } catch (_) { count -= 1; }        // storage full: keep fewer conversations
    } while (count > 0);
  }

  function save() {
    sync();
    if (active.turns.length) {
      active.at = Date.now();
      active.turns = active.turns.slice(-MAX_TURNS);
      chats = [active, ...chats.filter(chat => chat !== active)].slice(0, MAX_CHATS);
    }
    if (chats.length) write();
  }

  function remove(chat) {
    sync();
    chats = chats.filter(item => item.id !== chat.id);
    if (active === chat) active = fresh();
    write();
  }

  /** Give the storage of all chats back, for the user's own files. False when there was nothing to give. */
  function makeRoom() {
    const keys = Object.keys(localStorage).filter(key => key.startsWith(KEY));
    keys.forEach(key => localStorage.removeItem(key));
    return keys.length > 0;
  }

  function outcome(change) {
    const count = state => (change.hunks || []).filter(hunk => hunk.state === state).length;
    return `[You proposed changes to ${change.name}: ${count('kept')} kept, ${count('undone') + count('dropped')} not kept, ${count('pending')} undecided]`;
  }

  /** The turns before `turn`, short enough to send along as context. */
  function history(turn) {
    const before = active.turns.slice(0, active.turns.indexOf(turn)).filter(item => item.status === 'done').slice(-HISTORY_TURNS);
    return before.flatMap(item => [
      { role: 'user', text: item.sent.slice(0, HISTORY_CHARS) },
      { role: 'assistant', text: `${item.reply}${item.change ? `\n${outcome(item.change)}` : ''}`.trim().slice(-HISTORY_CHARS) },
    ]).filter(item => item.text);
  }

  return {
    load, save, sync, remove, history, makeRoom,
    get isCurrent() { return account === storageKey(); },       // false once somebody else has signed in or out
    get active() { return active; },
    get all() { return chats; },
    open(chat) { active = chat; },
    startNew() { active = fresh(); },
  };
})();
