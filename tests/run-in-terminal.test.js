const Module = require("module");
const assert = require("assert");

const toasts = [];
const copied = [];
const actions = [];
const blocks = [];
const panels = [];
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
};

const fakePlugin = { defineWindow: (fn) => fn };
const fakeUi = {
  Code: (props) => ({ kind: "code", props }),
  text: (text, options) => ({ kind: "text", text, options }),
  col: (props, children) => ({ kind: "col", props, children }),
  button: (props) => ({ kind: "button", props }),
};

const pty = {
  Id: "t1",
  Running: () => true,
  Write: (text) => written.push(text),
};

const serviceCalls = [];
const ctx = {
  GetService: (name) => {
    serviceCalls.push(name);
    if (name === "Terminal") {
      return {
        Attach: () => pty,
        OpenAsync: async () => ({}),
        Select: (sessionId, id, focus) => selected.push({ sessionId, id, focus }),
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
  AddPanel: (spec) => panels.push(spec),
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") return fakePlugin;
  if (request === "@opencode/ui") return fakeUi;
  return originalLoad.apply(this, arguments);
};
require("/home/bruno/lab/opencode-rit/init.js")(ctx);
Module._load = originalLoad;

assert.deepStrictEqual(serviceCalls, [], "setup não resolve serviços");
const action = actions[0];
const block = blocks[0];
const panel = panels[0];
assert.ok(action, "ação registrada");
assert.ok(block, "renderer registrado");
assert.ok(panel, "painel registrado");

const view = { Memo: (key, version, render) => render() };
const flat = (node) => {
  if (!node || typeof node !== "object") return [];
  return [node].concat(...(node.children || []).map(flat));
};

async function main() {
  // 1: roda e captura a saída entre os marcadores
  state.snaps = [
    "prompt\n",
    "prompt\n__RUN_START__\nhello mundo\n__RUN_DONE__0\n",
  ];
  state.snapIndex = 0;
  await action.run({ code: "echo hello mundo", language: "bash", sessionId: "s1" });
  const outputs = state.store.outputs;
  const key = Object.keys(outputs)[0];
  assert.ok(key, "saída registrada");
  assert.strictEqual(outputs[key].text, "hello mundo");
  assert.strictEqual(outputs[key].exit, 0);
  assert.ok(written.some((text) => text.indexOf("__RUN_START__") >= 0));
  assert.ok(written.some((text) => text.indexOf("__RUN_DONE__") >= 0));

  // 2: renderer mostra a saída e o botão de terminal
  const tree = block.render(view, { code: "echo hello mundo", language: "bash", sessionId: "s1" });
  assert.ok(tree, "renderer devolve UI");
  const nodes = flat(tree);
  assert.ok(nodes.some((n) => n.kind === "text" && n.text === "hello mundo"));
  const button = nodes.find((n) => n.kind === "button");
  assert.ok(button, "botão de terminal");
  button.props.onPress();
  assert.deepStrictEqual(selected[0], { sessionId: "s1", id: "t1", focus: true });

  // 2b: sem sessionId, ação e render usam a sessão roteada
  await action.run({ code: "echo routed", language: "bash" });
  assert.ok(block.render(view, { code: "echo routed", language: "bash" }), "render acha a saída pela sessão roteada");

  // 3: bloco sem saída mantém o render padrão
  assert.strictEqual(block.render(view, { code: "ls", language: "bash", sessionId: "s1" }), null);

  // 4: saída parada marca espera, avisa com ação e segue acompanhando até terminar
  const waitText = "prompt\nDigite o valor:";
  state.snaps = Array(8).fill(waitText).concat([
    "prompt\n__RUN_START__\nDigitado: abc\n__RUN_DONE__0\n",
  ]);
  state.snapIndex = 0;
  toasts.length = 0;
  await action.run({ code: "read -r valor", language: "bash", sessionId: "s1" });
  assert.strictEqual(toasts[0].title, "O script está esperando entrada");
  assert.strictEqual(toasts[0].actions[0].label, "Abrir terminal");
  toasts[0].actions[0].run();
  assert.ok(selected.length >= 2);
  const followedKey = Object.keys(state.store.outputs).find(
    (k) => state.store.outputs[k].text === "Digitado: abc" && state.store.outputs[k].exit === 0
  );
  assert.ok(followedKey, "acompanhou até o fim");

  // 5: falha de snapshot não derruba a ação
  state.snaps = ["x"];
  state.snapIndex = 0;
  state.failSnapshot = true;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  state.failSnapshot = false;

  console.log("OK: 6 casos (captura entre marcadores, render com botão, sessão roteada no render, sem saída null, espera com toast, falha de snapshot)");
}

main().catch((error) => {
  console.error("FALHOU:", error);
  process.exit(1);
});
