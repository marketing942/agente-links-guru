import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config";
import { debugCard, type TurnStats } from "./debug-card";
import { runCustomTool, type SlackLike, type ToolResult } from "./links-tools";

// Types
/**
 * Contrato mínimo de conversa (DM) usado pela ponte com o Managed Agents.
 */
export interface BotThread {
  id: string;
  post: (message: string | ReturnType<typeof debugCard>) => Promise<unknown>;
}

export interface CreateManagedSessionOptions {
  slackUserId: string;
  title: string;
}

export interface TurnOutcome {
  /** true quando a sessão ficou inutilizável e deve ser recriada. */
  broken: boolean;
}

type EventContent = { type: string; text?: string }[] | null | undefined;

interface TurnResult {
  broken: boolean;
  finished: boolean;
  replied: boolean;
}

export type SlackProvider = () => Promise<SlackLike>;

const client = new Anthropic({ apiKey: config.anthropicApiKey });
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;
const SESSION_ENDED =
  "Essa conversa expirou. Mande o pedido de novo que eu começo outra.";
const TITLE_MAX = 60;
const MAX_TOOL_RESULT = 4000;

class StreamDropped extends Error {
  constructor() {
    super("event stream ended before the turn completed");
  }
}

function errorLabel(error: unknown): string {
  if (error instanceof Anthropic.APIError) {
    return `${error.name}:${error.status}`;
  }
  return error instanceof Error ? error.name : "unknown";
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/**
 * Cria uma sessão nova do agente, já com o cofre da Guru anexado.
 */
export async function createManagedSession(
  options: CreateManagedSessionOptions
): Promise<string> {
  const session = await client.beta.sessions.create({
    agent: config.agentId,
    environment_id: config.environmentId,
    metadata: { slack_user_id: options.slackUserId },
    title: truncate(options.title, TITLE_MAX),
    vault_ids: [config.guruVaultId],
  });
  console.log(`[managed-agent] new session ${session.id}`);
  return session.id;
}

/**
 * Busca a sessão só se ela for deste agente e ainda estiver ativa.
 */
export async function ownedSession(sessionId: string) {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return null;
  }

  try {
    const session = await client.beta.sessions.retrieve(sessionId);
    if (session.agent.id !== config.agentId) {
      return null;
    }
    if (
      typeof session.archived_at === "string" ||
      session.status === "terminated"
    ) {
      return null;
    }
    return session;
  } catch (error) {
    if (
      error instanceof Anthropic.APIError &&
      (error.status === 400 || error.status === 404 || error.status === 410)
    ) {
      return null;
    }
    throw error;
  }
}

const queues = new Map<string, Promise<void>>();

/**
 * Serializa os turnos de uma mesma chave (aqui, o vendedor) neste processo.
 */
export function enqueueTurn(
  key: string,
  turn: () => Promise<void>
): Promise<void> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(turn);
  queues.set(key, next);
  next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(key) === next) {
        queues.delete(key);
      }
    });
  return next;
}

function rawTextOf(content: EventContent): string {
  return (content ?? [])
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("");
}

/**
 * Envia uma mensagem do vendedor para a sessão e posta as respostas na DM.
 */
export async function runTurn(
  thread: BotThread,
  sessionId: string,
  text: string,
  getSlack: SlackProvider
): Promise<TurnOutcome> {
  try {
    const session = await ownedSession(sessionId);
    if (!session) {
      await thread.post(SESSION_ENDED);
      return { broken: true };
    }

    const stats = createTurnStats(sessionId);
    const startedAt = Date.now();
    const result = await streamTurn(thread, sessionId, text, stats, getSlack);
    stats.seconds += Math.round((Date.now() - startedAt) / 1000);

    await postTurnDiagnostics(thread, stats, result);
    return { broken: result.broken };
  } catch (error) {
    await reportTurnFailure(thread, sessionId, error);
    return { broken: false };
  }
}

function createTurnStats(sessionId: string): TurnStats {
  return {
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    fetches: 0,
    inputTokens: 0,
    modelRequests: 0,
    outputTokens: 0,
    searches: 0,
    seconds: 0,
    sessionId,
  };
}

async function postTurnDiagnostics(
  thread: BotThread,
  stats: TurnStats,
  result: TurnResult
): Promise<void> {
  if (!(result.finished && result.replied && config.debugMode)) {
    return;
  }
  try {
    await thread.post(debugCard(stats));
  } catch (error) {
    console.warn(
      `[managed-agent] ${stats.sessionId} trailing post failed (${errorLabel(error)})`
    );
  }
}

async function reportTurnFailure(
  thread: BotThread,
  sessionId: string,
  error: unknown
): Promise<void> {
  // Nunca registrar o texto da conversa: pode conter o código 2FA.
  console.error(
    `[managed-agent] turn failed for ${sessionId} (${errorLabel(error)})`
  );
  const message =
    error instanceof StreamDropped
      ? "Perdi a conexão no meio do pedido. Antes de pedir de novo, confira se o link já foi criado na Guru."
      : "Tive um problema ao processar. Mande o pedido de novo.";
  await thread.post(message).catch(() => undefined);
}

/**
 * Executa uma ferramenta própria do agente e devolve o resultado como evento.
 */
async function answerCustomTool(
  sessionId: string,
  event: { id: string; input: Record<string, unknown>; name: string },
  getSlack: SlackProvider
): Promise<void> {
  console.log(`[managed-agent] ${sessionId} custom tool: ${event.name}`);
  let result: ToolResult;
  try {
    result = await runCustomTool(event.name, event.input, getSlack);
  } catch (error) {
    console.error(
      `[managed-agent] ${sessionId} custom tool ${event.name} crashed (${errorLabel(error)})`
    );
    result = { erro: "falha interna na ferramenta", ok: false };
  }
  await client.beta.sessions.events.send(sessionId, {
    events: [
      {
        content: [
          {
            text: truncate(JSON.stringify(result), MAX_TOOL_RESULT),
            type: "text",
          },
        ],
        custom_tool_use_id: event.id,
        is_error: result.ok === false,
        type: "user.custom_tool_result",
      },
    ],
  });
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: laço de eventos do Managed Agents.
async function streamTurn(
  thread: BotThread,
  sessionId: string,
  text: string,
  stats: TurnStats,
  getSlack: SlackProvider
): Promise<TurnResult> {
  const stream = await client.beta.sessions.events.stream(sessionId);

  let anchorId: string | undefined;
  try {
    const sent = await client.beta.sessions.events.send(sessionId, {
      events: [
        {
          content: [{ text, type: "text" }],
          type: "user.message",
        },
      ],
    });
    anchorId = sent.data?.find((event) => event.type === "user.message")?.id;
  } catch (error) {
    stream.controller.abort();
    throw error;
  }

  let anchored = anchorId === undefined;
  let replied = false;
  const answered = new Set<string>();

  try {
    for await (const event of stream) {
      if (!anchored) {
        if (event.type === "user.message") {
          if (event.id === anchorId) {
            anchored = true;
          }
          continue;
        }
        // Sobra de um pedido anterior que ficou pela metade: recriar a sessão.
        if (
          event.type === "session.status_idle" &&
          event.stop_reason?.type === "requires_action"
        ) {
          await thread.post(
            "Essa conversa ficou travada num pedido anterior. Mande o pedido de novo que eu começo outra."
          );
          return { broken: true, finished: false, replied };
        }
        if (
          event.type !== "session.status_terminated" &&
          event.type !== "session.deleted"
        ) {
          continue;
        }
      }

      switch (event.type) {
        case "agent.message": {
          const full = rawTextOf(event.content as EventContent);
          if (full.trim() !== "") {
            replied = true;
            await thread.post(full);
          }
          break;
        }
        case "agent.custom_tool_use": {
          await answerCustomTool(sessionId, event, getSlack);
          answered.add(event.id);
          break;
        }
        case "span.model_request_end": {
          const usage = event.model_usage;
          stats.modelRequests += 1;
          stats.inputTokens += usage.input_tokens;
          stats.outputTokens += usage.output_tokens;
          stats.cacheReadInputTokens += usage.cache_read_input_tokens;
          stats.cacheCreationInputTokens += usage.cache_creation_input_tokens;
          break;
        }
        case "agent.tool_use":
        case "agent.mcp_tool_use": {
          console.log(`[managed-agent] ${sessionId} tool: ${event.name}`);
          break;
        }
        case "session.error": {
          const { error } = event as { error?: { type?: string } };
          console.warn(
            `[managed-agent] ${sessionId} session error: ${error?.type ?? "unknown"}`
          );
          break;
        }
        case "session.status_idle": {
          const stop = event.stop_reason;
          if (!stop) {
            break;
          }
          if (stop.type === "end_turn") {
            return { broken: false, finished: true, replied };
          }
          if (stop.type === "requires_action") {
            const pendentes = stop.event_ids.filter((id) => !answered.has(id));
            if (pendentes.length === 0) {
              // Todas as ferramentas próprias já foram respondidas: o agente continua.
              break;
            }
            await thread.post(
              "O agente pediu uma aprovação que este bot não sabe tratar. Avise o responsável."
            );
            return { broken: true, finished: false, replied };
          }
          await thread.post(
            `O pedido parou antes de terminar (${stop.type}). Mande de novo.`
          );
          return { broken: false, finished: false, replied };
        }
        case "session.status_terminated":
        case "session.deleted":
          await thread.post(SESSION_ENDED);
          return { broken: true, finished: false, replied };
        default:
          break;
      }
    }
  } finally {
    stream.controller.abort();
  }

  throw new StreamDropped();
}
