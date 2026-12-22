const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const LANGUAGES = ["sh", "bash", "zsh", "shell"];
const LIST_POLLS = 40;
const RUN_POLLS = 200;
const STALL_POLLS = 6;
const FOLLOW_POLLS = 120;
const FOLLOW_MS = 500;
const POLL_MS = 150;
const MAX_OUTPUT = 4000;

const wait = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const safeJson = (value) => {
  try {
    return JSON.stringify(value);
  } catch (error) {
    return String(value);
  }
};

const stripAnsi = (text) =>
  String(text || "")
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\u001b\][^\u0007]*\u0007/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, "");

const hash = (text) => {
  let value = 5381;
  for (let index = 0; index < text.length; index++) {
    value = ((value << 5) + value + text.charCodeAt(index)) | 0;
  }
  return String(value >>> 0);
};

const blockKey = (props, sessionId) => hash((sessionId || "?") + ":" + props.code);

const START = "__RUN_START__";
const DONE = "__RUN_DONE__";

const parseRun = (text) => {
  const startAt = text.lastIndexOf(START);
  const doneAt = text.lastIndexOf(DONE);
  if (startAt < 0 || doneAt <= startAt) return null;
  const body = text.slice(startAt + START.length, doneAt).replace(/^[\s\S]*?\n/, "");
  const exitText = text.slice(doneAt + DONE.length).trim().split("\n")[0];
  const exit = parseInt(exitText, 10);
  return { body: body.trim(), exit: isNaN(exit) ? undefined : exit };
};

module.exports = plugin.defineWindow((ctx) => {
  // Serviços são resolvidos sob demanda: no startup do app eles podem não estar
  // prontos quando o plugin é carregado.
  const service = (name) => ctx.GetService(name);
  let runnerRef = null;
  const runner = () => {
    if (!runnerRef) runnerRef = service("Store").Value("runner", { ptyId: "", outputs: {} });
    return runnerRef;
  };

  const saved = () => runner().Get() || {};
  const getPtyId = () => saved().ptyId || "";
  const getOutputs = () => saved().outputs || {};
  const putOutput = (key, value) => {
    const current = saved();
    runner().Set({ ...current, outputs: { ...(current.outputs || {}), [key]: value } });
  };
  const putPtyId = (id) => {
    const current = saved();
    runner().Set({ ...current, ptyId: id });
  };

  const listTerminals = async (sessionId) => {
    const response = await service("Server").RequestAsync(
      "GET",
      "/api/experimental/session/" + sessionId + "/terminal"
    );
    const body = response.json || {};
    const data = body.data || body;
    return Array.isArray(data) ? data.map((item) => item.id).filter(Boolean) : [];
  };

  const snapshot = async (ptyId) => {
    const response = await service("Server").RequestAsync(
      "GET",
      "/api/experimental/persistent-pty/" + ptyId + "/snapshot"
    );
    const body = response.json || {};
    const data = body.data || body;
    return stripAnsi((data && data.text) || "");
  };

  const openTerminal = (sessionId) => {
    try {
      service("Terminal").Select(sessionId, getPtyId(), true);
      return true;
    } catch (error) {
      return false;
    }
  };

  const report = (title, description, detail) => {
    try {
      const lines = Array.isArray(detail) ? detail : detail ? [detail] : [];
      const text = [title, description].concat(lines).filter(Boolean).join("\n");
      ctx.GetService("Toast").Show({
        title,
        description,
        variant: "error",
        persistent: true,
        actions: [
          {
            label: "Copiar erro",
            run: () => ctx.GetService("System").CopyText(text),
          },
        ],
      });
    } catch (error) {
      // Sem toast disponível: a falha fica silenciosa.
    }
  };

  const info = (title, description, actions) => {
    try {
      ctx.GetService("Toast").Show({ title, description, actions });
    } catch (error) {
      // Sem toast disponível.
    }
  };

  const safe = (id, fn) => {
    try {
      fn();
    } catch (error) {
      console.error("run-in-terminal " + id + ": " + ((error && error.stack) || error));
    }
  };

  // Painel próprio com o terminal vivo deste plugin.
  safe("panel", () => ctx.AddPanel({
    id: "runner",
    title: "Rodar no terminal",
    icon: "terminal",
    render: () => ui.text("O terminal abre pela ação nos blocos de código.", { color: "text-weak" }),
  }));

  safe("codeblock", () => ctx.AddCodeBlock({
    id: "runner-output",
    languages: LANGUAGES,
    render: (view, props) => {
      try {
        return renderOutput(view, props);
      } catch (error) {
        console.error("run-in-terminal render: " + ((error && error.stack) || error));
        return null;
      }
    },
  }));

  const renderOutput = (view, props) => {
      let sessionId = props.sessionId || "";
      if (!sessionId) {
        try {
          const routed = service("Sessions").Routed();
          sessionId = (routed && routed.id) || "";
        } catch (error) {
          sessionId = "";
        }
      }
      const key = blockKey(props, sessionId);
      const version = String(runner().Version());
      return view.Memo("runner-output-" + key, version, () => {
        const data = getOutputs()[key];
        if (!data) return null;
        const box = [];
        if (data.text) box.push(ui.text(data.text, { color: "text" }));
        if (data.waiting) {
          box.push(ui.text("O script parece esperando entrada.", { color: "text-weak" }));
        }
        if (data.exit !== undefined) {
          box.push(ui.text("exit " + data.exit, { color: data.exit === 0 ? "text-weak" : "danger" }));
        }
        box.push(
          ui.button({
            key: "open-terminal-" + key,
            label: "Abrir terminal",
            icon: "terminal",
            variant: "secondary",
            onPress: () => openTerminal(sessionId),
          })
        );
        return ui.col({ w: "full", gap: 6 }, [
          ui.Code({ key: "code-" + key, code: props.code, language: props.language }),
          ui.col({ w: "full", gap: 6, pad: 10 }, box),
        ]);
      });
  };

  safe("action", () => ctx.AddCodeBlockAction({
    id: "run-in-terminal",
    languages: LANGUAGES,
    icon: "terminal",
    title: "Rodar no terminal",
    run: async (props) => {
      const diag = [];
      try {
        const Sessions = ctx.GetService("Sessions");
        let session = null;
        try {
          session = (props.sessionId && Sessions.Get(props.sessionId)) || Sessions.Routed();
        } catch (error) {
          diag.push("Sessions: " + String((error && error.message) || error));
        }
        const sessionId = props.sessionId || (session && session.id);
        diag.push("props.sessionId: " + props.sessionId);
        diag.push("sessão resolvida: " + sessionId);
        if (!sessionId) {
          report("Sem sessão no bloco", "O bloco não está ligado a uma sessão.", diag);
          return;
        }
        const code = props.code.endsWith("\n") ? props.code : props.code + "\n";
        const key = blockKey(props, sessionId);
        diag.push("chave: " + key);

        let ids = [];
        try {
          ids = await listTerminals(sessionId);
        } catch (error) {
          diag.push("GET terminals: " + String((error && error.message) || error));
        }
        diag.push("api List: " + safeJson(ids));

        let pty = getPtyId() && ids.indexOf(getPtyId()) >= 0 ? service("Terminal").Attach(getPtyId()) : null;
        let fresh = false;
        if (!pty || !pty.Running()) {
          // Cria o pty sem abrir aba: o terminal lateral só abre a pedido.
          try {
            const response = await service("Server").RequestAsync(
              "POST",
              "/api/experimental/session/" + sessionId + "/terminal",
              { args: [], title: "Rodar no terminal", env: {} },
              session.directory ? { directory: session.directory } : undefined
            );
            const body = response.json || {};
            const newId = (body.data && body.data.id) || body.id;
            diag.push("POST terminal: " + response.status + " id=" + newId);
            if (newId) {
              // O pty recém-criado pode demorar a aparecer no cliente.
              for (let attempt = 0; attempt < 15 && !pty; attempt++) {
                pty = service("Terminal").Attach(newId);
                if (pty && pty.Running()) break;
                pty = null;
                await wait(200);
              }
              if (pty) {
                putPtyId(newId);
                fresh = true;
              } else {
                diag.push("Attach falhou para " + newId);
                try {
                  await service("Server").RequestAsync(
                    "DELETE",
                    "/api/experimental/persistent-pty/" + newId
                  );
                  diag.push("pty órfão removido");
                } catch (error) {
                  diag.push("DELETE: " + String((error && error.message) || error));
                }
              }
            }
          } catch (error) {
            diag.push("POST terminal: " + String((error && error.message) || error));
          }
        }
        if (!pty || !pty.Running()) {
          report("Terminal não abriu", "Não consegui criar um pty.", diag);
          return;
        }
        if (fresh) {
          await wait(600);
          pty.Write("clear\n");
          await wait(80);
        }

        putOutput(key, { text: "", waiting: false });
        pty.Write("printf '\\n" + START + "\\n'\n");
        pty.Write(code);
        pty.Write("printf '\\n" + DONE + "%s\\n' \"$?\"\n");
        diag.push("comando escrito no pty " + pty.Id);

        let last = "";
        let stall = 0;
        let waiting = false;
        let finished = false;
        let exit;
        for (let attempt = 0; attempt < RUN_POLLS && !finished && !waiting; attempt++) {
          await wait(POLL_MS);
          let text = "";
          try {
            text = await snapshot(pty.Id);
          } catch (error) {
            diag.push("snapshot: " + String((error && error.message) || error));
            break;
          }
          const parsed = parseRun(text);
          if (parsed) {
            putOutput(key, { text: parsed.body.slice(-MAX_OUTPUT), exit: parsed.exit });
            finished = true;
            break;
          }
          if (text === last) {
            stall++;
          } else {
            stall = 0;
            last = text;
          }
          if (stall >= STALL_POLLS) {
            const tail = text.slice(-MAX_OUTPUT);
            putOutput(key, { text: tail, waiting: true });
            info("O script está esperando entrada", "Abra o terminal para digitar a resposta.", [
              { label: "Abrir terminal", run: () => openTerminal(sessionId) },
            ]);
            waiting = true;
          }
        }
        if (waiting) {
          // Continua acompanhando: mostra o que for digitado e fecha quando o script terminar.
          for (let attempt = 0; attempt < FOLLOW_POLLS; attempt++) {
            await wait(FOLLOW_MS);
            let text = "";
            try {
              text = await snapshot(pty.Id);
            } catch (error) {
              break;
            }
            const parsed = parseRun(text);
            if (parsed) {
              putOutput(key, { text: parsed.body.slice(-MAX_OUTPUT), exit: parsed.exit });
              break;
            }
            if (text !== last) {
              last = text;
              putOutput(key, { text: text.slice(-MAX_OUTPUT), waiting: true });
            }
          }
        }
        diag.push("finished: " + finished + " waiting: " + waiting);
        if (!finished && !waiting) {
          putOutput(key, { text: last.slice(-MAX_OUTPUT), waiting: true });
        }
      } catch (error) {
        diag.push("stack: " + ((error && error.stack) || error));
        report("Falha no Rodar no terminal", String((error && error.message) || error), diag);
      }
    },
  }));
});
