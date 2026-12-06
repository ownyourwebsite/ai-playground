import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withKeepAlive } from './keepAlive';
import { chatError, decodeError } from './errors';

const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A source the test drives by hand, recording cancellation. */
function source() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false as boolean, reason: undefined as unknown };
  const stream = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    cancel(reason) { state.cancelled = true; state.reason = reason; },
  });
  const response = new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } });
  return { response, state, send: (text: string) => controller.enqueue(encoder.encode(text)), end: () => controller.close() };
}

async function readAll(response: Response): Promise<string> {
  return new TextDecoder().decode(await response.arrayBuffer());
}

test('keep-alive: comments fill silences between events and every event passes through unchanged', async () => {
  const upstream = source();
  const wrapped = withKeepAlive(upstream.response, { heartbeatMs: 10 });
  assert.equal(wrapped.headers.get('x-vercel-ai-ui-message-stream'), 'v1', 'headers are preserved');
  const reader = wrapped.body!.getReader();
  const decoder = new TextDecoder();
  const read = async () => decoder.decode((await reader.read()).value);
  upstream.send('data: {"type":"start"}\n\n');
  assert.equal(await read(), 'data: {"type":"start"}\n\n');
  // Reads block until bytes arrive, so this does not depend on timer precision.
  assert.equal(await read(), ': keep-alive\n\n', 'a silence is filled with a comment');
  assert.equal(await read(), ': keep-alive\n\n', 'and keeps being filled');
  upstream.send('data: {"type":"text-delta","delta":"hi"}\n\n');
  let next;
  do next = await read(); while (next === ': keep-alive\n\n');
  assert.equal(next, 'data: {"type":"text-delta","delta":"hi"}\n\n');
  upstream.end();
  assert.equal((await reader.read()).done, true);
});

test('keep-alive: no comment is written into the middle of an event', async () => {
  const upstream = source();
  const text = readAll(withKeepAlive(upstream.response, { heartbeatMs: 10 }));
  upstream.send('data: {"type":"text-del');
  await sleep(40);
  upstream.send('ta","delta":"x"}\n\n');
  upstream.end();
  assert.equal(await text, 'data: {"type":"text-delta","delta":"x"}\n\n');
});

test('keep-alive: the deadline ends the stream with a typed time-limit event and aborts the source once', async () => {
  const upstream = source();
  let deadlines = 0;
  const text = readAll(withKeepAlive(upstream.response, { heartbeatMs: 1000, deadlineMs: 30, onDeadline: () => deadlines++ }));
  upstream.send('data: {"type":"text-delta","delta":"partial"}\n\n');
  const output = await text;
  const events = output.split('\n\n').filter(Boolean);
  assert.equal(events[0], 'data: {"type":"text-delta","delta":"partial"}');
  const last = JSON.parse(events.at(-1)!.slice(5));
  assert.equal(last.type, 'error');
  assert.deepEqual(decodeError(last.errorText), chatError('time-limit'));
  assert.equal(deadlines, 1);
  assert.equal(upstream.state.cancelled, true);
});

test('keep-alive: a client disconnect cancels the source and stops the timers', async () => {
  const upstream = source();
  let deadlines = 0;
  const wrapped = withKeepAlive(upstream.response, { heartbeatMs: 5, deadlineMs: 40, onDeadline: () => deadlines++ });
  const reader = wrapped.body!.getReader();
  upstream.send('data: {"type":"start"}\n\n');
  await reader.read();
  await reader.cancel('client went away');
  assert.equal(upstream.state.cancelled, true);
  assert.equal(upstream.state.reason, 'client went away');
  await sleep(60);
  assert.equal(deadlines, 0, 'no deadline after the client left');
});

test('keep-alive: upstream errors propagate and a body-less response is returned as is', async () => {
  const failing = new Response(new ReadableStream({ pull(controller) { controller.error(new Error('upstream broke')); } }));
  await assert.rejects(readAll(withKeepAlive(failing, { heartbeatMs: 5 })), /upstream broke/);
  const empty = new Response(null, { status: 204 });
  assert.equal(withKeepAlive(empty), empty);
});
