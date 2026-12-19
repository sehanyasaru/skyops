// Drives the real HTTP server with a real MCP client, the way the chat's McpToolSource reaches it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { APPROVAL_TOKEN_META } from '@tensorpass/aiconnect/approval-token';
import { createApp } from '../server/server.mjs';
import { createSkyOps } from '../server/operations.mjs';
import { totpAt } from '../server/totp.mjs';

let server;
let base;
let ops;
let cookie = '';

// A fetch that keeps the pilot's cookie, as the browser does on the same origin.
async function jar(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie } });
  const set = response.headers.getSetCookie?.() ?? [];
  for (const c of set) cookie = [cookie, c.split(';')[0]].filter(Boolean).join('; ');
  return response;
}

before(async () => {
  ops = createSkyOps();
  server = createServer(createApp(ops));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
  await jar(`${base}/`);
});
after(() => server.close());

async function client() {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { fetch: jar }));
  return c;
}

const SCHOOL = { drone_id: 'SKY-01', waypoints: [{ x: 600, y: 300 }], altitude_m: 60, purpose: 'School roof survey' };

test('pages ship with a strict content security policy', async () => {
  const response = await jar(`${base}/`);
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /connect-src 'self' https:\/\/openrouter\.ai/);
  assert.match(await response.text(), /<aiconnect-chat/);
});

test('the MCP server lists the tools with honest annotations', async () => {
  const c = await client();
  const { tools } = await c.listTools();
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.equal(byName.get_fleet_status.annotations.readOnlyHint, true);
  assert.equal(byName.launch_mission.annotations.readOnlyHint, false);
  assert.equal(byName.emergency_land.annotations.destructiveHint, true);
  await c.close();
});

test('a launch over MCP needs the token the pilot code signs', async () => {
  const c = await client();
  const refused = await c.callTool({ name: 'launch_mission', arguments: SCHOOL });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /approval token/);

  const verify = await jar(`${base}/api/approval/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ call: { name: 'launch_mission', arguments: SCHOOL }, code: totpAt(ops.totpSecret).code }),
  });
  assert.equal(verify.status, 200);
  const { token } = await verify.json();
  const ok = await c.callTool({ name: 'launch_mission', arguments: SCHOOL, _meta: { [APPROVAL_TOKEN_META]: token } });
  assert.equal(ok.isError, undefined);
  assert.match(JSON.parse(ok.content[0].text).mission, /^M-/);
  await c.close();
});

test('requests from another origin are refused', async () => {
  const mcp = await jar(`${base}/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', origin: 'https://evil.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(mcp.status, 403);
  const verify = await jar(`${base}/api/approval/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}',
  });
  assert.equal(verify.status, 403);
});

test('the officer desk needs the officer PIN', async () => {
  const response = await fetch(`${base}/api/officer/requests`);
  assert.equal(response.status, 401);
  const wrong = await fetch(`${base}/api/officer/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ pin: 'nope' }),
  });
  assert.equal(wrong.status, 403);
});
