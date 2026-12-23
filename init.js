const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const LANGUAGES = ["sh", "bash", "zsh", "shell"];
const POLL_MS = 150;
const STALL_POLLS = 6;
const MAX_POLLS = 400;
const MAX_OUTPUT = 4000;

const wait = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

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

const blockKey = (props) => hash(props.code);

module.exports = plugin.defineWindow((ctx) => {
  const service = (name) => ctx.GetService(name);
  let runnerRef = null;
  const runner = () => {
    if (!runnerRef) runnerRef = service("Store").Value("runner", { outputs: {} });
    return runnerRef;
  };
  const getOutputs = () => (runner().Get() || {}).outputs || {};
  const putOutput = (key, value) => {
    const current = runner().Get() || {};
    runner().Set({ ...current, outputs: { ...(current.outputs || {}), [key]: value } });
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

  const openTerminal = (sessionId, ptyId) => {
    try {
      service("Terminal").Select(sessionId, ptyId, true);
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
      // Sem toast disponível.
    }
  };

  const info = (title, description, actions) => {
    try {
      ctx.GetService("Toast").Show({ title, description, actions });
    } catch (error) {
      // Sem toast disponível.
    }
  };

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
    const key = blockKey(props);
    return view.Memo("runner-output-" + key, String(runner().Version()), () => {
      const data = getOutputs()[key];
      if (!data) return null;
      const box = [];
      if (data.text) box.push(ui.text(data.text, { color: "text" }));
      if (data.waiting) box.push(ui.text("O script parece esperando entrada.", { color: "text-weak" }));
      if (data.exit !== undefined) box.push(ui.text("exit " + data.exit, { color: "text-weak" }));
      box.push(
        ui.button({
          key: "open-terminal-" + key,
          label: "Abrir terminal",
          icon: "terminal",
          variant: "secondary",
          onPress: () => openTerminal(data.sessionId || sessionId, data.ptyId),
        })
      );
      return ui.col({ w: "full", gap: 6 }, [
        ui.Code({ key: "code-" + key, code: props.code, language: props.language }),
        ui.col({ w: "full", gap: 6, pad: 10 }, box),
      ]);
    });
  };

  const safe = (id, fn) => {
    try {
      fn();
    } catch (error) {
      console.error("run-in-terminal " + id + ": " + ((error && error.stack) || error));
    }
  };

  safe("codeblock", () =>
    ctx.AddCodeBlock({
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
    })
  );

  safe("action", () =>
    ctx.AddCodeBlockAction({
      id: "run-in-terminal",
      languages: LANGUAGES,
      icon: "terminal",
      title: "Rodar no terminal",
      run: async (props) => {
        const diag = [];
        try {
          const Sessions = service("Sessions");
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
          const directory = session && session.directory;
          if (!directory) {
            report("Sem diretório da sessão", "Não sei onde rodar o comando.", diag);
            return;
          }
          const key = blockKey(props);
          diag.push("chave: " + key);
          const code = props.code;

          let pty;
          try {
            pty = service("Terminal").Create({
              directory,
              title: "Rodar no terminal",
              command: "/bin/bash",
              args: ["-lc", code],
            });
            diag.push("Create: " + (pty && pty.Id));
          } catch (error) {
            diag.push("Create: " + String((error && error.stack) || error));
            report("Terminal não abriu", String((error && error.message) || error), diag);
            return;
          }
          if (!pty) {
            report("Terminal não abriu", "Create não devolveu um terminal.", diag);
            return;
          }

          let exit;
          try {
            pty.Exited.Connect((value) => {
              exit = value === undefined ? -1 : value;
            });
          } catch (error) {
            diag.push("Exited: " + String((error && error.message) || error));
          }

          putOutput(key, { text: "", sessionId, ptyId: pty.Id });
          let last = "";
          let stall = 0;
          let waiting = false;
          for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
            await wait(POLL_MS);
            let text = "";
            try {
              text = await snapshot(pty.Id);
            } catch (error) {
              diag.push("snapshot: " + String((error && error.message) || error));
              break;
            }
            if (text !== last) {
              last = text;
              stall = 0;
              putOutput(key, { text: text.slice(-MAX_OUTPUT), sessionId, ptyId: pty.Id });
            } else {
              stall++;
            }
            if (exit !== undefined || !pty.Running()) {
              putOutput(key, {
                text: text.slice(-MAX_OUTPUT),
                exit: exit === undefined ? 0 : exit,
                sessionId,
                ptyId: pty.Id,
              });
              return;
            }
            if (stall >= STALL_POLLS && !waiting) {
              waiting = true;
              putOutput(key, { text: text.slice(-MAX_OUTPUT), waiting: true, sessionId, ptyId: pty.Id });
              info("O script está esperando entrada", "Abra o terminal para digitar a resposta.", [
                { label: "Abrir terminal", run: () => openTerminal(sessionId, pty.Id) },
              ]);
              return;
            }
          }
          diag.push("fim sem exit");
        } catch (error) {
          diag.push("stack: " + ((error && error.stack) || error));
          report("Falha no Rodar no terminal", String((error && error.message) || error), diag);
        }
      },
    })
  );
});
