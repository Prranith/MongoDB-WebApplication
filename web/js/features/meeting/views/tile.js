/**
 * Video tiles. Each person has exactly one tile element for the whole call;
 * layouts move it between the grid, the stage, the filmstrip and the
 * picture-in-picture slot, so its <video> never restarts (no flicker).
 * Audio is never played from tiles (see the audio sink in stage-view.js).
 */
import { html, raw } from '../../../core/dom.js';
import { initials } from '../model/format.js';
import { SELF } from '../model/layout.js';
import { ICONS } from './icons.js';

/**
 * @typedef {object} TileData
 * @property {string} name       the person's name (initials come from it)
 * @property {string} [label]    shown on the tile instead of the name, e.g. "Ada (You)"
 * @property {MediaStream|null} stream
 * @property {boolean} cam        show video (else the initials avatar)
 * @property {boolean} mic
 * @property {boolean} hand
 * @property {boolean} talking
 * @property {boolean} connecting peer listed by the server but no media yet
 * @property {boolean} pinned
 */

/** Create the element for a tile id (SELF or a peer id). */
export function createTile(id) {
  const tile = document.createElement('div');
  const self = id === SELF;
  tile.className = `meeting-tile${self ? ' meeting-tile-self' : ''}`;
  tile.dataset.tile = id;
  tile.innerHTML = html`
    <video class="meeting-tile-video" autoplay playsinline muted></video>
    <div class="meeting-tile-avatar"><span class="meeting-tile-initials"></span></div>
    <div class="meeting-tile-label">
      <span class="meeting-tile-dot"></span>
      <span class="meeting-tile-name"></span>
      <span class="meeting-tile-mic" hidden>${raw(ICONS.micOffSmall)}</span>
    </div>
    <div class="meeting-tile-hand" hidden aria-label="Hand raised">✋</div>
    <div class="meeting-tile-status" hidden>Connecting…</div>
    <div class="meeting-tile-tools">
      <button type="button" class="meeting-tile-btn" data-action="pin" data-tile-id="${id}" title="Pin to the stage">${raw(ICONS.pin)}</button>
      ${self ? html`<button type="button" class="meeting-tile-btn" data-action="hide-self" title="Hide my video">${raw(ICONS.hide)}</button>` : ''}
    </div>`;
  return tile;
}

/**
 * Bring a tile up to date, touching only what changed.
 * @param {HTMLElement} tile
 * @param {TileData} data
 */
export function updateTile(tile, data) {
  const video = tile.querySelector('video');
  const showVideo = Boolean(data.cam && data.stream && data.stream.getVideoTracks().length);
  const wanted = showVideo ? data.stream : null;
  if (video.srcObject !== wanted) {
    video.srcObject = wanted;
    if (wanted) video.play().catch(() => {});
  }
  tile.classList.toggle('has-video', showVideo);
  tile.classList.toggle('is-talking', Boolean(data.talking && data.mic));
  tile.classList.toggle('is-pinned', Boolean(data.pinned));
  setText(tile.querySelector('.meeting-tile-initials'), initials(data.name));
  setText(tile.querySelector('.meeting-tile-name'), data.label ?? data.name);
  tile.querySelector('.meeting-tile-mic').hidden = data.mic;
  tile.querySelector('.meeting-tile-hand').hidden = !data.hand;
  tile.querySelector('.meeting-tile-status').hidden = !data.connecting;
  const pin = tile.querySelector('[data-action="pin"]');
  pin.title = data.pinned ? 'Unpin' : 'Pin to the stage';
  pin.setAttribute('aria-pressed', String(Boolean(data.pinned)));
  tile.title = data.pinned ? 'Double-click to unpin' : 'Double-click to pin';
}

/** The "+N Others" tile that opens the paged viewer. */
export function createOthersTile() {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'meeting-tile meeting-tile-others';
  tile.dataset.action = 'open-others';
  tile.innerHTML = '<span class="meeting-others-count"></span><span class="meeting-others-label">Others</span>';
  return tile;
}

/** @param {HTMLElement} tile @param {number} count */
export function updateOthersTile(tile, count) {
  setText(tile.querySelector('.meeting-others-count'), `+${count}`);
  tile.title = `Show ${count} more participant${count === 1 ? '' : 's'}`;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}
