#!/usr/bin/env node
// Lê a tabela de vendedores de links-guru/skill/SKILL.md e gera src/lib/vendedores.generated.ts.
// Roda sozinho antes do build (prebuild). Edite só o SKILL.md.
import { readFileSync, writeFileSync } from 'node:fs';

const md = readFileSync(new URL('./skill/SKILL.md', import.meta.url), 'utf8');
const re = /^\|\s*([^|`]+?)\s*\|\s*`(\?src=[A-Za-z0-9_-]+)`\s*\|/gm;
const linhas = [...md.matchAll(re)].map((m) => [m[1].trim(), m[2]]);

if (linhas.length === 0) {
  console.error('Nenhum vendedor encontrado na tabela do SKILL.md.');
  process.exit(1);
}

const corpo = linhas.map(([nome, sufixo]) => `  { nome: ${JSON.stringify(nome)}, sufixo: ${JSON.stringify(sufixo)} },`).join('\n');
writeFileSync(
  new URL('../src/lib/vendedores.generated.ts', import.meta.url),
  `// GERADO por links-guru/gerar-vendedores.mjs a partir de links-guru/skill/SKILL.md. Não edite.\nexport const VENDEDORES: { nome: string; sufixo: string }[] = [\n${corpo}\n];\n`
);
console.log(`vendedores.generated.ts: ${linhas.length} vendedores`);
