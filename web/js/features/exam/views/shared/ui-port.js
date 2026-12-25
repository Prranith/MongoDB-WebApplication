/**
 * The browser side of the `ui` port that presenters receive (toasts and
 * dialogs), so presenters stay DOM-free and tests pass a recording fake.
 *
 * The port itself is the shared kernel one (contracts/ui.js, implemented by
 * ui/browser-ui.js and exposed as ctx.ui); exam views keep importing it from
 * here.
 */
export { browserUi } from '../../../../ui/browser-ui.js';

/** @typedef {import('../../../../contracts/ui.js').UiPort} UiPort */
