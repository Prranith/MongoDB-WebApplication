/**
 * One typed client per backend service, sharing a single HttpClient.
 *
 * Features reach the backend only through `ctx.api.<service>`, never with raw fetch,
 * so the error envelope, idempotency keys, retries and queued jobs are handled once.
 * The admin console (web/admin/) has its own client, because it uses a separate session.
 */
import { AnalyticsApi } from './analytics.js';
import { AssistantApi } from './assistant.js';
import { AuthApi, UsersApi } from './auth.js';
import { DatasetsApi } from './datasets.js';
import { ExamsApi } from './exams.js';
import { ExecutionsApi } from './executions.js';
import { MediaApi } from './media.js';
import { MeetingsApi } from './meetings.js';
import { MongoApi } from './mongo.js';
import { NotificationsApi } from './notifications.js';
import { PlatformApi } from './platform.js';
import { ProctoringApi } from './proctoring.js';
import { RoomIdsApi } from './room-ids.js';
import { SqlApi } from './sql.js';

/** @param {import('../core/http.js').HttpClient} http */
export function createApi(http) {
  return Object.freeze({
    platform: new PlatformApi(http),
    analytics: new AnalyticsApi(http),
    auth: new AuthApi(http),
    users: new UsersApi(http),
    notifications: new NotificationsApi(http),
    roomIds: new RoomIdsApi(http),
    executions: new ExecutionsApi(http),
    datasets: new DatasetsApi(http),
    mongo: new MongoApi(http),
    sql: new SqlApi(http),
    assistant: new AssistantApi(http),
    exams: new ExamsApi(http),
    proctoring: new ProctoringApi(http),
    media: new MediaApi(http),
    meetings: new MeetingsApi(http),
  });
}
