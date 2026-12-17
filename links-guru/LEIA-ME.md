# Colocar o bot dos links no ar

Você já fez a parte 1 (instalador do agente). Os três IDs ficam em `ids.json` ou estão no chat. Falta só publicar o bot na Vercel (conta grátis serve para começar).

Precisa de Node 24+ no Mac (`node -v`). Faça tudo no Terminal, dentro desta pasta.

## 1. Instalar e entrar na Vercel
```
npm i -g pnpm vercel
pnpm install
vercel login
vercel link
```
`vercel link`: crie um projeto novo, nome `bot-links-guru`.

## 2. Slack (Vercel Connect)
```
vercel connect create slack --name links-guru --triggers
vercel connect attach slack/links-guru --project bot-links-guru --environment production --triggers --trigger-path /api/webhooks/slack
```
O primeiro comando abre o navegador para instalar o app no seu Slack. O nome do conector fica `slack/links-guru`.
Permissões que o app precisa (se aparecer a opção de escolher): `chat:write`, `im:write`, `im:history`, `users:read`, `channels:read`, `groups:read`. Se o bot responder `missing_scope` ao enviar, falta alguma delas.

## 3. Redis
```
vercel integration add upstash/upstash-kv
```

## 4. Variáveis
Rode um por um (o primeiro pede a chave da Anthropic, digite ou cole quando pedir):
```
vercel env add ANTHROPIC_API_KEY production
printf '%s' 'agent_015hByoe4oe3kn5vaLiRAFU5' | vercel env add CLAUDE_AGENT_ID production
printf '%s' 'env_012daTPDNTksE1tHrZGx7ANZ' | vercel env add CLAUDE_ENVIRONMENT_ID production
printf '%s' 'vlt_011Ci7uW8zspkPnMJoUSPURG' | vercel env add GURU_VAULT_ID production
printf '%s' 'slack/links-guru' | vercel env add SLACK_CONNECTOR production
```
`REDIS_URL` a Vercel já cria no passo 3 (confira com `vercel env ls`).
Opcional: `ALLOWED_SLACK_USER_IDS` com os IDs dos vendedores liberados (vazio = qualquer pessoa do Slack que mandar DM).

## 5. Publicar
```
vercel deploy --prod
```

## 6. Testar (só você)
Abra uma DM com o app no Slack e peça um link de valor baixo, para você mesmo. Passe o código 2FA quando ele pedir. Depois desative a oferta de teste na Guru. Só então avise os vendedores.

## Regras que o bot segue
- Só atende em DM (o código 2FA nunca aparece em canal). No canal ele só responde "me chame no privado".
- O código 2FA nunca é repetido nem enviado no Slack.
- Só cria oferta e link. Não faz reembolso, cancelamento, cupom nem produto.
- Código de vendedor vem só da tabela em `skill/SKILL.md`. Nome fora da tabela: ele pergunta de novo.
- Ele age como a conta Guru que fez o login no instalador.
