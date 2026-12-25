/**
 * The "Run waiting jobs now" operator command (Command), shared by the Jobs
 * and Queue settings sections: its button markup and the action that runs it.
 */
import { runAction } from '../actions.js';
import { drainMessage } from '../model/jobs.js';
import { h } from '../ui.js';

/** The operator button that runs waiting jobs on this instance now (for when the queue looks stuck). */
export const drainButton = () => h`<button type="button" class="btn btn-sm" data-action="drain"
  title="Start waiting jobs on the server instance handling this request, for up to 10 seconds">Run waiting jobs now</button>`;

/** Run the drain with a toast for the outcome, then refresh. */
export const drainNow = (api, button, after) => runAction({
  run: () => api.drainQueue(), success: drainMessage, button, after,
});
