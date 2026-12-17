#!/usr/bin/env node
// Instalação única: login na Guru (navegador), cofre, ambiente e agente na Anthropic.
// A chave da Anthropic e o login da Guru ficam só nesta máquina e na Anthropic.
import http from 'node:http';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { GURU_BASE, MCP_URL, MODEL, GURU_TOOLS, sistema, ferramentas, mcpServers } from './agente.mjs';

const b64u = (b) => Buffer.from(b).toString('base64url');
const fim = (msg) => { console.error('\n✖ ' + msg); process.exit(1); };
const ok = (msg) => console.log('✔ ' + msg);

async function pedirChave() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  if (!process.stdin.isTTY) fim('Defina ANTHROPIC_API_KEY ou rode no Terminal.');
  process.stdout.write('Cole a chave da Anthropic (não aparece na tela) e tecle Enter: ');
  return new Promise((resolve) => {
    let s = '';
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const on = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n' || c === '\u0004') {
          stdin.setRawMode(false); stdin.pause(); stdin.off('data', on);
          process.stdout.write('\n');
          return resolve(s.trim());
        }
        if (c === '\u0003') process.exit(1);
        if (c === '\u007f') s = s.slice(0, -1); else s += c;
      }
    };
    stdin.on('data', on);
  });
}

function abrir(url) {
  if (process.env.NO_OPEN) return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try { spawn(cmd, [url], { stdio: 'ignore', detached: true }).unref(); } catch { /* o link também é impresso */ }
}

async function loginGuru() {
  const meta = await (await fetch(`${GURU_BASE}/.well-known/oauth-authorization-server`)).json();
  const verifier = b64u(crypto.randomBytes(48));
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const state = b64u(crypto.randomBytes(16));

  const server = http.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const redirect = `http://127.0.0.1:${server.address().port}/callback`;

  const reg = await fetch(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claudio Links (Slack)',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp:use',
    }),
  });
  if (!reg.ok) fim(`A Guru recusou o registro do aplicativo (${reg.status}).`);
  const cli = await reg.json();
  const metodo = cli.token_endpoint_auth_method || 'none';
  const tokenAuth = metodo === 'none' || !cli.client_secret ? { type: 'none' } : { type: metodo, client_secret: cli.client_secret };

  const auth = new URL(meta.authorization_endpoint);
  auth.search = new URLSearchParams({
    response_type: 'code', client_id: cli.client_id, redirect_uri: redirect, scope: 'mcp:use',
    state, code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_URL,
  }).toString();

  const esperaCodigo = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Tempo esgotado esperando o login (5 min).')), 5 * 60 * 1000);
    server.on('request', (req, res) => {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const erro = u.searchParams.get('error');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<meta charset="utf-8"><body style="font-family:system-ui;padding:3rem"><h2>${erro ? 'Não deu certo' : 'Pronto!'}</h2><p>${erro ? 'Volte ao Terminal.' : 'Pode fechar esta aba e voltar ao Terminal.'}</p></body>`);
      clearTimeout(t);
      if (erro) return reject(new Error(`A Guru devolveu o erro: ${erro}`));
      if (u.searchParams.get('state') !== state) return reject(new Error('Resposta de login inesperada (state diferente).'));
      resolve(u.searchParams.get('code'));
    });
  });

  console.log('\nAbrindo o navegador para você entrar na Guru e autorizar o acesso.');
  console.log('Se não abrir, copie este endereço:\n' + auth.toString() + '\n');
  abrir(auth.toString());
  let code;
  try { code = await esperaCodigo; } catch (e) { server.close(); fim(e.message); }
  server.close();

  const corpo = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: cli.client_id,
    code_verifier: verifier, resource: MCP_URL,
  });
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (tokenAuth.type === 'client_secret_post') corpo.set('client_secret', tokenAuth.client_secret);
  if (tokenAuth.type === 'client_secret_basic') headers.authorization = 'Basic ' + Buffer.from(`${cli.client_id}:${tokenAuth.client_secret}`).toString('base64');
  const tk = await fetch(meta.token_endpoint, { method: 'POST', headers, body: corpo });
  if (!tk.ok) fim(`A Guru não entregou o acesso (${tk.status}).`);
  const t = await tk.json();
  if (!t.refresh_token) fim('A Guru não devolveu o token de renovação; o acesso expiraria. Avise quem está ajudando você.');
  return { clientId: cli.client_id, tokenAuth, tokenEndpoint: meta.token_endpoint, ...t };
}

async function mcpRpc(token, method, params, id, sid) {
  const r = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', ...(sid ? { 'mcp-session-id': sid } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, params }),
  });
  const texto = await r.text();
  let msg = null;
  if ((r.headers.get('content-type') || '').includes('event-stream')) {
    for (const l of texto.split('\n')) if (l.startsWith('data:')) { try { const j = JSON.parse(l.slice(5)); if (j.id === id) msg = j; } catch { /* ignora */ } }
  } else { try { msg = JSON.parse(texto); } catch { /* ignora */ } }
  return { status: r.status, sid: r.headers.get('mcp-session-id') || sid, msg };
}

async function conferirGuru(token) {
  const a = await mcpRpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'instalador', version: '1' } }, 1);
  if (a.status !== 200) return console.log(`! Não consegui testar a Guru agora (status ${a.status}). Sigo mesmo assim.`);
  await mcpRpc(token, 'notifications/initialized', {}, null, a.sid);
  const b = await mcpRpc(token, 'tools/list', {}, 2, a.sid);
  const nomes = (b.msg?.result?.tools || []).map((x) => x.name);
  if (!nomes.length) return console.log('! A Guru não listou ferramentas; não consegui conferir as liberadas.');
  const faltam = GURU_TOOLS.filter((n) => !nomes.includes(n));
  ok(`Guru respondeu com ${nomes.length} ferramentas.`);
  if (faltam.length) console.log('! Estas ferramentas liberadas não existem na Guru e serão ignoradas: ' + faltam.join(', '));
}

// Remove espaços, quebras de linha e sequências invisíveis que o Terminal às vezes cola junto.
const limpar = (k) => k.replace(/\x1b\[[0-9;]*[~A-Za-z]/g, '').replace(/[^\x21-\x7e]/g, '');
const chave = limpar(await pedirChave());
if (!chave.startsWith('sk-ant-')) fim('Isso não parece uma chave da Anthropic (começa com sk-ant-).');
if (chave.startsWith('sk-ant-oat')) fim('Essa é uma chave de login do Claude (oat), que não serve aqui. Crie uma chave de API no Console da Anthropic (começa com sk-ant-api).');
console.log(`Chave lida: ${chave.slice(0, 12)}…${chave.slice(-4)} (${chave.length} caracteres)`);
const client = new Anthropic({ apiKey: chave });

// Testa a chave ANTES de abrir o navegador.
try {
  await client.beta.vaults.list();
  ok('Chave aceita pela Anthropic, com acesso a Managed Agents.');
} catch (e) {
  if (e?.status === 401) fim('A Anthropic não reconheceu essa chave (401). Crie uma nova em Console > API keys, copie inteira de uma vez e rode de novo. Confira também se a chave não foi apagada.');
  if (e?.status === 403 || e?.status === 404) fim(`A chave é válida, mas não tem acesso a Managed Agents (${e.status}). Confira o workspace da chave e se há crédito na conta do Console.`);
  fim(`Não consegui testar a chave: ${e?.message || e}`);
}

process.on('unhandledRejection', (e) => fim(`Falhou (${e?.status || 'erro'}): ${e?.error?.error?.message || e?.message || e}`));

console.log('1/4 Login na Guru');
const g = await loginGuru();
ok('Login feito.');
await conferirGuru(g.access_token);

console.log('2/4 Cofre de credenciais');
const vault = await client.beta.vaults.create({ display_name: 'Guru CPPEM (links)' });
const cred = await client.beta.vaults.credentials.create(vault.id, {
  display_name: 'Guru MCP',
  auth: {
    type: 'mcp_oauth',
    mcp_server_url: MCP_URL,
    access_token: g.access_token,
    expires_at: new Date(Date.now() + (g.expires_in || 3600) * 1000).toISOString(),
    refresh: {
      client_id: g.clientId, refresh_token: g.refresh_token, token_endpoint: g.tokenEndpoint,
      token_endpoint_auth: g.tokenAuth, scope: g.scope || 'mcp:use', resource: MCP_URL,
    },
  },
});
const v = await client.beta.vaults.credentials.mcpOAuthValidate(cred.id, { vault_id: vault.id }).catch(() => null);
ok(`Cofre criado${v?.status ? ` (credencial: ${v.status})` : ''}.`);

console.log('3/4 Ambiente');
const env = await client.beta.environments.create({
  name: 'links-guru',
  config: { type: 'cloud', networking: { type: 'limited', allow_mcp_servers: true } },
});
ok('Ambiente criado.');

console.log('4/4 Agente');
const agent = await client.beta.agents.create({
  name: 'Claudio Links',
  description: 'Cria e edita links de pagamento na Guru para os vendedores do CPPEM.',
  model: MODEL,
  system: sistema(),
  mcp_servers: mcpServers(),
  tools: ferramentas(),
});
ok('Agente criado.');

const ids = { CLAUDE_AGENT_ID: agent.id, CLAUDE_ENVIRONMENT_ID: env.id, GURU_VAULT_ID: vault.id };
writeFileSync('ids.json', JSON.stringify(ids, null, 2) + '\n');
console.log('\nGuarde estes 3 valores (também salvos em ids.json). Não são senhas:\n');
for (const [k, val] of Object.entries(ids)) console.log(`${k}=${val}`);
console.log('\nPróximo passo: cole os dois primeiros na Vercel e me avise.');
