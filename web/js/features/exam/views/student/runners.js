/**
 * Answer runners per question kind (QuestionKind.id, model/question-kinds.js):
 * mount(host, {q, book, work, app, roomId, changed, setEditor}) returns cleanup.
 */
import { questionKind } from '../../model/question-kinds.js';
import { mountCodeRunner } from './code-runner.js';
import { mountMcqRunner } from './mcq-runner.js';
import { mountQueryRunner } from './query-runner.js';

const RUNNERS = Object.freeze({ mcq: mountMcqRunner, coding: mountCodeRunner, query: mountQueryRunner });

/** Mount the runner for question `options.q`. */
export const mountRunner = (host, options) => RUNNERS[questionKind(options.q.type).id](host, options);
