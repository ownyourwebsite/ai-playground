import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsForStorage, cleanExpiredKeys, cleanExpiredMcpHeaders, KEY_TTL_MS, mcpServerForStorage, withRuntimeHeaderValues } from './keyExpiry';
import { mcpAuthHeaders } from './mcp/utils';

test('not remembering secrets retains provider definitions, but strips every provider and GitHub key', () => {
  const settings = { id: 'default' as const, systemPrompt: 'prompt', rememberKeys: false, githubPat: 'secret', customKey: 'secret',
    savedProviders: [{ id: 'p', name: 'My provider', key: 'secret', model: 'vision-model', baseUrl: 'https://example.com/v1' }] };
  const persisted = settingsForStorage(settings);
  assert.ok(!JSON.stringify(persisted).includes('secret'));
  assert.equal(persisted.savedProviders?.[0].model, 'vision-model');
  assert.equal(settings.savedProviders[0].key, 'secret', 'the current tab still has the key');
});

test('old keys without expiry are not silently removed and expiry does not remove model definitions', () => {
  const settings = { id: 'default' as const, systemPrompt: '', rememberKeys: true, customKey: 'kept', customModel: 'my-model' };
  assert.equal(cleanExpiredKeys(settings).settings.customKey, 'kept');
  const cleaned = cleanExpiredKeys({ ...settings, keyExpirations: { customKey: 1 } });
  assert.equal(cleaned.settings.customKey, undefined);
  assert.equal(cleaned.settings.customModel, 'my-model');
});

const mcpServer = { id: 'custom-1', name: 'Search', description: '', url: 'https://mcp.example/mcp',
  headers: { Authorization: 'Bearer secret-token', 'X-Team': 'secret-team' } };

test('MCP header values are secrets: not stored when keys are not remembered, names stay for re-entry', () => {
  const stored = mcpServerForStorage({ ...mcpServer, headersExpireAt: 123 }, false);
  assert.ok(!JSON.stringify(stored).includes('secret'));
  assert.deepEqual(stored.headers, { Authorization: '', 'X-Team': '' });
  assert.equal(stored.headersExpireAt, undefined);
  assert.equal(mcpServer.headers.Authorization, 'Bearer secret-token', 'the tab keeps its values');
  const plain = { id: 'p', name: 'Public', description: '', url: 'https://public.example/mcp' };
  assert.deepEqual(mcpServerForStorage(plain, false), plain);
});

test('remembered MCP header values get the 30-day expiry and are cleared, not deleted, when it passes', () => {
  const now = 1_000_000;
  const remembered = mcpServerForStorage(mcpServer, true, now);
  assert.equal(remembered.headers?.Authorization, 'Bearer secret-token');
  assert.equal(remembered.headersExpireAt, now + KEY_TTL_MS);
  assert.equal(mcpServerForStorage({ ...mcpServer, headersExpireAt: now + 5 }, true, now).headersExpireAt, now + 5, 'an existing expiry is kept');
  assert.equal(cleanExpiredMcpHeaders(remembered, now + KEY_TTL_MS - 1).dropped, false);
  const expired = cleanExpiredMcpHeaders(remembered, now + KEY_TTL_MS);
  assert.equal(expired.dropped, true);
  assert.deepEqual(expired.server.headers, { Authorization: '', 'X-Team': '' });
  assert.equal(expired.server.headersExpireAt, undefined);
  assert.equal(cleanExpiredMcpHeaders(mcpServer, Number.MAX_SAFE_INTEGER).dropped, false, 'values saved before expiry existed are left intact');
});

test('a storage reload keeps values typed in this tab that were not remembered', () => {
  assert.deepEqual(withRuntimeHeaderValues({ Authorization: '', 'X-Team': 'stored' }, { Authorization: 'Bearer typed', 'X-Team': 'typed' }),
    { Authorization: 'Bearer typed', 'X-Team': 'stored' });
  assert.equal(withRuntimeHeaderValues(undefined, { A: 'b' }), undefined);
});

test('MCP requests send the GitHub PAT for the preset and skip blank custom header values', () => {
  const github = { id: 'github', name: 'GitHub', description: '', url: 'https://api.githubcopilot.com/mcp/', preset: 'github' as const };
  assert.deepEqual(mcpAuthHeaders(github, 'ghp_x'), { Authorization: 'Bearer ghp_x' });
  assert.deepEqual(mcpAuthHeaders(github), {});
  assert.deepEqual(mcpAuthHeaders({ ...mcpServer, headers: { Authorization: '', 'X-Team': 't', ' ': 'x' } }, 'ghp_x'), { 'X-Team': 't' });
});
