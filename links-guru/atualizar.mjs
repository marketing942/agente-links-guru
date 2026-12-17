#!/usr/bin/env node
// Atualiza só as instruções (skill/SKILL.md) do agente que já existe.
import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { sistema, ferramentas } from './agente.mjs';

const chave = process.env.ANTHROPIC_API_KEY;
if (!chave) { console.error('Defina ANTHROPIC_API_KEY antes: ANTHROPIC_API_KEY=sk-ant-... node atualizar.mjs'); process.exit(1); }
const { CLAUDE_AGENT_ID } = JSON.parse(readFileSync('ids.json', 'utf8'));
const client = new Anthropic({ apiKey: chave });
const atual = await client.beta.agents.retrieve(CLAUDE_AGENT_ID);
await client.beta.agents.update(CLAUDE_AGENT_ID, { version: atual.version, system: sistema(), tools: ferramentas() });
console.log('✔ Agente atualizado. Conversas novas já usam as instruções novas.');
