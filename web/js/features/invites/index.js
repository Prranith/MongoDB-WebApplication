/**
 * Invites feature: Zoom-style links /j/<roomId>. The room registry says
 * which kind of room owns the number, and we forward to the exam or meeting
 * page (replacing the invite URL in history). Sign-in, if needed, happens on
 * the destination page.
 */
import { defineFeature } from '../../core/features.js';
import { InviteResolver } from './services/invite-resolver.js';
import { mountInvite } from './views/invite-page.js';

export default defineFeature({
  name: 'invites',
  requires: ['room_registry'],
  styles: [new URL('./invites.css', import.meta.url).pathname],

  setup(ctx) {
    const resolver = new InviteResolver({ roomIds: ctx.api.roomIds });
    const navigate = (target) => ctx.router.navigate(target, { replace: true });
    ctx.router.add('/j/:roomId', ({ params }) => ctx.view.mount(
      (host) => mountInvite(host, params.roomId, { resolver, navigate }),
      { layout: 'app', name: 'invite' },
    ), { title: 'Joining room' });
  },
});
