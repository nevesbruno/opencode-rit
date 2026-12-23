const Module = require("module");
const assert = require("assert");

const toasts = [];
const copied = [];
const actions = [];
const blocks = [];
const selected = [];
const created = [];
const state = {
  routed: { id: "s9", directory: "/home/bruno" },
  session: { id: "s1", directory: "/home/bruno" },
  store: { outputs: {} },
  version: 1,
  snaps: [],
  snapIndex: 0,
  snapCount: 0,
  exitCb: null,
  done: false,
  failCreate: false,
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
  Running: () => !state.done,
  Exited: { Connect: (cb) => { state.exitCb = cb; return { Close: () => {} }; } },
};

const ctx = {
  GetService: (name) => {
    if (name === "Terminal") {
      return {
        Create: (spec) => {
          if (state.failCreate) throw new Error("create falhou");
          created.push(spec);
          return pty;
        },
        Select: (sessionId, id, focus) => selected.push({ sessionId, id, focus }),
      };
    }
    if (name === "Server") {
      return {
        RequestAsync: async () => {
          if (state.failSnapshot) throw new Error("snapshot falhou");
          const text = state.snaps[Math.min(state.snapIndex, state.snaps.length - 1)];
          state.snapIndex++;
          state.snapCount++;
          if (state.snapCount === 2 && state.exitCb) state.exitCb(0);
          return { ok: true, status: 200, json: { data: { text } } };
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
  // 1: cria o pty já rodando o comando e captura a saída até o exit
  state.snaps = ["a", "ab", "abc"];
  state.snapIndex = 0;
  const snapFail = state.failSnapshot;
  const orig = state.snaps;
  await action.run({ code: "echo oi", language: "bash", sessionId: "s1" });
  const createdSpec = created[0];
  assert.ok(createdSpec, "Create chamado");
  assert.strictEqual(createdSpec.directory, "/home/bruno");
  assert.strictEqual(createdSpec.command, "/bin/bash");
  assert.deepStrictEqual(createdSpec.args, ["-lc", "echo oi"]);
  const key = Object.keys(state.store.outputs)[0];
  assert.ok(key, "saída registrada");
  assert.strictEqual(state.store.outputs[key].exit, 0, "exit capturado pelo sinal");

  // 2: render mostra saída e botão abre o terminal
  const tree = block.render(view, { code: "echo oi", language: "bash", sessionId: "s1" });
  assert.ok(tree, "renderer devolve UI");
  const nodes = flat(tree);
  assert.ok(nodes.some((n) => n.kind === "text" && n.text.indexOf("ab") >= 0));
  nodes.find((n) => n.kind === "button").props.onPress();
  assert.deepStrictEqual(selected[0], { sessionId: "s1", id: "t1", focus: true });

  // 3: espera avisa e não abre terminal sozinha
  selected.length = 0;
  toasts.length = 0;
  state.snaps = ["travado"];
  state.snapIndex = 0;
  await action.run({ code: "read -r x", language: "bash", sessionId: "s1" });
  const waitToast = toasts.find((t) => t.title === "O script está esperando entrada");
  assert.ok(waitToast, "toast de espera");
  assert.deepStrictEqual(selected, [], "não abriu terminal sozinho");
  waitToast.actions[0].run();
  assert.strictEqual(selected.length, 1);

  // 4: Create falhando vira toast com trace
  toasts.length = 0;
  copied.length = 0;
  state.failCreate = true;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  assert.strictEqual(toasts[0].title, "Terminal não abriu");
  toasts[0].actions[0].run();
  assert.ok(copied[0].indexOf("create falhou") >= 0);

  // 5: sem sessão avisa
  toasts.length = 0;
  state.routed = null;
  state.session = null;
  await action.run({ code: "pwd", language: "bash" });
  assert.strictEqual(toasts[0].title, "Sem sessão no bloco");

  // 6: falha de snapshot não derruba
  state.session = { id: "s1", directory: "/home/bruno" };
  state.routed = { id: "s9", directory: "/home/bruno" };
  state.failCreate = false;
  state.failSnapshot = true;
  toasts.length = 0;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  assert.strictEqual(toasts.length, 0, "sem toast de crash");

  console.log("OK: 6 casos (executa no pty e captura, render com botão, espera sob demanda, Create falhando, sem sessão, snapshot falhando)");
}

main().catch((error) => {
  console.error("FALHOU:", error);
  process.exit(1);
});
