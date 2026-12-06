import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toModelMessages } from './history';
import type { ChatRequestBody } from '../types';

const call = { toolCallId: 'c1', toolName: 'search', args: { q: 'mcp' }, state: 'result' as const, result: { hits: 2 } };
const history: ChatRequestBody['messages'] = [
  { role: 'user', content: 'Find it' },
  { role: 'assistant', content: 'Searching', toolInvocations: [call, { toolCallId: 'c2', toolName: 'search', args: {}, state: 'needs-approval' as const }] },
  { role: 'assistant', content: '', toolInvocations: [{ ...call, toolCallId: 'c3', result: null }] },
  { role: 'system', content: 'ignored role' },
  { role: 'assistant', content: 'Found two.' },
];

test('history: calls to tools defined now become tool-call and tool-result parts', () => {
  const { messages, transcribedTools } = toModelMessages(history, new Set(['search']));
  assert.equal(transcribedTools, false);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  assert.deepEqual(messages[1].content, [{ type: 'text', text: 'Searching' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'search', input: { q: 'mcp' } }]);
  assert.deepEqual(messages[2].content, [{ type: 'tool-result', toolCallId: 'c1', toolName: 'search', output: { type: 'json', value: { hits: 2 } } }]);
  assert.deepEqual(messages[4].content, [{ type: 'tool-result', toolCallId: 'c3', toolName: 'search', output: { type: 'text', value: 'No result provided' } }]);
});

test('history: without tools, the same activity is a text transcript and unresolved calls are dropped', () => {
  const { messages, transcribedTools } = toModelMessages(history, new Set());
  assert.equal(transcribedTools, true);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'assistant', 'assistant']);
  assert.deepEqual(messages[1].content, [{ type: 'text', text: 'Searching\n\n[Earlier tool call: search {"q":"mcp"}]\n[Tool result: {"hits":2}]' }]);
  assert.deepEqual(messages[2].content, [{ type: 'text', text: '[Earlier tool call: search {"q":"mcp"}]\n[Tool result: No result provided]' }]);
  assert.ok(!JSON.stringify(messages).includes('c2'));
  assert.equal(toModelMessages([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }], new Set()).transcribedTools, false);
});

test('history: calls to tools this request does not define become text next to the live ones', () => {
  const mixed: ChatRequestBody['messages'] = [
    { role: 'user', content: 'Find it' },
    { role: 'assistant', content: 'Two tools', toolInvocations: [call, { ...call, toolCallId: 'old', toolName: 'gone_tool', result: { error: 'Unknown tool' } }] },
  ];
  const { messages, transcribedTools } = toModelMessages(mixed, new Set(['search']));
  assert.equal(transcribedTools, true);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool']);
  assert.deepEqual(messages[1].content, [
    { type: 'text', text: 'Two tools\n\n[Earlier tool call: gone_tool {"q":"mcp"}]\n[Tool result: {"error":"Unknown tool"}]' },
    { type: 'tool-call', toolCallId: 'c1', toolName: 'search', input: { q: 'mcp' } },
  ]);
  assert.deepEqual((messages[2].content as { toolCallId: string }[]).map(part => part.toolCallId), ['c1']);
});
