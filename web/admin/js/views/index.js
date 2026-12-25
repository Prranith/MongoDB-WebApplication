/** The console's sections and record drawers, by id. */
import audit from './audit.js';
import { openExam } from './exam-detail.js';
import exams from './exams.js';
import { openJob } from './job-detail.js';
import jobs from './jobs.js';
import { openMeeting } from './meeting-detail.js';
import meetings from './meetings.js';
import overview from './overview.js';
import queue from './queue.js';
import rateLimits from './rate-limits.js';
import requests from './requests.js';
import services from './services.js';
import { openUser } from './user-detail.js';
import users from './users.js';

/** Section id -> section module ({id, title, live, create}). */
export const VIEWS = Object.fromEntries(
  [overview, users, exams, meetings, jobs, queue, rateLimits, requests, services, audit].map((v) => [v.id, v]),
);

/** Record kind -> drawer opener(ctx, id). */
export const DETAILS = { user: openUser, exam: openExam, meeting: openMeeting, job: openJob };
