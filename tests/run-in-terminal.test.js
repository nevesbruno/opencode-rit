const Module = require("module");
const assert = require("assert");

const writes = [];
const toasts = [];
const copied = [];
const actions = [];
const state = {
  routed: { id: "s9", directory: "/tmp/workspace" },
  session: { id: "s1", directory: "/tmp/workspace" },
  ids: [],
  attach: {},
  title: "zsh",
  onOpen: null,
  selectThrows: false,
  store: { ptyId: "" },
  attachThrows: false,
};

const fakePlugin = { defineWindow: (fn) => fn };

const makePty = (id) => ({
  Id: id,
  Running: () => true,
  Write: (text) => {
    writes.push(text);
  },
});

const ctx = {
  GetService: (name) => {
    if (name === "Terminal") {
      return {
        Attach: (id) => {
          if (state.attachThrows) throw new Error("attach explodiu");
          return state.attach[id] || null;
        },
        OpenAsync: async () => {
          if (state.onOpen) state.onOpen();
          return { placement: "side" };
        },
        Select: () => {
          if (state.selectThrows) throw new Error("aba não está aberta");
        },
      };
    }
    if (name === "Server") {
      return {
        RequestAsync: async (method, path) => {
          assert.strictEqual(method, "GET");
          return { ok: true, status: 200, json: { data: state.ids.map((id) => ({ id })) } };
        },
      };
    }
    if (name === "Store") {
      return {
        Value: () => ({
          Get: () => state.store,
          Set: (value) => {
            state.store = value;
          },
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
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") return fakePlugin;
  return originalLoad.apply(this, arguments);
};
require(require("path").join(__dirname, "..", "init.js"))(ctx);
Module._load = originalLoad;

const action = actions[0];
assert.ok(action, "ação registrada");

async function main() {
  // 1: primeiro clique abre aba, salva id, handshake, clear e escreve
  state.ids = [];
  state.onOpen = () => state.ids.push("t1");
  state.attach = { t1: makePty("t1") };
  await action.run({ code: "echo oi", language: "bash", sessionId: "s1" });
  assert.deepStrictEqual(state.store, { ptyId: "t1" });
  assert.deepStrictEqual(writes, ["clear\n", "echo oi\n"]);

  // 2: segundo clique traz a aba à frente e reusa sem clear
  state.title = "zsh";
  state.onOpen = null;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  assert.deepStrictEqual(writes, ["clear\n", "echo oi\n", "pwd\n"]);
  assert.deepStrictEqual(state.store, { ptyId: "t1" });

  // 3: aba fechada (Select falha) abre outra e atualiza o store
  state.selectThrows = true;
  state.onOpen = () => state.ids.push("t2");
  state.attach = { t2: makePty("t2") };
  await action.run({ code: "ls", language: "bash", sessionId: "s1" });
  assert.deepStrictEqual(state.store, { ptyId: "t2" });
  assert.deepStrictEqual(writes.slice(-2), ["clear\n", "ls\n"]);

  // 4: nenhuma aba aparece, mostra erro sem rodar em shell escondido
  state.selectThrows = false;
  state.ids = [];
  state.onOpen = null;
  toasts.length = 0;
  await action.run({ code: "whoami", language: "bash", sessionId: "s1" });
  assert.strictEqual(toasts.length, 1);
  assert.strictEqual(toasts[0].title, "Terminal não abriu");

  // 5: sem sessão avisa
  toasts.length = 0;
  state.routed = null;
  state.session = null;
  await action.run({ code: "pwd", language: "bash" });
  assert.strictEqual(toasts[0].title, "Sem sessão no bloco");

  // 6: exceção vira toast com stack
  toasts.length = 0;
  copied.length = 0;
  state.session = { id: "s1", directory: "/tmp/workspace" };
  state.routed = { id: "s9" };
  state.ids = ["t9"];
  state.store = { ptyId: "t9" };
  state.attachThrows = true;
  await action.run({ code: "pwd", language: "bash", sessionId: "s1" });
  assert.ok(toasts[0].description.indexOf("attach explodiu") >= 0);
  toasts[0].actions[0].run();
  assert.ok(copied[0].indexOf("attach explodiu") >= 0);

  console.log("OK: 6 casos (abre e persiste, reusa com Select, aba fechada recria, sem aba mostra erro, sem sessão, exceção com trace)");
}

main().catch((error) => {
  console.error("FALHOU:", error);
  process.exit(1);
});
