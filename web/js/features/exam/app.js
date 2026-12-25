/**
 * The exam feature's composition root, handed to every screen: the app
 * context, which optional backend services are running, the per-account
 * memory of active rooms, and the feature services screens depend on.
 *
 * Dependency inversion: views never call an API client (`ctx.api` or the
 * `exams` client below, which is only handed on to presenters and services).
 * They use the gateways below (media, proctoring, notifications, room
 * numbers), each reporting `available` when its service is off, and the
 * feature services (access, configuration, results, mail, lifecycle, paper
 * preparation). This file is the only place that picks their implementations.
 */
import { ActiveExams } from './services/active-exams.js';
import { ExamAccess } from './services/exam-access.js';
import { ExamConfiguration } from './services/exam-configuration.js';
import { ExamLifecycle } from './services/exam-lifecycle.js';
import { ExamMail } from './services/exam-mail.js';
import { ExamResults } from './services/exam-results.js';
import { MediaGateway } from './services/media-gateway.js';
import { NotificationStatus } from './services/notification-status.js';
import { PaperPreparation } from './services/paper-preparation.js';
import { ProctoringReporter } from './services/proctoring-reporter.js';
import { RoomIdReservations } from './services/room-id-reservations.js';

/**
 * @typedef {object} ExamApp
 * @property {object} ctx                       AppContext (router, session, view; not for backend calls)
 * @property {import('../../api/exams.js').ExamsApi} exams  injected into presenters/services; views do not call it
 * @property {ActiveExams} rooms
 * @property {(service: string) => boolean} has  true when an optional backend service is running
 * @property {() => object|null} user
 * @property {(listener: () => void) => () => void} watchUser  called when the signed-in account changes (or the session becomes ready); returns unsubscribe
 * @property {(path: string, options?: object) => unknown} navigate
 * @property {MediaGateway} media               question images
 * @property {ProctoringReporter} proctoring    violation reports from the paper
 * @property {NotificationStatus} notifications e-mail delivery state
 * @property {RoomIdReservations} roomIds       room numbers for the create form
 * @property {ExamMail} mail                    e-mails on request
 * @property {ExamResults} results              leaderboard pages, exports, answers
 * @property {ExamLifecycle} lifecycle          start, end, lock, delete
 * @property {PaperPreparation} preparation     answer keys and expected outputs before opening
 * @property {ExamAccess} access                open a room, poll its status, join it
 * @property {ExamConfiguration} configuration  rules (settings) and start time
 */

/**
 * @param {object} ctx  AppContext
 * @returns {ExamApp}
 */
export function createExamApp(ctx) {
  // ctx.services is the read-only catalog from /api/v1/health, known before setup.
  const catalog = ctx.services ?? null;
  const has = (service) => catalog === null || catalog.has(service);
  const enabled = (service) => ({ enabled: () => has(service) });

  const exams = ctx.api.exams;
  const rooms = new ActiveExams();
  const user = () => ctx.session.get('user') ?? null;
  const notifications = new NotificationStatus(ctx.api.notifications, enabled('notification'));
  return {
    ctx,
    exams,
    rooms,
    has,
    user,
    watchUser: (listener) => ctx.session.watch(['user', 'ready'], () => listener()),
    navigate: (path, options) => ctx.router.navigate(path, options),
    media: new MediaGateway(ctx.api.media, enabled('media')),
    proctoring: new ProctoringReporter(ctx.api.proctoring, enabled('proctoring')),
    notifications,
    roomIds: new RoomIdReservations(ctx.api.roomIds, enabled('room_registry')),
    mail: new ExamMail({ exams, notifications }),
    results: new ExamResults({ exams }),
    lifecycle: new ExamLifecycle({ exams, rooms, user }),
    preparation: new PaperPreparation({ exams }),
    access: new ExamAccess({ exams, rooms }),
    configuration: new ExamConfiguration({ exams }),
  };
}
