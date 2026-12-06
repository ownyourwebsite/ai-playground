import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordEvent, responseRecord } from './inspector';

test('inspector: consecutive deltas of one part merge; other events stay as received', () => {
  const record = responseRecord('a1');
  for (const event of [
    { type: 'start' },
    { type: 'reasoning-delta', id: 'r', delta: 'Think' }, { type: 'reasoning-delta', id: 'r', delta: 'ing' },
    { type: 'text-delta', id: 't1', delta: 'Hel' }, { type: 'text-delta', id: 't1', delta: 'lo' },
    { type: 'text-delta', id: 't2', delta: 'Next part' },
    { type: 'finish', finishReason: 'stop' },
  ]) recordEvent(record, event);
  assert.deepEqual(record.events, [
    { type: 'start' },
    { type: 'reasoning-delta', id: 'r', delta: 'Thinking' },
    { type: 'text-delta', id: 't1', delta: 'Hello' },
    { type: 'text-delta', id: 't2', delta: 'Next part' },
    { type: 'finish', finishReason: 'stop' },
  ]);
  assert.equal(record.truncated, undefined);
});

test('inspector: bounded, but the finish and error events are always kept', () => {
  const record = responseRecord('a1');
  for (let i = 0; i < 250; i++) recordEvent(record, { type: 'tool-input-delta', toolCallId: String(i) });
  recordEvent(record, { type: 'finish', finishReason: 'tool-calls' });
  assert.equal(record.events.length, 201);
  assert.equal(record.truncated, true);
  assert.equal(record.events.at(-1)!.type, 'finish');

  const long = responseRecord('a2');
  recordEvent(long, { type: 'text-delta', id: 't', delta: 'x'.repeat(15_000) });
  recordEvent(long, { type: 'text-delta', id: 't', delta: 'y'.repeat(15_000) });
  recordEvent(long, { type: 'text-delta', id: 't', delta: 'z' });
  assert.equal((long.events[0].delta as string).length, 20_000);
  assert.equal(long.events[0].truncated, true);
  recordEvent(long, { type: 'text-delta', id: 'u', delta: 'w'.repeat(25_000) });
  assert.equal((long.events[1].delta as string).length, 20_000);
});
