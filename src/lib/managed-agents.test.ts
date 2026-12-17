import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

// Servidor falso da Anthropic: simula um turno com uma ferramenta própria.
const sentToServer: any[] = [];
let sse: ServerResponse | undefined;
const emit = (e: { type: string; [k: string]: unknown }) =>
  sse?.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);

const server = createServer((req, res) => {
  const path = (req.url ?? "").split("?")[0];
  if (
    req.method === "GET" &&
    path === "/v1/sessions/ses_test123/events/stream"
  ) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse = res;
    res.flushHeaders();
    return;
  }
  if (req.method === "GET" && path === "/v1/sessions/ses_test123") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        agent: { id: "agent_x" },
        archived_at: null,
        id: "ses_test123",
        status: "idle",
      })
    );
    return;
  }
  if (req.method === "POST" && path === "/v1/sessions/ses_test123/events") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      sentToServer.push(...parsed.events);
      const first = parsed.events[0];
      res.writeHead(200, { "content-type": "application/json" });
      if (first.type === "user.message") {
        res.end(
          JSON.stringify({ data: [{ id: "evt_u1", type: "user.message" }] })
        );
        setTimeout(() => {
          emit({ id: "evt_u1", type: "user.message" });
          emit({
            id: "tool1",
            input: {
              checkout_url: "https://pay.cppem.com.br/pay/x",
              vendedor: "Luana",
            },
            name: "montar_link",
            processed_at: "t",
            type: "agent.custom_tool_use",
          });
          emit({
            stop_reason: { event_ids: ["tool1"], type: "requires_action" },
            type: "session.status_idle",
          });
        }, 20);
      } else {
        res.end(JSON.stringify({ data: [] }));
        setTimeout(() => {
          emit({
            content: [{ text: "Link pronto", type: "text" }],
            id: "m1",
            type: "agent.message",
          });
          emit({
            stop_reason: { type: "end_turn" },
            type: "session.status_idle",
          });
        }, 20);
      }
    });
    return;
  }
  res.writeHead(404);
  res.end("{}");
});

test("runTurn responde a ferramenta própria e termina o turno", async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: "sk-ant-test",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    CLAUDE_AGENT_ID: "agent_x",
    CLAUDE_ENVIRONMENT_ID: "env_x",
    GURU_VAULT_ID: "vlt_x",
    REDIS_URL: "redis://x",
    SLACK_CONNECTOR: "slack-x",
  });
  const { runTurn } = await import("./managed-agents");

  const posts: string[] = [];
  const out = await runTurn(
    { id: "d1", post: async (m) => void posts.push(String(m)) },
    "ses_test123",
    "[de: Ana]\nlink",
    async () => {
      throw new Error("slack não deveria ser usado em montar_link");
    }
  );

  assert.deepEqual(out, { broken: false });
  assert.deepEqual(posts, ["Link pronto"]);
  const result = sentToServer.find((e) => e.type === "user.custom_tool_result");
  assert.equal(result.custom_tool_use_id, "tool1");
  assert.equal(result.is_error, false);
  assert.match(result.content[0].text, /src=v-fw5k/);
  sse?.end();
  server.close();
});
