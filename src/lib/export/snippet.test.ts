import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { generateCurl, generateTypeScript, shellQuote, snippetConversation, type SnippetTarget } from './snippet';
import { resolveProviderSelection, providerRequestHeaders } from '../providers';
import type { AppSettings, Message } from '../types';

const settings: AppSettings = {
  id: 'default', systemPrompt: "Be brief. Don't guess.", rememberKeys: true,
  openAiKey: 'sk-proj-REAL-OPENAI', anthropicKey: 'sk-ant-REAL-ANTHROPIC', anthropicModel: 'claude-opus-5',
  groqKey: 'gsk_REAL_GROQ', customKey: 'sk-or-REAL-CUSTOM', customBaseUrl: 'https://openrouter.ai/api/v1', customModel: 'vendor/model',
  ollamaUrl: 'http://localhost:11434/api', ollamaModel: 'qwen3',
  savedProviders: [{ id: 'lm', name: 'LM Studio', baseUrl: 'https://user:pass@lm.example/v1?token=secret', key: '', model: 'local-model' }],
};
const injection = "What's new? '; touch /tmp/pwned; echo '$HOME `id`";
const conversation: Message[] = [
  { id: 'welcome', role: 'assistant', content: 'Hello! I am ready.' },
  { id: 'u1', role: 'user', content: 'First question' },
  { id: 'a1', role: 'assistant', content: 'First answer' },
  { id: 'failed', role: 'assistant', content: 'partial text of a failed attempt', execution: { sessionId: 's', runId: 'r', stepId: 's', attemptId: 'x', status: 'error', startedAt: 1 } },
  { id: 'u2', role: 'user', content: injection },
  { id: 'a2', role: 'assistant', content: 'Latest answer that the snippet reproduces' },
];
const target = (uiModel: string): SnippetTarget => {
  const { key, ...selection } = resolveProviderSelection(uiModel, settings);
  return { ...selection, hasKey: !!key };
};
const secrets = ['sk-proj-REAL-OPENAI', 'sk-ant-REAL-ANTHROPIC', 'gsk_REAL_GROQ', 'sk-or-REAL-CUSTOM', 'user:pass', 'token=secret'];

/** Runs a curl snippet with curl replaced by a function that records its arguments. */
function curlArguments(snippet: string, env: Record<string, string> = {}): string[] {
  const output = execFileSync('sh', ['-c', `curl() { for argument in "$@"; do printf '%s\\0' "$argument"; done; }\n${snippet}`],
    { env: { PATH: process.env.PATH, NODE_ENV: 'test', ...env }, encoding: 'utf8' });
  return output.split('\0').slice(0, -1);
}

test('provider selection resolves the picker value and keeps every key with its own provider', () => {
  assert.deepEqual(resolveProviderSelection('anthropic', settings), { provider: 'anthropic', model: 'claude-opus-5', key: 'sk-ant-REAL-ANTHROPIC' });
  assert.deepEqual(resolveProviderSelection('custom-lm', settings), { provider: 'custom', model: 'local-model', baseUrl: 'https://user:pass@lm.example/v1?token=secret', key: '' });
  assert.deepEqual(providerRequestHeaders(resolveProviderSelection('groq', settings)), { 'x-groq-key': 'gsk_REAL_GROQ' });
  assert.deepEqual(providerRequestHeaders(resolveProviderSelection('ollama', settings)), {});
  // A saved provider without its own key must not receive the main custom key.
  assert.deepEqual(providerRequestHeaders(resolveProviderSelection('custom-lm', settings)), { 'x-custom-base-url': 'https://user:pass@lm.example/v1?token=secret' });
  assert.deepEqual(providerRequestHeaders(resolveProviderSelection('custom', settings)), { 'x-custom-key': 'sk-or-REAL-CUSTOM', 'x-custom-base-url': 'https://openrouter.ai/api/v1' });
});

test('snippet conversation ends at the last user turn and skips the welcome text and failed attempts', () => {
  const { messages, omitsTools } = snippetConversation(conversation);
  assert.deepEqual(messages, [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: injection },
  ]);
  assert.equal(omitsTools, false);
  assert.deepEqual(snippetConversation([conversation[0]]).messages, [{ role: 'user', content: 'Hello!' }]);
  const withTools: Message[] = [{ id: 'u', role: 'user', content: 'Read it' },
    { id: 'a', role: 'assistant', content: '', toolInvocations: [{ toolCallId: 't', toolName: 'read', args: {}, state: 'result', result: 'x', outcome: 'success' }] },
    { id: 'u3', role: 'user', content: 'Thanks' }];
  assert.equal(snippetConversation(withTools).omitsTools, true);
});

test('curl export never contains a key and quotes every message for the shell', { skip: process.platform === 'win32' }, () => {
  for (const uiModel of ['openai', 'anthropic', 'groq', 'ollama', 'custom', 'custom-lm']) {
    const snippet = generateCurl(target(uiModel), conversation, settings.systemPrompt);
    for (const secret of secrets) assert.ok(!snippet.includes(secret), `${uiModel} snippet leaks ${secret}`);
    const args = curlArguments(snippet, { OPENAI_API_KEY: 'from-env', ANTHROPIC_API_KEY: 'from-env', GROQ_API_KEY: 'from-env', API_KEY: 'from-env' });
    const body = JSON.parse(args[args.indexOf('-d') + 1]);
    const sent = JSON.stringify(body);
    assert.ok(sent.includes(JSON.stringify(injection)), `${uiModel}: the message reaches curl unchanged`);
    assert.ok(!sent.includes('Latest answer'), `${uiModel}: the answer being reproduced is not part of the request`);
    assert.ok(!sent.includes('Hello! I am ready'), `${uiModel}: no welcome text`);
    if (uiModel !== 'ollama' && uiModel !== 'custom-lm') assert.ok(args.some(a => a.endsWith('from-env')), `${uiModel}: key comes from the environment`);
  }
});

test('curl export targets the selected provider, model and endpoint', { skip: process.platform === 'win32' }, () => {
  const anthropic = curlArguments(generateCurl(target('anthropic'), conversation, settings.systemPrompt));
  assert.equal(anthropic[0], 'https://api.anthropic.com/v1/messages');
  const anthropicBody = JSON.parse(anthropic[anthropic.indexOf('-d') + 1]);
  assert.equal(anthropicBody.model, 'claude-opus-5');
  assert.equal(anthropicBody.system, settings.systemPrompt);
  assert.ok(anthropicBody.max_tokens > 0);

  const openai = curlArguments(generateCurl(target('openai'), conversation, settings.systemPrompt));
  assert.equal(openai[0], 'https://api.openai.com/v1/responses');
  const openaiBody = JSON.parse(openai[openai.indexOf('-d') + 1]);
  assert.equal(openaiBody.instructions, settings.systemPrompt);
  assert.equal(openaiBody.store, false);

  assert.equal(curlArguments(generateCurl(target('ollama'), conversation))[0], 'http://localhost:11434/v1/chat/completions');
  assert.equal(curlArguments(generateCurl(target('custom'), conversation))[0], 'https://openrouter.ai/api/v1/chat/completions');
  const saved = generateCurl(target('custom-lm'), conversation);
  assert.equal(curlArguments(saved)[0], 'https://lm.example/v1/chat/completions');
  assert.match(saved, /Credentials and query parameters were removed/);
  assert.ok(!saved.includes('Authorization'), 'a saved provider without a key gets no auth header');
  const groq = curlArguments(generateCurl(target('groq'), conversation, settings.systemPrompt));
  assert.deepEqual(JSON.parse(groq[groq.indexOf('-d') + 1]).messages[0], { role: 'system', content: settings.systemPrompt });
});

test('shell quoting survives quotes, newlines and expansions', { skip: process.platform === 'win32' }, () => {
  const value = "a'b\"c $HOME `id` \\n\nnew line '' end";
  assert.equal(execFileSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' }), value);
});

test('TypeScript export is valid code for every provider and never embeds a key', () => {
  for (const uiModel of ['openai', 'anthropic', 'groq', 'ollama', 'custom', 'custom-lm']) {
    const code = generateTypeScript(target(uiModel), conversation, settings.systemPrompt);
    for (const secret of secrets) assert.ok(!code.includes(secret), `${uiModel} snippet leaks ${secret}`);
    const output = ts.transpileModule(code, { reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    assert.deepEqual(output.diagnostics?.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [], uiModel);
    assert.ok(code.includes(JSON.stringify(injection)));
    assert.ok(!code.includes('Latest answer'));
  }
  assert.match(generateTypeScript(target('anthropic'), conversation), /anthropic\("claude-opus-5"\)/);
  assert.match(generateTypeScript(target('custom'), conversation), /createOpenAI\(\{ baseURL: "https:\/\/openrouter\.ai\/api\/v1", apiKey: process\.env\.API_KEY \}\)/);
  assert.match(generateTypeScript(target('openai'), conversation), /store: false/);
});
