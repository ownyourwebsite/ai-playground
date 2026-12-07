import type { ChatError } from '../types';

/**
 * What the "Last API Response" panel shows for one model request: the HTTP
 * status and the stream events as received, with consecutive text and
 * reasoning deltas of one part merged so the answer reads as text.
 */
export type ResponseRecord = {
  attemptId: string;
  /** HTTP status of /api/chat; absent when no response arrived. */
  status?: number;
  durationMs?: number;
  events: Record<string, unknown>[];
  /** Events were dropped after MAX_EVENTS (the finish/error events never are). */
  truncated?: boolean;
  /** How the client classified the outcome, when it was not a clean finish. */
  error?: ChatError;
  /** Stopped by the user or a chat switch before it ended. */
  stopped?: true;
};

const MAX_EVENTS = 200;
const MAX_DELTA = 20_000;
const MERGED = new Set(['text-delta', 'reasoning-delta']);
const ALWAYS_KEPT = new Set(['finish', 'error', 'abort']);

export function responseRecord(attemptId: string): ResponseRecord {
  return { attemptId, events: [] };
}

/**
 * The record as the panel shows it: how the request went first, the events
 * last, so the status and duration are visible without scrolling past them.
 */
export function finishedRecord(record: ResponseRecord, durationMs: number, end: { stopped?: true; error?: ChatError }): ResponseRecord {
  const { attemptId, status, truncated, events } = record;
  return {
    attemptId,
    ...(status === undefined ? {} : { status }),
    durationMs,
    ...end,
    ...(truncated ? { truncated } : {}),
    events,
  };
}

/** Appends one parsed stream event to the record, within its bounds. */
export function recordEvent(record: ResponseRecord, event: Record<string, unknown>): void {
  const last = record.events.at(-1);
  if (last && MERGED.has(String(event.type)) && last.type === event.type && last.id === event.id) {
    if (last.truncated) return;
    const delta = String(last.delta ?? '') + String(event.delta ?? '');
    if (delta.length > MAX_DELTA) {
      last.delta = delta.slice(0, MAX_DELTA);
      last.truncated = true;
    } else last.delta = delta;
    return;
  }
  if (record.events.length >= MAX_EVENTS && !ALWAYS_KEPT.has(String(event.type))) {
    record.truncated = true;
    return;
  }
  const copy = { ...event };
  if (MERGED.has(String(copy.type)) && String(copy.delta ?? '').length > MAX_DELTA) {
    copy.delta = String(copy.delta).slice(0, MAX_DELTA);
    copy.truncated = true;
  }
  record.events.push(copy);
}
