import { WebClient } from "@slack/web-api";
import { getToken } from "@vercel/connect";
import { config } from "./config";
import type { SlackLike } from "./links-tools";

/**
 * Cliente da API do Slack com o token do app gerenciado pela Vercel Connect.
 */
export async function getSlackClient(): Promise<SlackLike> {
  const token = await getToken(config.slackConnector, {
    subject: { type: "app" },
  });
  return new WebClient(token) as unknown as SlackLike;
}
