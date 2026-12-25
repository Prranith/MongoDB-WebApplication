/**
 * OverviewPresenter (Presenter, MVP, no DOM): loads the overview for the
 * selected window and records the live job samples; overviewModel() derives
 * the numbers and KPI tones the view paints.
 *
 * The job trend (window + samples) lives in an OverviewTrend the view keeps at
 * module level, so it survives switching sections while each visit gets a
 * presenter bound to that visit's api.
 */
import { Series } from '../charts.js';
import { fraction } from '../format.js';

/** The selected window and the job samples collected since the page opened. */
export class OverviewTrend {
  window = '900';
  running = new Series();
  queued = new Series();
}

export class OverviewPresenter {
  #api;

  /** @param {{api: {overview: Function}, trend?: OverviewTrend}} deps */
  constructor({ api, trend = new OverviewTrend() }) {
    this.#api = api;
    this.trend = trend;
  }

  get window() { return this.trend.window; }

  setWindow(value) {
    this.trend.window = String(value);
  }

  /** Fetch the overview and push the job counts into the trend. */
  async load(signal) {
    const data = await this.#api.overview({ window: Number(this.trend.window) }, { signal });
    this.trend.running.push(data?.jobs?.running);
    this.trend.queued.push(data?.jobs?.queued);
    return data;
  }
}

/**
 * Derived numbers and KPI tones for one overview payload.
 * @param {object} data GET /overview
 * @param {string|number} windowSeconds the selected window (used when the server omits it)
 * @returns {{perMinute: number|null, errorRate: number, busy: number,
 *            tones: {jobs: string, oldest: string, errors: string, limits: string}}}
 */
export function overviewModel(data, windowSeconds) {
  const jobs = data?.jobs;
  const req = data?.requests;
  const minutes = (req?.windowSeconds ?? Number(windowSeconds)) / 60;
  const perMinute = req ? req.requests / minutes : null;
  const errorRate = req?.requests ? (req.serverErrors / req.requests) * 100 : 0;
  const busy = fraction(jobs?.running, jobs?.slots);
  return {
    perMinute,
    errorRate,
    busy,
    tones: {
      jobs: busy >= 1 ? 'warn' : '',
      oldest: jobs?.oldestWaitingSeconds > 60 ? 'warn' : '',
      errors: errorRate > 5 ? 'bad' : errorRate > 1 ? 'warn' : '',
      limits: data?.rateLimits?.enabled ? '' : 'warn',
    },
  };
}
