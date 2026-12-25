/**
 * Exam feature: the exam portal, creating and running proctored exams
 * (mentor console with paper builder, live monitor and results), the student
 * flow (join, waiting room, full-screen paper, outcome), the leaderboard page
 * and the offline archive viewer.
 *
 * Routes: /exams, /exams/new, /exams/join, /exams/offline, /exams/:roomId,
 * /exams/:roomId/leaderboard (+ redirects from the old app's paths, including
 * /<studentId>/submission, see model/legacy.js).
 * Backend: exam (required); room_registry, media, proctoring and notification
 * are used when running.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { createExamApp } from './app.js';
import { legacySubmissionTarget } from './model/legacy.js';
import { gateUser } from './services/session-gate.js';
import { mountLeaderboardPage } from './views/leaderboard-page.js';
import { mountCreate } from './views/mentor/create.js';
import { mountOfflineViewer } from './views/offline-viewer.js';
import { mountJoinByNumber, mountPortal } from './views/portal.js';
import { mountRoom } from './views/room.js';
import { mountStage } from './views/stage.js';

const LEGACY = [
  ['/examportal', '/exams'],
  ['/createRoom', '/exams/new'],
  ['/createExam', '/exams/new'],
  ['/joinexam', '/exams/join'],
  ['/exampaper', '/exams'],
  ['/liveLeaderBoard', '/exams'],
  ['/offlineViewer', '/exams/offline'],
];

export default defineFeature({
  name: 'exam',
  requires: ['exam'],
  styles: ['exam.css', 'exam-mentor.css', 'exam-paper.css'].map((file) => new URL(`./${file}`, import.meta.url).pathname),

  setup(ctx) {
    const app = createExamApp(ctx);
    const page = (name, setup, layout = 'app') => mountStage(ctx, { layout, name }, setup);

    ctx.router.add('/exams', () => page('exam-portal', (host, signal) => mountPortal(app, host, signal)), { title: 'Exams' });
    ctx.router.add('/exams/new', () => page('exam-create', (host, signal) => gateUser(ctx, host, {
      reason: 'Sign in to create an exam.', title: 'Sign in to create an exam',
      proceed: () => mountCreate(app, host, signal),
    })), { title: 'Create an exam' });
    ctx.router.add('/exams/join', ({ query }) => page('exam-join-number', (host) => mountJoinByNumber(app, host, query)), { title: 'Join an exam' });
    ctx.router.add('/exams/offline', () => page('exam-offline', (host) => mountOfflineViewer(app, host)), { title: 'Exam archive' });
    ctx.router.add('/exams/:roomId/leaderboard', ({ params }) => page('exam-leaderboard',
      (host, signal) => mountLeaderboardPage(app, host, signal, params)), { title: 'Leaderboard' });
    ctx.router.add('/exams/:roomId', ({ params, query }) => page('exam-room',
      (host, signal) => mountRoom(app, host, signal, { roomId: params.roomId, query })), { title: 'Exam' });

    for (const [from, to] of LEGACY) ctx.router.redirect(from, to);
    ctx.router.add('/:studentId/submission', ({ params }) => page('exam-legacy', (host) => gateUser(ctx, host, {
      reason: 'Sign in to open this submission.', title: 'Sign in to continue',
      proceed: (user) => {
        const target = legacySubmissionTarget(params.studentId, {
          mentorRoom: app.rooms.active(user.id, 'mentor')?.roomId,
          participantRoom: app.rooms.active(user.id, 'participant')?.roomId,
        });
        queueMicrotask(() => ctx.router.navigate(target, { replace: true }));
      },
    })), { title: 'Exam' });

    ctx.extensions.get(EXTENSION_POINTS.SHELL_NAV)?.add({ id: 'exams', label: 'Exams', href: '/exams', order: 20 });
  },
});
