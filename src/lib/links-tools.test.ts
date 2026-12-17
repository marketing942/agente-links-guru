import assert from "node:assert/strict";
import { test } from "node:test";
import { enviarSlack, montarLink, type SlackLike } from "./links-tools";

const VEND = [
  { nome: "Luana", sufixo: "?src=v-fw5k" },
  { nome: "Lilliane", sufixo: "?src=v-4t27" },
];
const URL_OK = "https://pay.cppem.com.br/pay/matricula?utm=x";

test("montarLink acrescenta o código do vendedor e remove query antiga", () => {
  const r = montarLink(URL_OK, "luana", VEND);
  assert.equal(r.ok, true);
  assert.equal(r.link, "https://pay.cppem.com.br/pay/matricula?src=v-fw5k");
});

test("montarLink genérico não leva código", () => {
  const r = montarLink(URL_OK, "Genérico (site)", VEND);
  assert.equal(r.ok, true);
  assert.equal(r.link, "https://pay.cppem.com.br/pay/matricula");
});

test("montarLink não inventa código e rejeita domínio estranho", () => {
  assert.equal(montarLink(URL_OK, "Fulano", VEND).ok, false);
  assert.equal(montarLink("https://evil.com/pay/x", "Luana", VEND).ok, false);
  assert.equal(
    montarLink("http://pay.cppem.com.br/pay/x", "Luana", VEND).ok,
    false
  );
  assert.equal(montarLink("nao-e-url", "Luana", VEND).ok, false);
});

function fakeSlack(opts: { notInChannel?: boolean } = {}) {
  const posted: { channel: string; text: string }[] = [];
  const slack: SlackLike = {
    chat: {
      getPermalink: async () => ({ permalink: "https://slack/p1" }),
      postMessage: async (a) => {
        if (opts.notInChannel) {
          throw Object.assign(new Error("x"), {
            data: { error: "not_in_channel" },
          });
        }
        posted.push({ channel: a.channel, text: a.text });
        return { ts: "1.1" };
      },
    },
    conversations: {
      list: async () => ({
        channels: [
          { id: "C1AAAAAAA", name: "comercial" },
          { id: "C2BBBBBBB", name: "comercial-sp" },
        ],
      }),
      open: async ({ users }) => ({ channel: { id: `D-${users}` } }),
    },
    users: {
      list: async () => ({
        members: [
          {
            id: "U1AAAAAAA",
            name: "luana",
            profile: { real_name: "Luana Silva" },
          },
          {
            id: "U2BBBBBBB",
            name: "luana2",
            profile: { real_name: "Luana Souza" },
          },
          { id: "U3CCCCCCC", name: "pablo", profile: { real_name: "Pablo" } },
          {
            deleted: true,
            id: "U4DDDDDDD",
            name: "pablo-old",
            profile: { real_name: "Pablo Antigo" },
          },
        ],
      }),
    },
  };
  return { posted, slack };
}

test("enviarSlack envia DM para pessoa única", async () => {
  const { slack, posted } = fakeSlack();
  const r = await enviarSlack(slack, {
    nome: "Pablo",
    texto: "oi",
    tipo: "pessoa",
  });
  assert.equal(r.ok, true);
  assert.equal(posted[0].channel, "D-U3CCCCCCC");
});

test("enviarSlack com nome ambíguo devolve opções e não envia", async () => {
  const { slack, posted } = fakeSlack();
  const r = await enviarSlack(slack, {
    nome: "Luana",
    texto: "oi",
    tipo: "pessoa",
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.opcoes, ["Luana Silva", "Luana Souza"]);
  assert.equal(posted.length, 0);
});

test("enviarSlack canal com nome exato escolhe o certo", async () => {
  const { slack, posted } = fakeSlack();
  const r = await enviarSlack(slack, {
    nome: "#comercial",
    texto: "link",
    tipo: "canal",
  });
  assert.equal(r.ok, true);
  assert.equal(posted[0].channel, "C1AAAAAAA");
});

test("enviarSlack not_in_channel devolve dica para não tentar de novo", async () => {
  const { slack } = fakeSlack({ notInChannel: true });
  const r = await enviarSlack(slack, {
    nome: "comercial",
    texto: "x",
    tipo: "canal",
  });
  assert.equal(r.ok, false);
  assert.equal(r.erro, "not_in_channel");
  assert.match(String(r.dica), /Não tente de novo/);
});

test("enviarSlack valida entrada", async () => {
  const { slack } = fakeSlack();
  assert.equal(
    (await enviarSlack(slack, { nome: "x", texto: "", tipo: "pessoa" })).ok,
    false
  );
  assert.equal(
    (await enviarSlack(slack, { nome: "x", texto: "a", tipo: "grupo" })).ok,
    false
  );
});
