const assert = require("node:assert");
const path = require("node:path");
const Module = require("node:module");

const realSetTimeout = global.setTimeout;
let now = 1_000_000;
Date.now = () => now;
global.setTimeout = (callback, ms) => realSetTimeout(() => { now += ms || 0; callback(); }, 0);

const ui = {
  text: (content, props) => ({ type: "text", content, props }),
  row: (props, children) => ({ type: "row", props, children }),
  col: (props, children) => ({ type: "col", props, children }),
  box: (props, children) => ({ type: "box", props, children }),
  frame: (props, children) => ({ type: "frame", props, children }),
  button: (props) => ({ type: "button", props }),
  iconButton: (props) => ({ type: "icon-button", props }),
  field: (props) => ({ type: "field", props }),
  icon: (name, props) => ({ type: "icon", name, props }),
  code: (props) => ({ type: "code", props }),
};

const plugin = { defineWindow: (setup) => ({ setup }) };
const loads = { "@opencode/plugin": plugin, "@opencode/ui": ui };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (loads[request]) return loads[request];
  return originalLoad.call(this, request, parent, isMain);
};

const initPath = require("node:path").join(__dirname, "..", "init.js");
delete require.cache[initPath];
const init = require(initPath);

const makeStore = () => {
  let value = {};
  let version = 0;
  return {
    Get: () => value,
    Set: (next) => { value = next; version++; },
    Version: () => version,
    Changed: { Connect: () => ({}) },
  };
};

const makeEnv = (snapshots, terminalOverrides, ptyOverrides, workspaceOverrides) => {
  const calls = { select: [], open: [], create: [], toasts: [], copied: [], requests: [], closed: 0, writes: [], editors: [], focused: [] };
  const store = makeStore();
  let index = 0;
  const pty = Object.assign({ Id: "pty_1", Running: () => true, Title: () => "t", Write: (text) => calls.writes.push(text), Close: () => { calls.closed++; }, Exited: { Connect: () => ({}), Once: () => ({}) } }, ptyOverrides || {});
  const terminal = Object.assign({
    Available: () => true,
    Create: (spec) => { calls.create.push(spec); return pty; },
    Attach: (id) => pty,
    List: () => [{ id: "pty_1", title: "t", number: 1, hidden: false }],
    Select: (sessionId, id, focus) => calls.select.push([sessionId, id, focus]),
    OpenAsync: async (sessionId, fresh) => { calls.open.push([sessionId, fresh]); return { id: "pty_1", placement: "side" }; },
  }, terminalOverrides || {});
  const ctx = {
    GetService: (name) => ({
      Sessions: { Get: (id) => ({ id, directory: "/tmp/proj" }), Routed: () => ({ id: "ses_1", directory: "/tmp/proj" }) },
      Store: { Memory: () => store, Value: () => store },
      Terminal: terminal,
      Server: { RequestAsync: async (method, url, body) => {
        calls.requests.push({ method, url, body });
        if (method === "PUT") return { ok: true, status: 200, json: { data: {} } };
        if (String(url).includes("/synthetic")) return { ok: true, status: 200, json: { data: {} } };
        if (String(url).endsWith("/terminal")) return { ok: true, status: 200, json: { data: [] } };
        const item = snapshots[Math.min(index++, snapshots.length - 1)];
        if (item instanceof Error) throw item;
        return item;
      } },
      Toast: { Show: (spec) => { calls.toasts.push(spec); return { Dismiss() {}, Update() {} }; } },
      System: { CopyText: (text) => calls.copied.push(text) },
      Workspace: Object.assign(
        {
          ReadFileAsync: async () => ({ error: "not found" }),
          DeleteFileAsync: async () => ({ ok: true }),
        },
        workspaceOverrides || {}
      ),
    })[name],
    CreateEditor: (initial) => {
      const editor = {
        value: initial || "",
        Text: () => editor.value,
        SetText: (text) => { editor.value = text; },
        Focus: () => calls.focused.push(editor),
      };
      calls.editors.push(editor);
      return editor;
    },
    AddCodeBlock: (spec) => { calls.codeBlock = spec; },
    AddCodeBlockAction: (spec) => { calls.action = spec; },
  };
  init.setup(ctx);
  return { calls, store, pty };
};

const snap = (text, status, exitCode, cursor) => ({ ok: true, status: 200, json: { data: { info: { status, exitCode }, text, cursor: cursor || { x: 0, y: 0 } } } });
const waitFor = async (check, label) => {
  for (let i = 0; i < 4000; i++) {
    if (check()) return;
    await new Promise((resolve) => realSetTimeout(resolve, 2));
  }
  throw new Error("timeout: " + label);
};
const props = (code) => ({ code, language: "bash", sessionId: "ses_1" });
const view = { Memo: (key, version, build) => build(), Handler: (cb) => cb, dark: true };
const render = (calls, p) => calls.codeBlock.render(view, p);
const play = (calls, p) => {
  const node = render(calls, p);
  const button = node.children[0].children[0];
  assert.strictEqual(button.props.label, "Executar script");
  button.props.onPress();
  return node;
};
const outputBox = (node) => node.children[2];
const openButton = (node) => outputBox(node).children[0].children[1].children[0];

(async () => {
  // 1. um único code block, só para as cercas certas
  {
    const { calls } = makeEnv([snap("", "running")]);
    assert.deepStrictEqual(calls.codeBlock.languages, ["sh", "bash", "zsh", "shell"]);
    assert.strictEqual(calls.action, undefined);
  }

  // 2. play roda sem abrir aba, acompanha até o fim com exit code
  {
    const { calls, store } = makeEnv([
      snap("linha 1", "running"),
      snap("linha 1\nlinha 2", "running"),
      snap("linha 1\nlinha 2", "exited", 0),
    ]);
    play(calls, props("echo linha 1\necho linha 2"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "exited";
    }, "terminou");
    assert.strictEqual(calls.select.length, 0, "não pode dar Select ao rodar");
    assert.strictEqual(calls.open.length, 0, "não pode abrir aba ao rodar");
    const run = Object.values(store.Get())[0];
    assert.match(run.text, /linha 2/);
    assert.strictEqual(run.exit, 0);
    assert.deepStrictEqual(calls.create[0].args.slice(0, 1), ["-c"]);
    const note = calls.requests.find((request) => request.url.includes("/synthetic"));
    assert.ok(note, "avisa o agente ao terminar");
    assert.strictEqual(note.body.resume, true);
    assert.match(note.body.description, /exit 0/);
    assert.strictEqual(calls.closed, 1, "fecha o pty nunca aberto");
    const node = render(calls, props("echo linha 1\necho linha 2"));
    const controls = outputBox(node).children[0].children[1];
    assert.strictEqual(controls.children[0].props.text, "Abrir terminal");
    controls.children[1].props.onPress();
    assert.strictEqual(calls.copied[calls.copied.length - 1], run.text);
  }

  // 3. espera detectada vira toast, continua acompanhando e mostra o digitado
  {
    const prompt = "Digite X para confirmar";
    const waiting = Array.from({ length: 24 }, () =>
      snap(prompt, "running", undefined, { x: prompt.length, y: 0 })
    );
    const { calls, store } = makeEnv([
      ...waiting,
      snap(prompt + " X", "running", undefined, { x: prompt.length + 2, y: 0 }),
      snap(prompt + " X\nfeito", "exited", 3, { x: 0, y: 1 }),
    ]);
    play(calls, props("read x"));
    await waitFor(() => calls.toasts.length > 0, "toast de espera");
    const toast = calls.toasts[0];
    assert.match(toast.title, /esperando/i);
    const open = toast.actions.find((action) => action.label === "Abrir terminal");
    const reply = toast.actions.find((action) => action.label === "Responder aqui");
    reply.run();
    assert.strictEqual(calls.focused.length, 1, "foca o campo inline");
    const fieldRow = outputBox(render(calls, props("read x"))).children[2];
    const field = fieldRow.children[0];
    assert.strictEqual(field.type, "field");
    field.props.editor.SetText("X");
    field.props.onSubmit();
    assert.strictEqual(calls.writes[calls.writes.length - 1], "X\n");
    field.props.editor.SetText("Y");
    fieldRow.children[1].props.onPress();
    assert.strictEqual(calls.writes[calls.writes.length - 1], "Y\n");
    open.run();
    await waitFor(() => calls.select.some((item) => item[2] === true), "foco no terminal");
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "exited";
    }, "terminou depois do aviso");
    const run = Object.values(store.Get())[0];
    assert.match(run.text, /X/);
    assert.strictEqual(run.exit, 3);
    assert.strictEqual(calls.closed, 0, "mantém o pty que foi aberto");
  }

  // 4. aba fechada e pty vivo: reabre a aba e foca
  {
    const { calls, store } = makeEnv([snap("oi", "exited", 0)], {
      Attach: () => ({ Id: "pty_1" }),
      List: () => [],
    });
    play(calls, props("echo oi"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "exited";
    }, "terminou");
    const node = render(calls, props("echo oi"));
    await openButton(node).props.onPress();
    assert.deepStrictEqual(calls.open[0], ["ses_1", false]);
    assert.deepStrictEqual(calls.select[calls.select.length - 1], ["ses_1", "pty_1", true]);
  }

  // 5. link perdido: abre terminal novo
  {
    const { calls, store } = makeEnv([snap("oi", "exited", 0)], {
      Attach: () => null,
      List: () => [],
    });
    play(calls, props("echo oi"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "exited";
    }, "terminou");
    const node = render(calls, props("echo oi"));
    await openButton(node).props.onPress();
    assert.strictEqual(calls.open.length, 0, "não abre terminal sem avisar");
    const toast = calls.toasts[calls.toasts.length - 1];
    assert.match(toast.title, /encerrado/i);
    const reopen = toast.actions.find((action) => action.label === "Abrir terminal novo");
    reopen.run();
    await waitFor(() => calls.open.length > 0, "abre terminal novo");
    assert.deepStrictEqual(calls.open[0], ["ses_1", true]);
  }

  // 6. falha de snapshot vira toast de erro persistente com trace copiável
  {
    const { calls } = makeEnv([new Error("boom"), new Error("boom"), new Error("boom")]);
    play(calls, props("echo falha"));
    await waitFor(() => calls.toasts.some((toast) => toast.variant === "error"), "toast de erro");
    const toast = calls.toasts.find((item) => item.variant === "error");
    assert.strictEqual(toast.persistent, true);
    assert.strictEqual(toast.actions[0].label, "Copiar erro");
    toast.actions[0].run();
    const copy = calls.copied[calls.copied.length - 1];
    assert.match(copy, /sessão: ses_1/);
    assert.match(copy, /terminal: pty_1/);
    assert.match(copy, /snapshot: falhou 3x/);
    assert.match(copy, /boom/);
  }

  // 7. pty sumiu durante a leitura: encerra sem toast de erro
  {
    const { calls, store } = makeEnv([new Error("HTTP 0")], {}, { Running: () => false });
    play(calls, props("echo sumiu"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "closed";
    }, "terminal fechado");
    assert.strictEqual(calls.toasts.filter((toast) => toast.variant === "error").length, 0);
    const run = Object.values(store.Get())[0];
    assert.strictEqual(run.exit, null);
  }

  // 8. script encerra com a aba viva: exit code vem do arquivo e a caixa fecha
  {
    const { calls, store } = makeEnv(
      [snap("Digite X: ", "running", undefined, { x: 10, y: 0 })],
      {},
      {},
      { ReadFileAsync: async () => ({ text: "0" }) }
    );
    play(calls, props("read x"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "exited";
    }, "exit pelo arquivo");
    const run = Object.values(store.Get())[0];
    assert.strictEqual(run.exit, 0);
    assert.strictEqual(calls.toasts.filter((toast) => toast.variant === "error").length, 0);
    assert.match(calls.create[0].args[1], /exec/);
    assert.match(calls.create[0].args[1], /run-in-terminal\/[^']*\.exit/);
  }

  // 9. pty morre no meio (aba fechada): mostra terminal fechado, sem erro
  {
    const { calls, store } = makeEnv([snap("rodando", "running")], {}, { Running: () => false });
    play(calls, props("sleep 20"));
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && run.status === "closed";
    }, "terminal fechado");
    assert.strictEqual(calls.toasts.filter((toast) => toast.variant === "error").length, 0);
    const node = render(calls, props("sleep 20"));
    assert.match(JSON.stringify(node), /terminal fechado/);
  }

  // 10. wrapper recusa symlink em .opencode/run-in-terminal
  {
    const { calls } = makeEnv([snap("", "running")], {}, { Running: () => false });
    play(calls, props("echo hi"));
    assert.match(calls.create[0].args[1], /-L/);
    assert.match(calls.create[0].args[1], /\.opencode/);
    const wrapper = calls.create[0].args[1];
    assert.strictEqual((wrapper.match(/rm -f/g) || []).length, 1, 'rm -f must only exist in non-symlink branch');
    assert.strictEqual((wrapper.match(/-delete/g) || []).length, 1, 'find delete must only exist in non-symlink branch');
  }

  // 11. blocos distintos nao compartilham chave (hash resistente a colisao)
  {
    const k1 = init.blockKey({ sessionId: "ses_1", language: "bash", code: "xi9ee24sfalo" });
    const k2 = init.blockKey({ sessionId: "ses_1", language: "bash", code: "xo9ndm6715m" });
    // caso conhecido de colisao do djb2 antigo: agora difere
    assert.notStrictEqual(k1, k2);
    assert.match(String(k1), /^[0-9a-f]{32}$/);
    assert.match(String(k2), /^[0-9a-f]{32}$/);
    assert.ok(String(k1).length <= 64);
  }

  // 12. wrapper aborta se mkdir do diretório de exit falhar (não segue para exec)
  {
    const { calls, store } = makeEnv([snap("rodando", "running")], {}, { Running: () => false });
    play(calls, props("echo hi"));
    await waitFor(() => calls.create.length > 0, "criou pty");
    assert.match(calls.create[0].args[1], /mkdir -p .* \|\| exit/);
    await waitFor(() => {
      const run = Object.values(store.Get())[0];
      return run && (run.status === "closed" || run.status === "exited");
    }, "monitor encerrado");
  }

  // 13. acao de executar visivel por padrao (sem revealOnHover)
  {
    const { calls } = makeEnv([snap("", "running")]);
    const node = render(calls, props("echo hi"));
    const bar = node.children[0];
    assert.notStrictEqual(bar.props.revealOnHover, true, "toolbar nao deve ficar oculta ate hover");
    assert.strictEqual(bar.props.revealOnHover, undefined);
  }

  // 14. estado interrupted explica o que aconteceu e o proximo passo
  {
    const { calls, store } = makeEnv([snap("", "running")]);
    const key = init.blockKey({ sessionId: "ses_1", language: "bash", code: "echo hi" });
    store.Set({ [key]: { sessionId: "ses_1", status: "interrupted", waiting: false, startedAt: 1000, text: "saida", code: "echo hi", language: "bash", ptyId: "pty_1" } });
    const node = render(calls, props("echo hi"));
    assert.match(JSON.stringify(node), /acompanhamento foi perdido ap.s o reload/);
  }

  console.log("14 testes OK");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
