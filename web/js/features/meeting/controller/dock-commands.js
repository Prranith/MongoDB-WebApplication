/**
 * Everything a dock control can do, in one place (Command objects grouped by
 * concern, composed behind one Facade). The views call these and never reach
 * into services directly; confirmations and toasts go through an injected UI
 * port, so every entry point (button, menu, shortcut) behaves the same and the
 * rules are testable without a DOM.
 *
 * UI port: message(text, options), failure(error, fallback),
 * confirm(title, body, options) → Promise<boolean>, copy(text, what), toggleFullscreen().
 */
import { canEndForEveryone, canRemove } from '../model/host-rules.js';
import { SELF } from '../model/layout.js';
import { orderedPeers } from '../model/participants.js';
import { inviteUrl } from '../model/room-id.js';

/**
 * What "switch layout" does in a state: pinning decides between gallery and
 * speaker view, which make no sense while someone presents.
 * @returns {{pinned?: string|null, message: string, warning: boolean}}
 */
export function layoutSwitch(state) {
  const peers = orderedPeers(state.participants);
  if (state.screen || peers.some((p) => p.screen)) {
    return { message: 'Gallery and speaker layouts are unavailable while someone is presenting', warning: true };
  }
  if (state.pinned) return { pinned: null, message: 'Gallery view', warning: false };
  if (!peers[0]) return { message: 'Speaker view needs another participant', warning: true };
  return { pinned: peers[0].peerId, message: 'Speaker view', warning: false };
}

/** Microphone, camera, screen, editor, hand and reactions. */
function mediaCommands(call) {
  const { store } = call;
  const live = () => store.get('phase') === 'live';
  return {
    toggleMic: () => call.mediaControls.toggleMic(),
    toggleCamera: () => call.mediaControls.toggleCamera(),
    toggleScreen: () => call.mediaControls.toggleScreen(),
    toggleEditorShare: () => { if (call.editorControls.available) call.editorControls.toggleShare(); },
    toggleHand: () => live() && call.activity.setHand(!store.get('hand')),
    react: (emoji) => live() && call.activity.sendReaction(emoji),
  };
}

/** Side panels, chat and the mini window. */
function panelCommands(call) {
  const { store } = call;
  return {
    togglePanel(name) {
      const open = store.get('panel') === name ? null : name;
      store.set({ panel: open, mini: false, ...(open === 'chat' ? { unread: 0 } : {}) });
    },
    chatWith: (peerId) => store.set({ chatTarget: peerId, panel: 'chat', unread: 0, mini: false }),
    setChatTarget: (peerId) => store.set({ chatTarget: peerId }),
    sendChat: (text) => call.activity.sendChat(text, store.get('chatTarget')),
    toggleMini: () => store.set({ mini: !store.get('mini'), panel: store.get('mini') ? store.get('panel') : null }),
    closePanel: () => store.set({ panel: null }),
    setSearch: (text) => store.set({ search: text }),
  };
}

/** What the stage shows: pinning, layouts, self view, editor following, fullscreen. */
function stageCommands(call, ui) {
  const { store } = call;
  return {
    togglePin(id) {
      if (!id) return;
      const pinned = store.get('pinned') === id ? null : id;
      store.set({ pinned });
      if (pinned) ui.message(pinned === SELF ? 'Pinned your video' : `Pinned ${call.nameOf(pinned)}`, { timeout: 1800 });
    },
    switchLayout() {
      const { pinned, message, warning } = layoutSwitch(store.state);
      if (pinned !== undefined) store.set({ pinned });
      ui.message(message, warning ? { kind: 'warning' } : { timeout: 1500 });
    },
    setSelfHidden: (hidden) => store.set({ selfHidden: hidden }),
    follow: () => call.editorControls.follow(),
    unfollow: () => call.editorControls.unfollow(),
    fullscreen: () => ui.toggleFullscreen(),
  };
}

/** Sharing the meeting ID and invite link. */
function shareCommands(call, ui) {
  const { store } = call;
  return {
    copyId: () => ui.copy(store.get('display'), 'Meeting ID'),
    copyLink: () => ui.copy(inviteUrl(store.get('roomId')), 'Invite link'),
  };
}

/** Leaving, and the host's end-for-everyone and remove. */
function exitCommands(call, ui) {
  const { store } = call;
  const live = () => store.get('phase') === 'live';
  return {
    async leave() {
      if (live()) await call.leave();
    },
    async endForEveryone() {
      if (!live() || !canEndForEveryone(store.state)) return;
      const ok = await ui.confirm('End the meeting for everyone?', 'Everyone will be disconnected and the meeting closes.',
        { confirmLabel: 'End meeting', danger: true });
      if (!ok) return;
      try { await call.endForEveryone(); } catch (error) { ui.failure(error, 'Could not end the meeting'); }
    },
    async removeParticipant(peerId) {
      if (!live() || !canRemove(store.state, peerId)) return;
      const name = call.nameOf(peerId);
      const ok = await ui.confirm(`Remove ${name}?`, 'They will be disconnected from this meeting.', { confirmLabel: 'Remove', danger: true });
      if (!ok) return;
      try {
        await call.remove(peerId);
        ui.message(`${name} was removed`, { kind: 'success' });
      } catch (error) {
        ui.failure(error, 'Could not remove the participant');
      }
    },
  };
}

/**
 * @param {import('./meeting-call.js').MeetingCall} call
 * @param {object} ui the UI port (see the module comment)
 */
export function createDockCommands(call, ui) {
  return {
    ...mediaCommands(call),
    ...panelCommands(call),
    ...stageCommands(call, ui),
    ...shareCommands(call, ui),
    ...exitCommands(call, ui),
  };
}
