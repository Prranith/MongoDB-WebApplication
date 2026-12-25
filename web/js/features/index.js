/**
 * The feature manifest: the only file to edit to add or remove a feature.
 * Order matters only for extension points: providers before consumers
 * (shell and workspace first).
 */
import shell from './shell/index.js';
import auth from './auth/index.js';
import analytics from './analytics/index.js';
import workspace from './workspace/index.js';
import mongo from './mongo/index.js';
import sql from './sql/index.js';
import codeRunner from './code-runner/index.js';
import assistant from './assistant/index.js';
import invites from './invites/index.js';
import exam from './exam/index.js';
import meeting from './meeting/index.js';

export const FEATURES = [shell, auth, analytics, workspace, mongo, sql, codeRunner, assistant, invites, exam, meeting];
