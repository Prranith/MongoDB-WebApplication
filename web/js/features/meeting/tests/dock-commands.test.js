import test from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../../../core/store.js';
import { createDockCommands, layoutSwitch } from '../controller/dock-commands.js';
import { SELF } from '../model/layout.js';

const peer = (peerId, extra = {}) => ({ peerId, name: peerId.toUpperCase(), order: Number(peerId.slice(1)), ...extra });

/** A MeetingCall double with a real store and recorded actions. */
function fakeCall(state = {}) {
  const did = [];
  const call = {
    did,
    store: new Store({ phase: 'live', panel: null, mini: false, unread: 3, pinned: null, participants: {}, hand: false, chatTarget: '', isHost: true, peerId: 'me', display: '123 4567 8901', roomId: '12345678901', ...state }),
    nameOf: (id) => call.store.get('participants')[id]?.name ?? 'a participant',
    mediaControls: { toggleMic: () => did.push('mic'), toggleCamera: () => did.push('cam'), toggleScreen: () => did.push('screen') },
    editorControls: { available: true, toggleShare: () => did.push('editor'), follow: () => did.push('follow'), unfollow: () => did.push('unfollow') },
    activity: { setHand: (v) => did.push(['hand', v]), sendReaction: (e) => did.push(['react', e]), sendChat: (t, to) => did.push(['chat', t, to]) },
    leave: async () => did.push('leave'),
    endForEveryone: async () => did.push('end'),
    remove: async (id) => did.push(['remove', id]),
  };
  return call;
}

function fakeUi({ confirm = true } = {}) {
  const shown = [];
  return {
    shown,
    message: (text, options) => shown.push([text, options]),
    failure: (error, fallback) => shown.push(['failure', fallback]),
    confirm: async (title) => { shown.push(['confirm', title]); return confirm; },
    copy: async (text, what) => shown.push(['copy', text, what]),
    toggleFullscreen: () => shown.push(['fullscreen']),
  };
}

test('layoutSwitch: presenting blocks, pinned goes to gallery, otherwise speaker view', () => {
  assert.equal(layoutSwitch({ screen: true, participants: {} }).warning, true);
  assert.equal(layoutSwitch({ participants: { p1: peer('p1', { screen: true }) } }).warning, true);
  assert.deepEqual(layoutSwitch({ pinned: 'p1', participants: { p1: peer('p1') } }), { pinned: null, message: 'Gallery view', warning: false });
  assert.deepEqual(layoutSwitch({ participants: {} }), { message: 'Speaker view needs another participant', warning: true });
  assert.equal(layoutSwitch({ participants: { p2: peer('p2'), p1: peer('p1') } }).message, 'Speaker view');
});

test('media commands delegate, and hand/reactions need a live call', () => {
  const call = fakeCall();
  const commands = createDockCommands(call, fakeUi());
  commands.toggleMic();
  commands.toggleCamera();
  commands.toggleScreen();
  commands.toggleEditorShare();
  commands.toggleHand();
  commands.react('🎉');
  call.store.set({ phase: 'ended' });
  commands.toggleHand();
  call.editorControls.available = false;
  commands.toggleEditorShare();
  assert.deepEqual(call.did, ['mic', 'cam', 'screen', 'editor', ['hand', true], ['react', '🎉']]);
});

test('panels toggle, chat clears unread, mini closes the panel', () => {
  const call = fakeCall();
  const commands = createDockCommands(call, fakeUi());
  commands.togglePanel('chat');
  assert.deepEqual([call.store.get('panel'), call.store.get('unread')], ['chat', 0]);
  call.store.set({ unread: 2 });
  commands.togglePanel('participants');
  assert.deepEqual([call.store.get('panel'), call.store.get('unread')], ['participants', 2]);
  commands.togglePanel('participants');
  assert.equal(call.store.get('panel'), null);
  commands.chatWith('p1');
  assert.deepEqual([call.store.get('chatTarget'), call.store.get('panel')], ['p1', 'chat']);
  commands.sendChat('hi');
  assert.deepEqual(call.did.at(-1), ['chat', 'hi', 'p1']);
  commands.toggleMini();
  assert.deepEqual([call.store.get('mini'), call.store.get('panel')], [true, null]);
  commands.toggleMini();
  assert.equal(call.store.get('mini'), false);
});

test('closePanel and setSearch write the panel and the participant search', () => {
  const call = fakeCall({ panel: 'participants', search: '' });
  const commands = createDockCommands(call, fakeUi());
  commands.setSearch('ad');
  assert.equal(call.store.get('search'), 'ad');
  commands.closePanel();
  assert.equal(call.store.get('panel'), null);
  assert.equal(call.store.get('search'), 'ad');
});

test('pinning, switching layout and sharing tell the user', () => {
  const call = fakeCall({ participants: { p1: peer('p1') } });
  const ui = fakeUi();
  const commands = createDockCommands(call, ui);
  commands.togglePin(SELF);
  commands.togglePin('p1');
  commands.togglePin('p1');
  commands.togglePin('');
  commands.switchLayout();
  assert.equal(call.store.get('pinned'), 'p1');
  commands.switchLayout();
  assert.equal(call.store.get('pinned'), null);
  commands.copyId();
  commands.copyLink();
  commands.fullscreen();
  assert.deepEqual(ui.shown.slice(0, 4), [
    ['Pinned your video', { timeout: 1800 }], ['Pinned P1', { timeout: 1800 }],
    ['Speaker view', { timeout: 1500 }], ['Gallery view', { timeout: 1500 }],
  ]);
  assert.deepEqual(ui.shown[4], ['copy', '123 4567 8901', 'Meeting ID']);
  assert.match(ui.shown[5][1], /12345678901/);
  assert.deepEqual(ui.shown.at(-1), ['fullscreen']);
});

test('ending and removing need the host, a live call and a confirmation', async () => {
  const call = fakeCall({ participants: { p1: peer('p1') } });
  const ui = fakeUi();
  const commands = createDockCommands(call, ui);
  await commands.removeParticipant('p1');
  await commands.endForEveryone();
  await commands.leave();
  assert.deepEqual(call.did, [['remove', 'p1'], 'end', 'leave']);
  assert.deepEqual(ui.shown.filter(([kind]) => kind !== 'confirm'), [['P1 was removed', { kind: 'success' }]]);

  const declined = fakeCall({ participants: { p1: peer('p1') } });
  const no = createDockCommands(declined, fakeUi({ confirm: false }));
  await no.endForEveryone();
  await no.removeParticipant('p1');
  assert.deepEqual(declined.did, []);

  const guest = fakeCall({ isHost: false, participants: { p1: peer('p1') } });
  await createDockCommands(guest, fakeUi()).endForEveryone();
  assert.deepEqual(guest.did, []);
});

test('a refused end or remove is reported', async () => {
  const call = fakeCall({ participants: { p1: peer('p1') } });
  call.endForEveryone = async () => { throw new Error('no'); };
  call.remove = async () => { throw new Error('no'); };
  const ui = fakeUi();
  const commands = createDockCommands(call, ui);
  await commands.endForEveryone();
  await commands.removeParticipant('p1');
  assert.deepEqual(ui.shown.filter(([kind]) => kind === 'failure'), [
    ['failure', 'Could not end the meeting'], ['failure', 'Could not remove the participant'],
  ]);
});
