import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listen = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });

test('instalador: login Guru, cofre, ambiente e agente (com servidores falsos)', async () => {
  const anth = [];
  // --- Guru falso ---
  let guruUrl = '';
  const guru = await listen(async (req, res) => {
    const u = new URL(req.url, guruUrl);
    const json = (o, s = 200, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/oauth-authorization-server')
      return json({ authorization_endpoint: `${guruUrl}/oauth/authorize`, token_endpoint: `${guruUrl}/oauth/token`, registration_endpoint: `${guruUrl}/oauth/register` });
    if (u.pathname === '/oauth/register') { const b = JSON.parse(await body(req)); assert.equal(b.token_endpoint_auth_method, 'none'); return json({ client_id: 'cli123', redirect_uris: b.redirect_uris }, 201); }
    if (u.pathname === '/oauth/authorize') {
      assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
      res.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=abc&state=${u.searchParams.get('state')}` }); return res.end();
    }
    if (u.pathname === '/oauth/token') {
      const p = new URLSearchParams(await body(req));
      assert.equal(p.get('grant_type'), 'authorization_code'); assert.equal(p.get('code'), 'abc'); assert.ok(p.get('code_verifier'));
      return json({ access_token: 'AT-SECRETO', refresh_token: 'RT-SECRETO', expires_in: 3600, scope: 'mcp:use', token_type: 'Bearer' });
    }
    if (u.pathname === '/mcp') {
      const m = JSON.parse(await body(req) || '{}');
      if (m.method === 'initialize') return json({ jsonrpc: '2.0', id: m.id, result: {} }, 200, { 'mcp-session-id': 's1' });
      if (m.method === 'tools/list') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'search_products' }, { name: 'create_offer' }] } })}\n\n`); }
      res.writeHead(202); return res.end();
    }
    res.writeHead(404); res.end();
  });
  guruUrl = `http://127.0.0.1:${guru.address().port}`;

  // --- Anthropic falsa ---
  const api = await listen(async (req, res) => {
    const b = await body(req); const path = req.url.split('?')[0];
    anth.push({ path, body: b ? JSON.parse(b) : null, key: req.headers['x-api-key'] });
    const id = (p) => ({ id: `${p}_1`, type: 'x', version: 1 });
    res.setHeader('content-type', 'application/json');
    if (path === '/v1/vaults' && req.method === 'GET') return res.end(JSON.stringify({ data: [] }));
    if (path === '/v1/vaults') return res.end(JSON.stringify(id('vlt')));
    if (path.endsWith('/credentials')) return res.end(JSON.stringify(id('vcrd')));
    if (path.endsWith('/mcp_oauth_validate')) return res.end(JSON.stringify({ status: 'valid' }));
    if (path === '/v1/environments') return res.end(JSON.stringify(id('env')));
    if (path === '/v1/agents') return res.end(JSON.stringify(id('agent')));
    res.statusCode = 404; res.end('{}');
  });

  const dir = mkdtempSync(join(tmpdir(), 'inst-'));
  const proc = spawn('node', [new URL('../instalar.mjs', import.meta.url).pathname], {
    cwd: dir,
    env: { ...process.env, GURU_BASE: guruUrl, ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, ANTHROPIC_API_KEY: 'sk-ant-teste', NO_OPEN: '1' },
  });
  let out = '';
  let visitou = false;
  proc.stdout.on('data', async (c) => {
    out += c;
    const m = out.match(/(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+)/);
    if (m && !visitou) {
      visitou = true;
      const r = await fetch(m[1], { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    }
  });
  let err = '';
  proc.stderr.on('data', (c) => (err += c));
  const code = await new Promise((r) => proc.on('close', r));
  guru.close(); api.close();

  assert.equal(code, 0, err + out);
  assert.ok(!out.includes('SECRETO'), 'tokens não podem aparecer na tela');
  const ids = JSON.parse(readFileSync(join(dir, 'ids.json'), 'utf8'));
  assert.deepEqual(Object.keys(ids), ['CLAUDE_AGENT_ID', 'CLAUDE_ENVIRONMENT_ID', 'GURU_VAULT_ID']);

  const cred = anth.find((x) => x.path.endsWith('/credentials')).body;
  assert.equal(cred.auth.type, 'mcp_oauth');
  assert.equal(cred.auth.mcp_server_url, `${guruUrl}/mcp`);
  assert.equal(cred.auth.refresh.refresh_token, 'RT-SECRETO');
  assert.equal(cred.auth.refresh.token_endpoint_auth.type, 'none');

  const env = anth.find((x) => x.path === '/v1/environments').body;
  assert.equal(env.config.networking.allow_mcp_servers, true);

  const ag = anth.find((x) => x.path === '/v1/agents').body;
  assert.equal(ag.mcp_servers[0].url, `${guruUrl}/mcp`);
  const ts = ag.tools.find((t) => t.type === 'mcp_toolset');
  assert.equal(ts.default_config.enabled, false);
  assert.ok(ts.configs.every((c) => c.permission_policy.type === 'always_allow'));
  assert.ok(!ts.configs.some((c) => /refund|cancel|delete|coupon|create_product/.test(c.name)));
  assert.deepEqual(ag.tools.filter((t) => t.type === 'custom').map((t) => t.name), ['montar_link', 'enviar_slack']);
  assert.ok(ag.system.includes('Criador de links') && ag.system.includes('Ambiente: você é o agente'));
});

test('instalador: chave inválida para antes de abrir o navegador', async () => {
  let abriuGuru = false;
  const guru = await listen((req, res) => { abriuGuru = true; res.writeHead(500); res.end(); });
  const api = await listen((req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); });
  const dir = mkdtempSync(join(tmpdir(), 'inst-'));
  const proc = spawn('node', [new URL('../instalar.mjs', import.meta.url).pathname], {
    cwd: dir,
    env: { ...process.env, GURU_BASE: `http://127.0.0.1:${guru.address().port}`, ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, ANTHROPIC_API_KEY: ' sk-ant-api03-ruim\n', NO_OPEN: '1' },
  });
  let out = ''; let err = '';
  proc.stdout.on('data', (c) => (out += c)); proc.stderr.on('data', (c) => (err += c));
  const code = await new Promise((r) => proc.on('close', r));
  guru.close(); api.close();
  assert.notEqual(code, 0);
  assert.equal(abriuGuru, false);
  assert.match(err, /não reconheceu essa chave/);
  assert.match(out, /Chave lida: sk-ant-api03.*\(17 caracteres\)/);
});
