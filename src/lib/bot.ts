import { createSlackAdapter } from "@chat-adapter/slack";
import { createRedisState } from "@chat-adapter/state-redis";
import { connectSlackAdapter } from "@vercel/connect/chat";
import { Chat } from "chat";
import { config } from "./config";
import { handleDirectMessage } from "./links-handler";

const adapters = {
  slack: createSlackAdapter({
    ...connectSlackAdapter(config.slackConnector),
  }),
};

/**
 * Bot de links de pagamento. Atende só em mensagem direta (DM): o código 2FA
 * da Guru nunca pode aparecer em canal.
 */
export const bot = new Chat<typeof adapters>({
  adapters,
  concurrency: "concurrent",
  state: createRedisState({ url: config.redisUrl }),
  userName: config.botUsername,
});

bot.onDirectMessage(async (thread, message) => {
  await handleDirectMessage(thread, message, bot.getState());
});

// Em canal: não atende. Só orienta a falar no privado.
bot.onNewMention(async (thread) => {
  await thread.post("Me chame no privado (mensagem direta) para pedir links.");
});
