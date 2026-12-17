import { config } from "./config";
import {
  type BotThread,
  createManagedSession,
  enqueueTurn,
  ownedSession,
  runTurn,
} from "./managed-agents";
import { getSlackClient } from "./slack-client";

// Types
export interface StateStore {
  delete: (key: string) => Promise<void>;
  get: <T = unknown>(key: string) => Promise<T | null>;
  set: <T = unknown>(key: string, value: T, ttlMs?: number) => Promise<void>;
}

export interface DirectThread extends BotThread {
  startTyping: (status?: string) => Promise<void>;
}

export interface DirectMessage {
  author: {
    fullName?: string;
    isBot?: boolean | "unknown";
    isMe?: boolean;
    userId: string;
    userName?: string;
  };
  text: string;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h sem falar = conversa nova
const MAX_TEXT = 4000;
const NOT_ALLOWED =
  "Você ainda não está liberado para pedir links por aqui. Fale com o responsável.";

const sessionKey = (userId: string) => `links:session:${userId}`;

function displayName(author: DirectMessage["author"]): string {
  const raw = (author.fullName || author.userName || "")
    .replace(/[\r\n[\]]/g, " ")
    .trim();
  return raw || "Vendedor";
}

/**
 * Atende uma DM de vendedor: uma sessão do agente por pessoa (guardada no Redis),
 * mensagem prefixada com `[de: Nome]`.
 */
export async function handleDirectMessage(
  thread: DirectThread,
  message: DirectMessage,
  store: StateStore
): Promise<void> {
  if (message.author.isMe || message.author.isBot === true) {
    return;
  }
  const text = message.text.trim();
  if (!text) {
    return;
  }
  const userId = message.author.userId;
  if (
    config.allowedUserIds.length > 0 &&
    !config.allowedUserIds.includes(userId)
  ) {
    await thread.post(NOT_ALLOWED);
    return;
  }
  if (text.length > MAX_TEXT) {
    await thread.post(
      "Mensagem longa demais. Mande só o pedido, em poucas linhas."
    );
    return;
  }

  await thread.startTyping().catch(() => undefined);

  await enqueueTurn(`user:${userId}`, async () => {
    try {
      let sessionId = await store.get<string>(sessionKey(userId));
      if (sessionId && !(await ownedSession(sessionId))) {
        sessionId = null;
      }
      if (!sessionId) {
        sessionId = await createManagedSession({
          slackUserId: userId,
          title: `Links Guru - ${displayName(message.author)}`,
        });
      }
      await store.set(sessionKey(userId), sessionId, SESSION_TTL_MS);

      const outcome = await runTurn(
        thread,
        sessionId,
        `[de: ${displayName(message.author)}]\n${text}`,
        getSlackClient
      );
      if (outcome.broken) {
        await store.delete(sessionKey(userId));
      } else {
        await store.set(sessionKey(userId), sessionId, SESSION_TTL_MS);
      }
    } catch (error) {
      console.error(
        `[links] erro no atendimento (${error instanceof Error ? error.name : "unknown"})`
      );
      await thread
        .post("Tive um problema ao processar. Mande o pedido de novo.")
        .catch(() => undefined);
    }
  });
}
