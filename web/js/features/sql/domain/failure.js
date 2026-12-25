/**
 * Explaining a failed SQL request (pure).
 */
import { statementLine, statementRanges } from './notebook.js';
import { stripStatementPrefix } from './results.js';

/**
 * @param {object} error ApiError-like {code, status, message, details, isNetwork}
 * @param {string} source the script that was sent
 * @param {number} [lineOffset] 0-based editor line where `source` starts
 * @returns {{status: string, title: string, message: string, statement: number|null, line: number|null, text: string}}
 */
export function describeSqlFailure(error, source = '', lineOffset = 0) {
  const base = { statement: null, line: null, text: '' };
  if (error?.isNetwork) return { ...base, status: 'unavailable', title: 'Server unreachable', message: 'Could not reach the server. Check your connection and try again.' };
  if (error?.status === 429 || error?.code === 'RATE_LIMITED') return { ...base, status: 'rate_limited', title: 'Slow down', message: error.message || 'Too many queries. Wait a moment and try again.' };
  if (error?.status === 503) return { ...base, status: 'unavailable', title: 'Playground unavailable', message: error.message || 'The SQL playground is not available right now.' };
  if (error?.code === 'VALIDATION_FAILED' || error?.status === 422) return { ...base, status: 'invalid', title: 'Request rejected', message: error.message || 'The request was not valid.' };
  if (error?.code !== 'QUERY_FAILED') return { ...base, status: 'error', title: 'Query failed', message: error?.message || 'The query failed.' };

  const statement = Number.isInteger(error.details?.statement) ? error.details.statement : null;
  const relative = statement ? statementLine(source, statement) : null;
  const ranges = statement ? statementRanges(source).filter(({ text }) => text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/;/g, '').trim()) : [];
  const timeout = error.details?.reason === 'timeout';
  return {
    status: timeout ? 'timeout' : 'query_failed',
    title: timeout ? 'Query timed out' : 'Query failed',
    message: stripStatementPrefix(error.message) || 'The query failed.',
    statement,
    line: relative ? relative + lineOffset : null,
    text: statement && ranges.length > 1 ? ranges[statement - 1]?.text ?? '' : '',
  };
}
