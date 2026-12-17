# Bot de links de pagamento (Slack + Claude + Guru)

Vendedor manda DM para o bot no Slack, pede o link, o agente cria a oferta na Guru, pede o código 2FA no próprio chat, monta o link com o código do vendedor e envia onde o vendedor mandar.

Veja `links-guru/LEIA-ME.md` para colocar no ar.

- `links-guru/` instalador do agente (Guru + Claude) e a skill (`skill/SKILL.md`, com a tabela de vendedores).
- `src/lib/links-handler.ts` uma conversa (sessão) por vendedor, só em DM.
- `src/lib/managed-agents.ts` ponte com o Claude Managed Agents e as ferramentas `montar_link` e `enviar_slack`.
- `src/lib/links-tools.ts` as duas ferramentas.

Mudou a tabela de vendedores ou o texto da skill: edite `links-guru/skill/SKILL.md`, rode `npm run links:atualizar` (atualiza o agente) e faça o deploy de novo.

Testes: `pnpm test`.
