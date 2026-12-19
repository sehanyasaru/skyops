// SkyOps' HTTP server: the pilot's console, the safety officer's desk, the MCP server the chat calls, and the routes
// of the pilot's code and the officer's approval. One process, memory only, as a demo of the security model.
//
//   PORT=7310 node server/server.mjs           start on http://localhost:7310
//   OFFICER_PIN=...   the officer's sign-in PIN (a random one is made and printed otherwise)
//   DEMO=0            hide the demo helper that shows the pilot's current code and the officer's PIN

import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { APPROVAL_TOKEN_META } from '@tensorpass/aiconnect/approval-token';
import { LOCAL_CONNECT_SOURCES } from '@tensorpass/aiconnect/local-connection';
import { createSkyOps, RefusedError, TOOLS } from './operations.mjs';
import { totpAt } from './totp.mjs';

const PORT = Number(process.env.PORT ?? 7310);
const DEMO = process.env.DEMO !== '0';
const OFFICER_PIN = process.env.OFFICER_PIN ?? String(100000 + (randomBytes(4).readUInt32BE() % 900000));
const MAX_BODY = 64 * 1024;

export function createApp(ops = createSkyOps()) {
  const officerSessions = new Map(); // session cookie -> officer id

  const PILOT = 'skyops-pilot';
  const OFFICER = 'skyops-officer';
  const cookieOf = (req, name) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const setCookie = (res, name, value) => res.appendHeader('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Strict`);

  // The pilot of the request: a cookie the server sets, standing in for a real sign-in.
  function pilotOf(req, res) {
    const id = cookieOf(req, PILOT);
    if (id && /^[0-9a-f-]{36}$/.test(id)) return id;
    const fresh = randomUUID();
    setCookie(res, PILOT, fresh);
    return fresh;
  }
  const officerOf = (req) => officerSessions.get(cookieOf(req, OFFICER) ?? '');

  const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self' https://openrouter.ai https://plan.tensorpass.app ${LOCAL_CONNECT_SOURCES.join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');

  function send(res, status, body, type = 'application/json') {
    const text = type === 'application/json' ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer', 'content-security-policy': CSP,
    }).end(text);
  }

  async function bodyOf(req) {
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new RefusedError('Send JSON.');
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new RefusedError('The request is too large.');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      throw new RefusedError('The body is not valid JSON.');
    }
  }

  // Requests that change something must come from this server's own pages.
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return req.headers['sec-fetch-site'] === undefined || req.headers['sec-fetch-site'] === 'same-origin';
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  // ---------- MCP ----------

  function mcpServer(pilot) {
    const server = new Server({ name: 'skyops', version: '0.1.0' }, {
      capabilities: { tools: {} },
      instructions: 'SkyOps drone fleet tools. Read tools are safe. Writes are confirmed by the pilot or the safety officer and re-checked by the server.',
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const token = params._meta?.[APPROVAL_TOKEN_META];
      try {
        const result = await ops.callTool(pilot, params.name, params.arguments ?? {}, token);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        if (!(error instanceof RefusedError)) console.error(error);
        const reason = error instanceof RefusedError ? error.message : 'Internal error.';
        return { isError: true, content: [{ type: 'text', text: reason }] };
      }
    });
    return server;
  }

  async function handleMcp(req, res) {
    if (!sameOrigin(req)) return send(res, 403, { error: 'Origin not allowed.' });
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    const server = mcpServer(pilotOf(req, res));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  // ---------- routes ----------

  const pages = { '/': 'index.html', '/officer': 'officer.html', '/callback.html': 'callback.html' };
  const scripts = new Set(['/console.js', '/policy.js', '/officer.js', '/map.js']);
  const vendor = Object.fromEntries(['aiconnect-elements.js', 'aiconnect-callback.js', 'aiconnect-loader.js', 'aiconnect-pdf.js', 'aiconnect-pcm-worklet.js'].map((f) => [`/vendor/${f}`, f]));

  const routes = {
    'GET /api/state': (req, res) => {
      pilotOf(req, res);
      ops.expireDue();
      send(res, 200, ops.state());
    },
    'GET /api/demo': (req, res) => {
      if (!DEMO) return send(res, 404, { error: 'Demo helper is off.' });
      const { code } = totpAt(ops.totpSecret);
      send(res, 200, { pilot_code: code, seconds_left: 30 - (Math.floor(Date.now() / 1000) % 30), officer_pin: OFFICER_PIN });
    },
    'POST /api/approval/verify': async (req, res) => {
      const pilot = pilotOf(req, res);
      const { call, code } = await bodyOf(req);
      send(res, 200, { token: ops.verifyFactor(pilot, call, String(code ?? '').trim()) });
    },
    'POST /api/approval/cosign': async (req, res) => {
      const pilot = pilotOf(req, res);
      const { call, expiresAt, approvalToken } = await bodyOf(req);
      send(res, 200, await ops.openCosign(pilot, call, Number(expiresAt), approvalToken));
    },
    'POST /api/approval/cosign/withdraw': async (req, res) => {
      const { id } = await bodyOf(req);
      ops.withdrawCosign(pilotOf(req, res), String(id));
      send(res, 200, { ok: true });
    },
    'GET /api/approval/cosign/outcome': (req, res) => {
      const pilot = pilotOf(req, res);
      const id = new URL(req.url, 'http://x').searchParams.get('id') ?? '';
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': waiting\n\n');
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      const stop = ops.onOutcome(pilot, id, (outcome) => {
        clearInterval(ping);
        res.end(`data: ${JSON.stringify(outcome)}\n\n`);
      });
      req.on('close', () => {
        clearInterval(ping);
        stop();
      });
    },
    'POST /api/officer/login': async (req, res) => {
      const { pin } = await bodyOf(req);
      const given = Buffer.from(String(pin ?? ''));
      const expected = Buffer.from(OFFICER_PIN);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        ops.audit.append('unknown', 'officer sign-in failed');
        return send(res, 403, { error: 'Wrong PIN.' });
      }
      const session = randomUUID();
      const officer = `officer-${session.slice(0, 8)}`;
      officerSessions.set(session, officer);
      setCookie(res, OFFICER, session);
      ops.audit.append(officer, 'officer signed in');
      send(res, 200, { officer });
    },
    'GET /api/officer/requests': (req, res) => {
      const officer = officerOf(req);
      if (!officer) return send(res, 401, { error: 'Sign in as the safety officer.' });
      send(res, 200, { officer, requests: ops.waitingRequests() });
    },
    'POST /api/officer/decide': async (req, res) => {
      const officer = officerOf(req);
      if (!officer) return send(res, 401, { error: 'Sign in as the safety officer.' });
      const { id, decision, note } = await bodyOf(req);
      send(res, 200, await ops.decide(officer, String(id), decision, note));
    },
  };

  return async function handle(req, res) {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (pathname === '/api/mcp') return await handleMcp(req, res);
      const route = routes[`${req.method} ${pathname}`];
      if (route) {
        if (req.method === 'POST' && !sameOrigin(req)) return send(res, 403, { error: 'Origin not allowed.' });
        return await route(req, res);
      }
      if (req.method === 'GET' && pages[pathname]) {
        if (pathname === '/') pilotOf(req, res);
        return send(res, 200, await readFile(new URL(`../public/${pages[pathname]}`, import.meta.url), 'utf8'), 'text/html');
      }
      if (req.method === 'GET' && vendor[pathname]) {
        // AI Connect's scripts, served from the pinned npm package rather than a CDN, so the CSP allows 'self' alone.
        return send(res, 200, await readFile(new URL(`../node_modules/@tensorpass/aiconnect-elements/dist/${vendor[pathname]}`, import.meta.url), 'utf8'), 'text/javascript');
      }
      if (req.method === 'GET' && scripts.has(pathname)) {
        return send(res, 200, await readFile(new URL(`../public${pathname}`, import.meta.url), 'utf8'), 'text/javascript');
      }
      send(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (error instanceof RefusedError) return send(res, 403, { error: error.message });
      console.error(error);
      if (!res.headersSent) send(res, 500, { error: 'Internal error.' });
    }
  };
}

// Started directly (npm start), not imported by the tests. pathToFileURL keeps this right on Windows paths too.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ops = createSkyOps();
  setInterval(() => ops.tick(1), 1000).unref();
  createServer(createApp(ops)).listen(PORT, () => {
    console.log(`SkyOps console   http://localhost:${PORT}/`);
    console.log(`Safety officer   http://localhost:${PORT}/officer   (PIN ${OFFICER_PIN})`);
    if (DEMO) console.log('Demo helper on: the console shows the pilot code. Set DEMO=0 to hide it.');
  });
}
