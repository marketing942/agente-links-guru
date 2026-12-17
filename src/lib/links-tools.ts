import { VENDEDORES } from "./vendedores.generated";

// Types
export type ToolResult = { ok: boolean; [key: string]: unknown };

export interface SlackLike {
  chat: {
    postMessage: (args: {
      channel: string;
      text: string;
      unfurl_links?: boolean;
    }) => Promise<{ ts?: string }>;
    getPermalink: (args: {
      channel: string;
      message_ts: string;
    }) => Promise<{ permalink?: string }>;
  };
  conversations: {
    list: (args: {
      cursor?: string;
      exclude_archived?: boolean;
      limit?: number;
      types?: string;
    }) => Promise<{
      channels?: { id?: string; is_private?: boolean; name?: string }[];
      response_metadata?: { next_cursor?: string };
    }>;
    open: (args: { users: string }) => Promise<{ channel?: { id?: string } }>;
  };
  users: {
    list: (args: { cursor?: string; limit?: number }) => Promise<{
      members?: {
        deleted?: boolean;
        id?: string;
        is_bot?: boolean;
        name?: string;
        profile?: { display_name?: string; real_name?: string };
      }[];
      response_metadata?: { next_cursor?: string };
    }>;
  };
}

const CHECKOUT_SUFFIX = process.env.CHECKOUT_HOST_SUFFIX || ".cppem.com.br";
const GENERICOS = new Set([
  "generico",
  "generico (site)",
  "site",
  "sem codigo",
]);
const MAX_TEXTO = 3000;
const MAX_RESULTADOS = 8;

export function norm(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Monta o link final: checkout_url da oferta + código do vendedor da venda.
 */
export function montarLink(
  checkoutUrl: string,
  vendedor: string,
  vendedores = VENDEDORES
): ToolResult {
  let url: URL;
  try {
    url = new URL(checkoutUrl);
  } catch {
    return { erro: "checkout_url inválida.", ok: false };
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(CHECKOUT_SUFFIX)) {
    return {
      erro: `checkout_url fora do domínio esperado (*${CHECKOUT_SUFFIX}).`,
      ok: false,
    };
  }
  url.search = "";
  url.hash = "";
  const base = url.toString();

  const chave = norm(vendedor);
  if (GENERICOS.has(chave)) {
    return { link: base, ok: true, vendedor: "genérico (site)" };
  }
  const achado = vendedores.find((v) => norm(v.nome) === chave);
  if (!achado) {
    return {
      erro: `Vendedor "${vendedor}" não está na lista. Pergunte de novo. Opções: ${vendedores.map((v) => v.nome).join(", ")} ou genérico.`,
      ok: false,
    };
  }
  return { link: base + achado.sufixo, ok: true, vendedor: achado.nome };
}

async function acharPessoas(slack: SlackLike, q: string) {
  const achados: { id: string; nome: string }[] = [];
  let cursor: string | undefined;
  do {
    // biome-ignore lint/performance/noAwaitInLoops: paginação sequencial da API do Slack.
    const r = await slack.users.list({ cursor, limit: 200 });
    for (const u of r.members ?? []) {
      if (u.deleted || u.is_bot || !u.id || u.id === "USLACKBOT") {
        continue;
      }
      const nomes = [u.profile?.real_name, u.profile?.display_name, u.name];
      if (nomes.some((n) => n && norm(n).includes(q))) {
        achados.push({
          id: u.id,
          nome: u.profile?.real_name || u.name || u.id,
        });
      }
    }
    cursor = r.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return achados;
}

async function acharCanais(slack: SlackLike, q: string) {
  const achados: { id: string; nome: string }[] = [];
  let cursor: string | undefined;
  do {
    // biome-ignore lint/performance/noAwaitInLoops: paginação sequencial da API do Slack.
    const r = await slack.conversations.list({
      cursor,
      exclude_archived: true,
      limit: 200,
      types: "public_channel,private_channel",
    });
    for (const c of r.channels ?? []) {
      if (c.id && c.name && norm(c.name).includes(q)) {
        achados.push({ id: c.id, nome: `#${c.name}` });
      }
    }
    cursor = r.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return achados;
}

/**
 * Envia a mensagem para uma pessoa (DM) ou canal, achados pelo nome.
 * Se houver mais de um com o nome, devolve a lista para o agente perguntar.
 */
export async function enviarSlack(
  slack: SlackLike,
  input: { nome?: unknown; texto?: unknown; tipo?: unknown }
): Promise<ToolResult> {
  const tipo = input.tipo;
  const nome = typeof input.nome === "string" ? input.nome : "";
  const texto = typeof input.texto === "string" ? input.texto : "";
  if (tipo !== "pessoa" && tipo !== "canal") {
    return { erro: 'tipo deve ser "pessoa" ou "canal".', ok: false };
  }
  const q = norm(nome.replace(/^[#@]/, ""));
  if (!q) {
    return { erro: "Informe o nome do destino.", ok: false };
  }
  if (!texto || texto.length > MAX_TEXTO) {
    return { erro: "Texto vazio ou longo demais.", ok: false };
  }

  try {
    const achados =
      tipo === "pessoa"
        ? await acharPessoas(slack, q)
        : await acharCanais(slack, q);
    if (achados.length === 0) {
      return {
        erro: `Nenhum(a) ${tipo} encontrado(a) com "${nome}".`,
        ok: false,
      };
    }
    const exato = achados.filter((a) => norm(a.nome.replace(/^#/, "")) === q);
    const escolha = exato.length === 1 ? exato : achados;
    if (escolha.length > 1) {
      return {
        aviso: "Mais de um resultado. Pergunte qual e não envie ainda.",
        ok: false,
        opcoes: escolha.slice(0, MAX_RESULTADOS).map((a) => a.nome),
      };
    }

    const destino = escolha[0];
    let canal = destino.id;
    if (tipo === "pessoa") {
      const dm = await slack.conversations.open({ users: destino.id });
      if (!dm.channel?.id) {
        return { erro: "Não consegui abrir a conversa.", ok: false };
      }
      canal = dm.channel.id;
    }
    const msg = await slack.chat.postMessage({
      channel: canal,
      text: texto,
      unfurl_links: false,
    });
    const permalink = msg.ts
      ? (
          await slack.chat
            .getPermalink({ channel: canal, message_ts: msg.ts })
            .catch(() => undefined)
        )?.permalink
      : undefined;
    return { destino: destino.nome, ok: true, permalink };
  } catch (error) {
    const codigo =
      (error as { data?: { error?: string } })?.data?.error ??
      "erro_desconhecido";
    const dica =
      codigo === "not_in_channel" || codigo === "channel_not_found"
        ? "O bot não está nesse canal. Não tente de novo: avise que é preciso adicionar o bot ao canal."
        : codigo === "missing_scope"
          ? "O app do Slack não tem permissão para isso. Avise o responsável."
          : undefined;
    return { dica, erro: codigo, ok: false };
  }
}

/**
 * Executa uma ferramenta própria chamada pelo agente.
 */
export async function runCustomTool(
  name: string,
  input: Record<string, unknown>,
  getSlack: () => Promise<SlackLike>
): Promise<ToolResult> {
  if (name === "montar_link") {
    return montarLink(
      String(input.checkout_url ?? ""),
      String(input.vendedor ?? "")
    );
  }
  if (name === "enviar_slack") {
    return enviarSlack(await getSlack(), input);
  }
  return { erro: "ferramenta desconhecida", ok: false };
}
