import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ACCOUNT_TABS, AccountPagePresenter, mediaAction, resolveTab } from '../presenters/account-page-presenter.js';
import { problemsFrom, submitForm } from '../presenters/form-submission.js';
import { LinksPresenter, prepareLinks } from '../presenters/links-presenter.js';
import { PeoplePresenter } from '../presenters/people-presenter.js';
import { PersonalPresenter } from '../presenters/personal-presenter.js';
import { PreferencesPresenter, preferenceValues } from '../presenters/preferences-presenter.js';
import { ProfileImagePresenter } from '../presenters/profile-image-presenter.js';
import { ResetPasswordPresenter } from '../presenters/reset-presenter.js';
import { SecurityPresenter } from '../presenters/security-presenter.js';

/** A recording view: every port method logs [name, ...args]. */
function recorder(extra = {}) {
  const log = [];
  const view = new Proxy({ log, ...extra }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'busy') return (label) => { log.push(['busy', label]); return () => log.push(['restore']); };
      return (...args) => { log.push([key, ...args]); };
    },
  });
  return view;
}

const names = (log) => log.map(([name]) => name);
const notifier = () => {
  const sent = [];
  return { sent, message: (text, kind) => sent.push([text, kind]), failure: (error, fallback) => sent.push(['failure', fallback]) };
};

describe('submitForm (template method)', () => {
  it('stops at validation problems', async () => {
    const view = recorder();
    let sent = false;
    assert.equal(await submitForm(view, { problems: { message: 'Bad' }, busy: 'x', request: async () => { sent = true; } }), false);
    assert.equal(sent, false);
    assert.deepEqual(names(view.log), ['showProblems']);
  });

  it('clears, marks busy, restores, then reports success', async () => {
    const view = recorder();
    const done = [];
    assert.equal(await submitForm(view, { busy: 'Saving…', request: async () => 42, done: (r) => done.push(r) }), true);
    assert.deepEqual(view.log, [['clearProblems'], ['busy', 'Saving…'], ['restore']]);
    assert.deepEqual(done, [42]);
  });

  it('shows the server problems after a failure (or hands them to `failed`)', async () => {
    const view = recorder();
    const error = { message: 'Taken', details: { fields: [{ field: 'name', message: 'Taken' }] } };
    await submitForm(view, { clear: false, busy: 'x', request: async () => { throw error; } });
    assert.deepEqual(names(view.log), ['busy', 'restore', 'showProblems']);
    assert.deepEqual(view.log[2][1], problemsFrom(error));

    const custom = [];
    await submitForm(recorder(), { busy: 'x', request: async () => { throw error; }, failed: (e) => custom.push(e) });
    assert.deepEqual(custom, [error]);
  });
});

describe('LinksPresenter', () => {
  it('points problems at the input row they came from', () => {
    const { problems } = prepareLinks([{ label: '', url: '' }, { label: 'x', url: 'ftp://bad' }]);
    assert.deepEqual(Object.keys(problems.fields), ['links.1.url']);
    assert.equal(prepareLinks([{ label: 'GH', url: 'https://github.com/a' }, { label: '', url: ' ' }]).links.length, 1);
  });

  it('adds rows up to the limit and removes one', () => {
    const view = recorder();
    const presenter = new LinksPresenter({ account: { user: { links: [] } }, view, notify: notifier() });
    presenter.start();
    presenter.add([{ label: 'a', url: 'https://a.io' }]);
    presenter.remove([{ label: 'a', url: '' }, { label: 'b', url: '' }], 0);
    assert.deepEqual(view.log, [
      ['showRows', []],
      ['showRows', [{ label: 'a', url: 'https://a.io' }, { label: '', url: '' }]],
      ['focusLastRow'],
      ['showRows', [{ label: 'b', url: '' }]],
    ]);
    assert.equal(presenter.canAdd(19), true);
    assert.equal(presenter.canAdd(20), false);
  });

  it('saves the links and repaints from the server answer', async () => {
    const view = recorder();
    const notify = notifier();
    const saved = [];
    const account = { saveLinks: async (links) => { saved.push(links); return { links: [{ label: 'GH', url: 'https://github.com/a' }] }; } };
    await new LinksPresenter({ account, view, notify }).save([{ label: 'GH', url: 'https://github.com/a' }]);
    assert.equal(saved.length, 1);
    assert.deepEqual(names(view.log), ['busy', 'restore', 'showRows', 'status']);
    assert.deepEqual(notify.sent, [['Links saved.', 'success']]);
  });
});

describe('PersonalPresenter and PreferencesPresenter', () => {
  const user = { name: 'Ada', phone: '', college: 'MIT', bio: '' };

  it('says when there is nothing to save', async () => {
    const view = recorder();
    const presenter = new PersonalPresenter({ account: { user }, view, notify: notifier() });
    assert.equal(await presenter.save({ ...user }), false);
    assert.deepEqual(view.log, [['status', 'Nothing to save.', 'info']]);
  });

  it('sends only the changed fields', async () => {
    const view = recorder();
    const notify = notifier();
    const sent = [];
    const account = { user, updateProfile: async (patch) => { sent.push(patch); return { ...user, ...patch }; } };
    await new PersonalPresenter({ account, view, notify }).save({ ...user, bio: 'Hello' });
    assert.deepEqual(sent, [{ bio: 'Hello' }]);
    assert.deepEqual(view.log.at(-1), ['status', 'Changes saved.', 'success']);
    assert.deepEqual(notify.sent, [['Profile saved.', 'success']]);
  });

  it('applies preference defaults and reports a failed save in the status line', async () => {
    assert.deepEqual(preferenceValues({}), { emailNotifications: true, assessmentReminders: true, profileVisibility: 'members' });
    assert.equal(preferenceValues({ profileVisibility: 'public', emailNotifications: false }).emailNotifications, false);
    const view = recorder();
    const account = { user: {}, savePreferences: async () => { throw { message: 'Offline' }; } };
    const presenter = new PreferencesPresenter({ account, view, notify: notifier() });
    assert.equal(presenter.initial().profileVisibility, 'members');
    await presenter.save({ emailNotifications: true, assessmentReminders: true, profileVisibility: 'members' });
    assert.deepEqual(view.log, [['busy', 'Saving…'], ['restore'], ['status', 'Offline', 'error']]);
  });
});

describe('SecurityPresenter', () => {
  it('validates, changes the password and resets the form', async () => {
    const view = recorder();
    const sent = [];
    const presenter = new SecurityPresenter({ account: { changePassword: async (b) => sent.push(b) }, view, notify: notifier(), navigate: () => {} });
    await presenter.changePassword({ currentPassword: '', newPassword: '', confirm: '' });
    assert.deepEqual(names(view.log), ['showProblems']);
    await presenter.changePassword({ currentPassword: 'old', newPassword: 'a'.repeat(10), confirm: 'a'.repeat(10) });
    assert.deepEqual(sent, [{ currentPassword: 'old', newPassword: 'a'.repeat(10) }]);
    assert.equal(view.log.at(-1)[0], 'passwordChanged');
  });

  it('deletes only after confirmation, then leaves', async () => {
    let confirmed = false;
    const view = recorder({ confirmDelete: async () => confirmed, isConnected: true });
    const notify = notifier();
    const went = [];
    let deleted = 0;
    const presenter = new SecurityPresenter({ account: { deleteAccount: async () => { deleted += 1; } }, view, notify, navigate: (...a) => went.push(a) });
    assert.equal(await presenter.deleteAccount(), false);
    assert.equal(deleted, 0);
    confirmed = true;
    assert.equal(await presenter.deleteAccount(), true);
    assert.deepEqual(view.log, [['deleting', true]]);
    assert.deepEqual(notify.sent, [['Your account was deleted.', 'success']]);
    assert.deepEqual(went, [['/', { replace: true }]]);
  });

  it('re-enables the button when deleting fails while the tab is shown', async () => {
    const view = recorder({ confirmDelete: async () => true, isConnected: true });
    const notify = notifier();
    const presenter = new SecurityPresenter({ account: { deleteAccount: async () => { throw new Error('x'); } }, view, notify, navigate: () => {} });
    await presenter.deleteAccount();
    assert.deepEqual(view.log, [['deleting', true], ['deleting', false]]);
    assert.deepEqual(notify.sent, [['failure', 'Unable to delete account.']]);
  });
});

describe('PeoplePresenter', () => {
  const page = (items, nextCursor = null) => ({ items, nextCursor });

  it('shows the empty state for a blank query and pages through results', async () => {
    const view = recorder({ isConnected: true });
    const seen = [];
    const people = { search: async (q, o) => { seen.push([q, o.cursor]); return seen.length === 1 ? page([{ id: 1 }], 'c2') : page([{ id: 2 }]); } };
    const presenter = new PeoplePresenter({ people, view });
    await presenter.setQuery('   ');
    assert.deepEqual(view.log, [['showEmpty'], ['setMore', false]]);
    view.log.length = 0;
    await presenter.setQuery(' ada ');
    await presenter.more();
    assert.deepEqual(seen, [['ada', undefined], ['ada', 'c2']]);
    assert.deepEqual(view.log, [
      ['showSearching'], ['showResults', [{ id: 1 }], { append: false }], ['setMore', true],
      ['showResults', [{ id: 2 }], { append: true }], ['setMore', false],
    ]);
  });

  it('ignores answers to an older query and after dispose', async () => {
    const view = recorder({ isConnected: true });
    const resolvers = [];
    const people = { search: () => new Promise((resolve) => resolvers.push(resolve)) };
    const presenter = new PeoplePresenter({ people, view });
    const first = presenter.setQuery('a');
    const second = presenter.setQuery('ab');
    resolvers[0](page([{ id: 'old' }]));
    await first;
    assert.ok(!view.log.some(([n, items]) => n === 'showResults' && items[0].id === 'old'));
    presenter.dispose();
    resolvers[1](page([{ id: 'late' }]));
    await second;
    assert.ok(!names(view.log).includes('showResults'));
  });

  it('shows search errors, previews profiles and clears', async () => {
    const view = recorder({ isConnected: true });
    const people = { search: async () => { throw new Error('Search down'); }, profile: async (id) => { if (id === 'bad') throw new Error(); return { id }; } };
    const presenter = new PeoplePresenter({ people, view });
    await presenter.setQuery('x');
    assert.deepEqual(view.log.slice(-2), [['showSearchError', 'Search down'], ['setMore', false]]);
    await presenter.show('u1');
    await presenter.show('bad');
    assert.deepEqual(view.log.slice(-4), [['showPreviewLoading'], ['showPreview', { id: 'u1' }], ['showPreviewLoading'], ['showPreviewFailed']]);
    view.log.length = 0;
    await presenter.clear();
    assert.equal(presenter.query, '');
    assert.deepEqual(view.log, [['clearQuery'], ['hidePreview'], ['showEmpty'], ['setMore', false]]);
  });
});

describe('ProfileImagePresenter and AccountPagePresenter', () => {
  const image = (size = 10, type = 'image/png') => ({ size, type });

  it('checks, encodes and saves an image, or removes it', async () => {
    const notify = notifier();
    const saved = [];
    const account = { saveImage: async (kind, value) => saved.push([kind, value]) };
    const presenter = new ProfileImagePresenter({ account, readFile: async () => 'data:image/png;base64,AA', notify });
    await presenter.save('avatar', { size: 10, type: 'text/plain' });
    await presenter.save('avatar', image());
    await presenter.save('cover', null);
    assert.deepEqual(saved, [['avatar', 'data:image/png;base64,AA'], ['cover', '']]);
    assert.deepEqual(notify.sent, [
      ['Profile photo must be an image file.', 'error'], ['Profile photo updated.', 'success'], ['Cover image removed.', 'success'],
    ]);
  });

  it('refuses encodings that are too large and reports failed saves', async () => {
    const notify = notifier();
    const big = `data:image/png;base64,${'A'.repeat(2_000_000)}`;
    const failing = { saveImage: async () => { throw new Error('x'); } };
    await new ProfileImagePresenter({ account: failing, readFile: async () => big, notify }).save('avatar', image());
    await new ProfileImagePresenter({ account: failing, readFile: async () => 'data:image/png;base64,AA', notify }).save('cover', image());
    assert.deepEqual(notify.sent, [['Profile photo must be smaller than 1 MB.', 'error'], ['failure', 'Could not save the cover image.']]);
  });

  it('resolves tabs, routes media actions and leaves when signed out', () => {
    assert.equal(ACCOUNT_TABS.length, 5);
    assert.equal(resolveTab('security'), 'security');
    assert.equal(resolveTab('nope'), 'profile');
    assert.deepEqual(mediaAction('cover:remove'), { kind: 'cover', remove: true });

    const view = recorder();
    const saves = [];
    const went = [];
    const presenter = new AccountPagePresenter({
      account: { user: { id: 'me' }, signOut: () => 'bye' },
      images: { save: (kind, file) => saves.push([kind, file]) },
      navigate: (...a) => went.push(a),
      view,
      initialTab: 'links',
    });
    presenter.start();
    presenter.selectTab('people');
    presenter.media('avatar:change');
    presenter.media('avatar:remove');
    presenter.imageChosen('cover', undefined);
    presenter.imageChosen('cover', 'file');
    presenter.userChanged({ id: 'me', name: 'New' });
    presenter.userChanged(null);
    assert.equal(presenter.tab, 'people');
    assert.equal(presenter.signOut(), 'bye');
    assert.deepEqual(view.log, [
      ['paintProfile', { id: 'me' }], ['selectTab', 'links'], ['selectTab', 'people'], ['pickImage', 'avatar'],
      ['paintProfile', { id: 'me', name: 'New' }],
    ]);
    assert.deepEqual(saves, [['avatar', null], ['cover', 'file']]);
    assert.deepEqual(went, [['/', { replace: true }]]);
  });
});

describe('ResetPasswordPresenter', () => {
  const build = (resetPassword) => {
    const view = recorder();
    const went = [];
    const dialogs = [];
    const presenter = new ResetPasswordPresenter({
      token: 'tok', authenticator: { resetPassword }, view, navigate: (...a) => went.push(a), openDialog: (o) => dialogs.push(o),
    });
    return { view, went, dialogs, presenter };
  };

  it('validates, resets and sends the person to sign in', async () => {
    const sent = [];
    const { view, went, dialogs, presenter } = build(async (body) => sent.push(body));
    assert.equal(presenter.hasToken, true);
    await presenter.submit({ password: 'a'.repeat(10), confirm: 'b'.repeat(10) });
    assert.deepEqual(names(view.log), ['showProblems']);
    await presenter.submit({ password: 'a'.repeat(10), confirm: 'a'.repeat(10) });
    assert.deepEqual(sent, [{ token: 'tok', newPassword: 'a'.repeat(10) }]);
    assert.deepEqual(went, [['/', { replace: true }]]);
    assert.deepEqual(dialogs, [{ mode: 'signin', message: 'Password updated. You can now sign in.' }]);
    assert.ok(!names(view.log).includes('restore'), 'the form stays disabled while leaving');
  });

  it('explains an expired link', async () => {
    const error = Object.assign(new Error('This reset link has expired.'), { code: 'RESET_TOKEN_INVALID' });
    const { view, dialogs, presenter } = build(async () => { throw error; });
    await presenter.submit({ password: 'a'.repeat(10), confirm: 'a'.repeat(10) });
    assert.deepEqual(names(view.log), ['clearProblems', 'busy', 'restore', 'showProblems', 'status']);
    assert.match(view.log.at(-1)[1], /Request a new link from "Forgot password\?"\./);
    assert.deepEqual(dialogs, []);
  });
});
