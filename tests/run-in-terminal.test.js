const Module = require("module");
const assert = require("assert");

const toasts = [];
const copied = [];
const actions = [];
const blocks = [];
const selected = [];
const written = [];
const requests = [];
const state = {
  routed: { id: "s9", directory: "/home/bruno" },
  session: { id: "s1", directory: "/home/bruno" },
  ids: ["t1"],
  store: { ptyId: "t1", outputs: {} },
  version: 1,
  snaps: [],
  snapIndex: 0,
  failSnapshot: false,
  title: "zsh",
};

const fakePlugin = { defineWindow: (fn) => fn };
const fakeUi = {
  Code: (props) => ({ kind: "code", props }),
  text: (text, options) => ({ kind: "text", text, options }),
  col: (props, children) => ({ kind: "col", props, children }),
  button: (props) => ({ kind: "button", props }),
};

const ptys = {};
let attachMisses = 0;
const getPty = (id) => {
  if (!ptys[id]) {
    ptys[id] = {
      Id: id,
      Running: () => true,
      Title: () => state.title,
      Write: (text) => written.push(text),
    };
  }
  return ptys[id];
};

const ctx = {
  GetService: (name) => {
    if (name === "Terminal") {
      return {
        Attach: (id) => {
          if (id === "t2" && attachMisses > 0) {
            attachMisses--;
            return null;
          }
          return state.ids.indexOf(id) >= 0 ? getPty(id) : null;
        },
        Select: (sessionId, id, focus) => selected.push({ sessionId, id, focus }),
        OpenAsync: async () => {
          state.ids.push("t2");
          return { placement: "side" };
        },
      };
    }
    if (name === "Server") {
      return {
        RequestAsync: async (method, path) => {
          requests.push({ method, path });
          if (method === "GET" && path.indexOf("/terminal") >= 0) {
            return { ok: true, status: 200, json: { data: state.ids.map((id) => ({ id })) } };
          }
          if (method === "GET" && path.indexOf("/snapshot") >= 0) {
            if (state.failSnapshot) throw new Error("snapshot falhou");
            const text = state.snaps[Math.min(state.snapIndex, state.snaps.length - 1)];
            state.snapIndex++;
            return { ok: true, status: 200, json: { data: { text } } };
          }
          if (method === "POST" && path.indexOf("/terminal") >= 0) {
            state.ids.push("t2");
            return { ok: true, status: 200, json: { data: { id: "t2" } } };
          }
          return { ok: true, status: 204, json: {} };
        },
      };
    }
    if (name === "Store") {
      return {
        Value: () => ({
          Get: () => state.store,
          Set: (value) => {
            state.store = value;
            state.version++;
          },
          Version: () => state.version,
        }),
      };
    }
    if (name === "Toast") {
      return {
        Show: (spec) => toasts.push(spec),
        Info: (title, description) => toasts.push({ title, description }),
      };
    }
    if (name === "Sessions") return { Get: () => state.session, Routed: () => state.routed };
    if (name === "System") return { CopyText: (text) => copied.push(text) };
    throw new Error("serviço desconhecido: " + name);
  },
  AddCodeBlockAction: (spec) => actions.push(spec),
  AddCodeBlock: (spec) => blocks.push(spec),
  AddPanel: () => {},
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") return fakePlugin;
  if (request === "@opencode/ui") return fakeUi;
  return originalLoad.apply(this, arguments);
};
require("/home/bruno/lab/opencode-rit/init.js")(ctx);
Module._load = originalLoad;

const action = actions[0];
const block = blocks[0];
assert.ok(action, "ação registrada");
assert.ok(block, "renderer registrado");

const view = { Memo: (key, version, render) => render() };
const flat = (node) => {
  if (!node || typeof node !== "object") return [];
  return [node].concat(...(node.children || []).map(flat));
};

async function main() {
  // 1: pty salvo existente roda sem abrir aba
  state.snaps = ["prompt\n__RUN_START__\nhello mundo\n__RUN_DONE__0\n"];
  state.snapIndex = 0;
  await action.run({ code: "echo hello mundo", language: "bash", sessionId: "s1" });
  assert.ok(!requests.some((r) => r.method === "POST"), "não cria terminal");
  assert.deepStrictEqual(selected, [], "não abre o terminal lateral");
  const key = Object.keys(state.store.outputs).find((k) => state.store.outputs[k].text === "hello mundo");
  assert.ok(key, "saída capturada");
  assert.strictEqual(state.store.outputs[key].exit, 0);

  // 2: renderer mostra a saída e o botão abre o terminal
  const tree = block.render(view, { code: "echo hello mundo", language: "bash", sessionId: "s1" });
  assert.ok(tree, "renderer devolve UI");
  const nodes = flat(tree);
  assert.ok(nodes.some((n) => n.kind === "text" && n.text === "hello mundo"));
  nodes.find((n) => n.kind === "button").props.onPress();
  assert.deepStrictEqual(selected[0], { sessionId: "s1", id: "t1", focus: true });

  // 3: bloco sem saída mantém o render padrão
  assert.strictEqual(block.render(view, { code: "ls", language: "bash", sessionId: "s1" }), null);

  // 4: sem pty salvo, cria pelo POST sem abrir aba
  state.ids = [];
  state.store = { ptyId: "", outputs: state.store.outputs };
  state.snaps = ["__RUN_START__\nnovo\n__RUN_DONE__2\n"];
  state.snapIndex = 0;
  await action.run({ code: "exit 2", language: "bash", sessionId: "s1" });
  assert.ok(state.ids.indexOf("t2") >= 0, "OpenAsync abriu a aba");
  assert.strictEqual(state.store.ptyId, "t2");
  assert.deepStrictEqual(selected, [{ sessionId: "s1", id: "t1", focus: true }]);

  // 5: espera avisa e acompanha até terminar, com botão sob demanda
  const waitText = "prompt\nDigite o valor:";
  state.snaps = Array(8).fill(waitText).concat(["prompt\n__RUN_START__\nDigitado: abc\n__RUN_DONE__0\n"]);
  state.snapIndex = 0;
  toasts.length = 0;
  selected.length = 0;
  await action.run({ code: "read -r valor", language: "bash", sessionId: "s1" });
  assert.strictEqual(toasts[0].title, "O script está esperando entrada");
  assert.deepStrictEqual(selected, [], "espera não abre terminal sozinha");
  toasts[0].actions[0].run();
  assert.strictEqual(selected.length, 1);
  const followed = Object.keys(state.store.outputs).find(
    (k) => state.store.outputs[k].text === "Digitado: abc" && state.store.outputs[k].exit === 0
  );
  assert.ok(followed, "acompanhou até o fim");

  // 6: falha de snapshot não derruba a ação
  state.snaps = ["x"];
  state.snapIndex = 0;
  state.failSnapshot = true;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  state.failSnapshot = false;

  console.log("OK: 6 casos (pty salvo sem aba, render e botão, null sem saída, POST sem aba, espera sob demanda, falha de snapshot)");
}

main().catch((error) => {
  console.error("FALHOU:", error);
  process.exit(1);
});
