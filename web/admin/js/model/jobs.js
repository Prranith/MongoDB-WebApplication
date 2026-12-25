/** Pure job-queue view models (no DOM). */
import { num } from '../format.js';

/** Toast text for the queue drain result. */
export function drainMessage(result) {
  const ran = Number(result?.ran) || 0;
  const left = result?.queuedAfter;
  const head = ran ? `Ran ${num(ran)} waiting job${ran === 1 ? '' : 's'}` : 'No job could start right now';
  return left === undefined || left === null ? head : `${head}; ${num(left)} still waiting`;
}
