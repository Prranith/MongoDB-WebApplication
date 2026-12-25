/**
 * The video area: applies the computed layout (solo, gallery, spotlight,
 * presentation) by moving persistent tiles, shows the shared screen or the
 * editor follow view on the stage, the PiP self view, the Others viewer,
 * share banners and reaction bursts, and plays remote audio.
 *
 * It renders from the call's read model (Facade) and changes things only
 * through the dock actions; the banners and reaction bursts are composed
 * components (ReactionBursts, ShareBanners).
 */
import { html, on, raw } from '../../../core/dom.js';
import { choosePresentation, computeLayout, galleryClass, SELF } from '../model/layout.js';
import { orderedPeers } from '../model/participants.js';
import { AudioSink } from './audio-sink.js';
import { EditorFollowView } from './editor-follow.js';
import { ICONS } from './icons.js';
import { OthersOverlay } from './others-overlay.js';
import { PipDrag } from './pip-drag.js';
import { ReactionBursts } from './reaction-bursts.js';
import { ShareBanners } from './share-banners.js';
import { createOthersTile, createTile, updateOthersTile, updateTile } from './tile.js';

const STAGE_KEYS = ['participants', 'talking', 'pinned', 'selfHidden', 'mic', 'cam', 'hand', 'name', 'screen',
  'editorSharing', 'follow', 'followVersion', 'mediaVersion', 'mini', 'phase'];

/** Place `nodes` as the exact children of `container`, moving only what is out of place. */
function placeChildren(container, nodes) {
  nodes.forEach((node, i) => {
    if (container.children[i] !== node) container.insertBefore(node, container.children[i] ?? null);
  });
  while (container.children.length > nodes.length) container.lastElementChild.remove();
  // Hide explicitly: CSS :empty never matches once the markup left whitespace text behind.
  container.hidden = nodes.length === 0;
  container.querySelectorAll('video').forEach((video) => { if (video.srcObject && video.paused) video.play().catch(() => {}); });
}

export class StageView {
  #call;
  #actions;
  #area;
  #refs;
  #tiles = new Map();
  #othersTile = createOthersTile();
  #others;
  #pip;
  #audio;
  #follow = null;
  #bursts;
  #banners;
  #frame = 0;
  #offs = [];
  #lastOverflow = [];
  #lastMode = '';

  /**
   * @param {HTMLElement} area   the (empty) video area element
   * @param {HTMLElement} audioHost hidden container for audio players
   * @param {ReturnType<typeof import('../controller/call-read-model.js').createCallReadModel>} call  the call's read model
   * @param {object} actions     dock actions (pin, stopEditorShare, follow, unfollow...)
   */
  constructor(area, audioHost, call, actions) {
    this.#call = call;
    this.#actions = actions;
    this.#area = area;
    area.innerHTML = html`
      <div class="meeting-stage">
        <div class="meeting-present" hidden>
          <video class="meeting-present-video" autoplay playsinline></video>
          <div class="meeting-present-label"></div>
          <button type="button" class="meeting-present-focus" data-action="focus" title="Focus: hide the filmstrip">${raw(ICONS.focus)}</button>
        </div>
      </div>
      <div class="meeting-grid"></div>
      <div class="meeting-pip"></div>
      <button type="button" class="meeting-self-chip" data-action="show-self" hidden>Show my video</button>
      <div class="meeting-banners"></div>
      <div class="meeting-reactions" aria-hidden="true"></div>`;
    this.#refs = {
      stage: area.querySelector('.meeting-stage'),
      present: area.querySelector('.meeting-present'),
      presentVideo: area.querySelector('.meeting-present-video'),
      presentLabel: area.querySelector('.meeting-present-label'),
      grid: area.querySelector('.meeting-grid'),
      pip: area.querySelector('.meeting-pip'),
      selfChip: area.querySelector('.meeting-self-chip'),
      banners: area.querySelector('.meeting-banners'),
      reactions: area.querySelector('.meeting-reactions'),
    };
    this.#others = new OthersOverlay(area);
    this.#pip = new PipDrag(area, this.#refs.pip);
    this.#audio = new AudioSink(audioHost);
    this.#bursts = new ReactionBursts(this.#refs.reactions);
    this.#banners = new ShareBanners(this.#refs.banners);
    this.#bind();
    this.render();
  }

  /** Coalesce renders into one per frame. */
  schedule() {
    this.#frame ||= requestAnimationFrame(() => { this.#frame = 0; this.render(); });
  }

  render() {
    const call = this.#call;
    const s = call.store.state;
    const peers = orderedPeers(s.participants);
    const following = Boolean(s.follow.sharer) && !s.follow.muted;
    const remote = peers.map((p) => ({ peerId: p.peerId, screen: p.screen || call.hasScreen(p.peerId), editor: s.follow.sharer === p.peerId }));
    const presentation = choosePresentation({ screen: s.screen }, remote, { following });
    const layout = computeLayout({ peers: peers.map((p) => p.peerId), pinned: s.pinned, presentation });

    this.#syncTiles(s, peers);
    this.#area.dataset.mode = layout.mode;
    if (layout.mode !== this.#lastMode && this.#lastMode === 'presentation') {
      this.#pip.reset();
      this.#area.classList.remove('is-focus');
    }
    this.#lastMode = layout.mode;
    this.#renderStage(layout, s);
    this.#renderGrid(layout);
    this.#renderPip(layout, s);
    this.#lastOverflow = layout.overflow;
    this.#others.render(layout.overflow, (id) => this.#tiles.get(id));
    this.#banners.render({
      editorSharing: s.editorSharing, sharedFile: s.editorSharing ? call.sharedFile() : '',
      followSharer: s.follow.sharer, followMuted: s.follow.muted, sharerName: s.follow.sharer ? call.nameOf(s.follow.sharer) : '',
    });
    this.#audio.sync(call.cameras());
  }

  destroy() {
    cancelAnimationFrame(this.#frame);
    this.#bursts.destroy();
    this.#offs.forEach((off) => off());
    this.#follow?.destroy();
    this.#others.destroy();
    this.#pip.destroy();
    this.#audio.destroy();
    this.#tiles.forEach((tile) => { tile.querySelector('video').srcObject = null; });
    this.#refs.presentVideo.srcObject = null;
    this.#area.replaceChildren();
  }

  #bind() {
    const area = this.#area;
    const a = this.#actions;
    this.#offs.push(
      this.#call.store.watch(STAGE_KEYS, () => this.schedule()),
      this.#call.events.on('reaction', (reaction) => this.#bursts.show(reaction)),
      on(area, 'click', '[data-action="pin"]', (event, button) => { event.stopPropagation(); a.togglePin(button.dataset.tileId); }),
      on(area, 'click', '[data-action="hide-self"]', (event) => { event.stopPropagation(); a.setSelfHidden(true); }),
      on(area, 'click', '[data-action="show-self"]', () => a.setSelfHidden(false)),
      on(area, 'click', '[data-action="open-others"]', () => { this.#others.show(); this.render(); }),
      on(area, 'click', '[data-action="others-close"]', () => this.#others.hide()),
      on(area, 'click', '[data-action="others-prev"]', () => { this.#others.turn(-1); this.#others.render(this.#lastOverflow, (id) => this.#tiles.get(id)); }),
      on(area, 'click', '[data-action="others-next"]', () => { this.#others.turn(1); this.#others.render(this.#lastOverflow, (id) => this.#tiles.get(id)); }),
      on(area, 'click', '[data-action="focus"]', () => area.classList.toggle('is-focus')),
      on(area, 'click', '[data-action="unfollow"]', () => a.unfollow()),
      on(area, 'click', '[data-action="follow"]', () => a.follow()),
      on(area, 'click', '[data-action="stop-editor-share"]', () => a.toggleEditorShare()),
      // Double-click a tile to pin or unpin it; in the filmstrip a single click moves the pin.
      on(area, 'dblclick', '.meeting-tile[data-tile]', (event, tile) => { if (!tile.closest('.meeting-pip')) a.togglePin(tile.dataset.tile); }),
      on(area, 'click', '.meeting-grid .meeting-tile[data-tile]', (event, tile) => {
        if (area.dataset.mode === 'spotlight' && !event.target.closest('button')) a.togglePin(tile.dataset.tile);
      }),
    );
    const resize = new ResizeObserver(() => this.#pip.apply());
    resize.observe(area);
    this.#offs.push(() => resize.disconnect());
  }

  #syncTiles(s, peers) {
    const wanted = new Set([SELF, ...peers.map((p) => p.peerId)]);
    for (const [id, tile] of this.#tiles) {
      if (wanted.has(id)) continue;
      tile.querySelector('video').srcObject = null;
      tile.remove();
      this.#tiles.delete(id);
    }
    const tile = (id) => {
      if (!this.#tiles.has(id)) this.#tiles.set(id, createTile(id));
      return this.#tiles.get(id);
    };
    updateTile(tile(SELF), {
      name: s.name, label: `${s.name} (You)`, stream: this.#call.localStream(), cam: s.cam, mic: s.mic, hand: s.hand,
      talking: false, connecting: false, pinned: s.pinned === SELF,
    });
    for (const p of peers) {
      const stream = this.#call.cameraOf(p.peerId);
      updateTile(tile(p.peerId), {
        name: p.name, stream, cam: p.cam, mic: p.mic, hand: p.hand, talking: Boolean(s.talking[p.peerId]),
        connecting: !stream && !p.connected, pinned: s.pinned === p.peerId,
      });
    }
  }

  #renderStage(layout, s) {
    const { stage, present, presentVideo, presentLabel } = this.#refs;
    const stageInfo = layout.stage;
    if (stageInfo?.kind !== 'editor' && this.#follow) { this.#follow.destroy(); this.#follow = null; }
    if (!stageInfo) { placeChildren(stage, []); return; }
    if (stageInfo.kind === 'tile') {
      placeChildren(stage, [this.#tiles.get(stageInfo.id)]);
      return;
    }
    if (stageInfo.kind === 'editor') {
      if (!this.#follow) this.#follow = new EditorFollowView(document.createElement('div'));
      placeChildren(stage, [this.#follow.element]);
      this.#follow.render(this.#call.followView(), this.#call.nameOf(stageInfo.peerId));
      return;
    }
    const self = stageInfo.peerId === SELF;
    const stream = self ? this.#call.localScreen() : this.#call.screenOf(stageInfo.peerId);
    if (presentVideo.srcObject !== stream) {
      presentVideo.srcObject = stream;
      if (stream) presentVideo.play().catch(() => {});
    }
    presentVideo.muted = self; // the presenter must not hear their own shared audio; viewers must
    const name = this.#call.nameOf(stageInfo.peerId);
    presentLabel.textContent = self ? "You're presenting" : stream ? `${name} is presenting` : `Waiting for ${name}'s screen…`;
    present.hidden = false;
    placeChildren(stage, [present]);
  }

  #renderGrid(layout) {
    const { grid } = this.#refs;
    const nodes = layout.grid.map((id) => this.#tiles.get(id));
    if (layout.overflow.length) {
      updateOthersTile(this.#othersTile, layout.overflow.length);
      nodes.push(this.#othersTile);
    } else if (this.#others.open) {
      this.#others.hide();
    }
    grid.className = `meeting-grid ${layout.mode === 'gallery' ? galleryClass(nodes.length) : 'is-strip'}`;
    placeChildren(grid, nodes);
  }

  #renderPip(layout, s) {
    const { pip, selfChip } = this.#refs;
    const showPip = layout.selfPip && !s.selfHidden;
    placeChildren(pip, showPip ? [this.#tiles.get(SELF)] : []);
    pip.hidden = !showPip;
    selfChip.hidden = !(layout.selfPip && s.selfHidden);
    if (showPip) this.#pip.apply();
  }
}
