const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const LANGUAGES = ["sh", "bash", "zsh", "shell"];
const SHELLS = { sh: "/bin/sh", bash: "/bin/bash", zsh: "/bin/zsh", shell: "/bin/sh" };
const POLL_MS = 300;
const WAIT_STABLE_MS = 1500;
const WAIT_TEXT_MS = 4000;
const WAIT_PROCESS_MS = 2000;
const MAX_FAILURES = 3;
const MAX_TEXT = 60000;
const DEBUG = false;

const debug = (...args) => {
  if (DEBUG) console.log("[run-in-terminal]", ...args);
};

const pause = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const hash = (text) => {
  const str = String(text);
  let h1 = 1779033703, h2 = 3144134253, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0, k; i < str.length; i++) {
    k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 23), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [
    (h1 ^ h2 ^ h3 ^ h4) >>> 0,
    (h2 ^ h3) >>> 0,
    (h3 ^ h4) >>> 0,
    (h4 ^ h1) >>> 0,
  ].map((value) => value.toString(16).padStart(8, "0")).join("");
};

const blockKey = (props) =>
  hash(String(props.sessionId || "") + "\u0000" + String(props.language || "") + "\u0000" + String(props.code || ""));

const cleanText = (input) =>
  String(input || "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");

const clock = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
};

const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";

const firstLine = (text) => {
  const line = String(text || "").split("\n").find((item) => item.trim());
  return line ? line.trim() : "";
};

const lastLine = (text) => {
  const lines = String(text || "").split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].trim()) return lines[index].trim();
  }
  return "";
};

const PROMPT_WORDS = /(digite|digitar|confirme|confirmar|senha|password|passphrase|pressione|press|enter|continuar|continue|proceed|overwrite|sobrescrever|substituir|y\/n|yes\/no)/i;
const PROMPT_TAIL = /[:?>\])#%$]\s*$/;
const SHELL_PROCESS = /(^|\/)(sh|bash|zsh|dash|ksh|fish)$/;
const INTERACTIVE_PROCESS = /(^|\/)(less|more|man|vi|vim|nano|sudo|ssh|python[0-9.]*|node|bun|deno|git|mysql|psql|sqlite3|cat|read|expect|ftp|telnet)$/;

const looksWaiting = (snapshot, stableFor) => {
  const text = snapshot.text || "";
  if (!text) return false;
  const rows = text.split("\n");
  const cursor = snapshot.cursor || {};
  const y = typeof cursor.y === "number" ? cursor.y : rows.length - 1;
  const x = typeof cursor.x === "number" ? cursor.x : 0;
  const line = rows[y] || "";
  const before = line.slice(0, x);
  const after = line.slice(x);

  const cursorPrompt = x > 0 && !after.trim() && (PROMPT_TAIL.test(before) || PROMPT_WORDS.test(before));
  const tail = lastLine(text);
  const textPrompt = PROMPT_TAIL.test(tail) || PROMPT_WORDS.test(tail);
  const foreground = String((snapshot.info && snapshot.info.foregroundProcess) || "").trim().toLowerCase();
  const processPrompt = (SHELL_PROCESS.test(foreground) || INTERACTIVE_PROCESS.test(foreground)) && stableFor >= WAIT_PROCESS_MS;
  if (cursorPrompt) return stableFor >= WAIT_STABLE_MS;
  if (textPrompt) return stableFor >= WAIT_TEXT_MS;
  return processPrompt;
};

const __window = plugin.defineWindow((ctx) => {
  const service = (name) => ctx.GetService(name);
  const monitors = new Map();
  const editors = new Map();
  let storeRef = null;

  const store = () => {
    if (!storeRef) {
      const host = service("Store");
      storeRef = typeof host.Memory === "function" ? host.Memory("runs", {}) : host.Value("runs", {});
      const saved = storeRef.Get() || {};
      let changed = false;
      const next = {};
      for (const key of Object.keys(saved)) {
        const run = saved[key];
        if (run && (run.status === "running" || run.status === "waiting")) {
          next[key] = { ...run, status: "interrupted", waiting: false };
          changed = true;
        } else {
          next[key] = run;
        }
      }
      if (changed) storeRef.Set(next);
    }
    return storeRef;
  };

  const runs = () => store().Get() || {};

  const patch = (key, next) => {
    const all = { ...runs() };
    all[key] = { ...(all[key] || {}), ...next, updatedAt: Date.now() };
    store().Set(all);
  };

  const dismiss = (key) => {
    const token = monitors.get(key);
    if (token) token.cancelled = true;
    const all = { ...runs() };
    delete all[key];
    store().Set(all);
  };

  const resolveSession = (props) => {
    const sessions = service("Sessions");
    let session = null;
    if (props.sessionId) session = sessions.Get(props.sessionId);
    if (!session) session = sessions.Routed();
    return session;
  };

  const trace = (extra, error) =>
    [
      "sessão: " + (extra.sessionId || "?"),
      "status: " + (extra.status || "?"),
      "terminal: " + (extra.ptyId || "?"),
      "snapshot: " + (extra.snapshot || "?"),
      "hora: " + new Date().toISOString(),
      "erro: " + ((error && error.stack) || String(error)),
    ].join("\n");

  const reportError = (title, error, extra = {}) => {
    const detail = trace(extra, error);
    debug(title + "\n" + detail);
    try {
      service("Toast").Show({
        title,
        description: String((error && error.message) || error || "Erro desconhecido"),
        variant: "error",
        persistent: true,
        actions: [
          {
            label: "Copiar erro",
            run: () => service("System").CopyText(detail),
          },
        ],
      });
    } catch (toastError) {
      debug("toast indisponível", toastError);
    }
  };

  const infoToast = (title, description, actions) => {
    try {
      service("Toast").Show({ title, description, actions, duration: 8 });
    } catch (error) {
      debug("toast indisponível", error);
    }
  };

  const readSnapshot = async (ptyId) => {
    const response = await service("Server").RequestAsync(
      "GET",
      "/api/experimental/persistent-pty/" + encodeURIComponent(ptyId) + "/snapshot"
    );
    if (!response.ok) {
      const error = new Error(
        "snapshot respondeu HTTP " + response.status + (response.error ? " (" + response.error + ")" : "")
      );
      error.status = response.status;
      error.body = String(response.text || "").slice(0, 400);
      throw error;
    }
    const body = response.json || {};
    const data = body.data || body;
    return {
      info: data.info || {},
      text: cleanText(data.text || ""),
      cursor: data.cursor || {},
    };
  };

  const serverHasPty = async (sessionId, ptyId) => {
    try {
      const response = await service("Server").RequestAsync(
        "GET",
        "/api/experimental/session/" + encodeURIComponent(sessionId) + "/terminal"
      );
      if (!response.ok) return null;
      const body = response.json || {};
      const data = body.data || body;
      return Array.isArray(data) ? data.some((item) => item && item.id === ptyId) : null;
    } catch (error) {
      return null;
    }
  };

  const openTerminal = async (key) => {
    const run = runs()[key];
    if (!run || !run.ptyId || !run.sessionId) throw new Error("Este bloco não tem um terminal ligado.");
    patch(key, { opened: true });
    const terminal = service("Terminal");
    if (!terminal.Available()) throw new Error("Terminais indisponíveis nesta janela.");
    let listed = [];
    try {
      listed = terminal.List(run.sessionId) || [];
    } catch (error) {
      debug("List falhou", error);
    }
    const attached = !!terminal.Attach(run.ptyId);
    const onServer =
      attached || listed.some((item) => item.id === run.ptyId)
        ? true
        : await serverHasPty(run.sessionId, run.ptyId);
    if (!onServer) {
      infoToast("O terminal deste script foi encerrado", "Fechar a aba encerra o script. Rode de novo para criar outro.", [
        {
          label: "Rodar de novo",
          run: () => {
            start({ code: run.code, language: run.language, sessionId: run.sessionId }).catch((error) => {
              reportError("Falha ao executar o script", error, {
                sessionId: run.sessionId,
                ptyId: run.ptyId,
                status: "rerun",
              });
            });
          },
        },
        {
          label: "Abrir terminal novo",
          variant: "secondary",
          run: () => {
            terminal.OpenAsync(run.sessionId, true).catch((error) => {
              reportError("Não consegui abrir o terminal", error, {
                sessionId: run.sessionId,
                status: "novo terminal",
              });
            });
          },
        },
      ]);
      return;
    }
    try {
      terminal.Select(run.sessionId, run.ptyId, false);
    } catch (error) {
      debug("Select sem foco falhou", error);
    }
    await terminal.OpenAsync(run.sessionId, false);
    terminal.Select(run.sessionId, run.ptyId, true);
  };

  const openTerminalSafe = (key, extra) =>
    openTerminal(key).catch((error) => {
      reportError("Não consegui abrir o terminal", error, extra);
    });

  const notifyAgent = async (sessionId, ptyId, exit, text) => {
    const body = {
      text: [
        "Terminal: o script do bloco shell terminou" + (exit === null ? "." : " com exit " + exit + "."),
        text ? "Últimas linhas da saída:" : "Sem saída.",
        text ? text.slice(-1200) : "",
      ]
        .filter(Boolean)
        .join("\n"),
      description: "Terminal: " + (exit === null ? "interrompido sem exit code" : "exit " + exit),
      metadata: { source: "run-in-terminal", ptyId },
      resume: true,
    };
    const response = await service("Server").RequestAsync(
      "POST",
      "/api/session/" + encodeURIComponent(sessionId) + "/synthetic",
      body
    );
    if (!response.ok) debug("synthetic respondeu HTTP " + response.status);
  };

  const editorFor = (key) => {
    if (!editors.has(key)) {
      const editor = ctx.CreateEditor("");
      editors.set(key, editor);
      try {
        editor.Submitted.Connect((text) => respond(key, text));
      } catch (error) {
        debug("Submitted indisponível", error);
      }
    }
    return editors.get(key);
  };

  const respond = (key, text) => {
    const run = runs()[key];
    const editor = editors.get(key);
    const value = typeof text === "string" ? text : editor ? editor.Text() : "";
    if (!run) return;
    try {
      const terminal = service("Terminal");
      try {
        terminal.Select(run.sessionId, run.ptyId, false);
      } catch (error) {
        debug("Select para escrever falhou", error);
      }
      const pty = terminal.Attach(run.ptyId);
      console.error("[run-in-terminal] respond", JSON.stringify({ chars: value.length, ptyId: run.ptyId, attached: !!pty }));
      if (!pty) throw new Error("O terminal deste script não está mais rodando.");
      pty.Write(value + "\n");
      if (editor) editor.SetText("");
      patch(key, { replyNote: "enviado " + value.length + " char(s); pty ok" });
    } catch (error) {
      patch(key, { replyNote: "falhou: " + String((error && error.message) || error) });
      reportError("Não consegui responder ao script", error, {
        sessionId: run.sessionId,
        ptyId: run.ptyId,
        status: "esperando entrada",
      });
    }
  };

  const notifyWaiting = (key, run, text) => {
    const tail = lastLine(text).slice(0, 160);
    infoToast("O script está esperando entrada", tail || "Responda na caixa ou abra o terminal.", [
      {
        label: "Responder aqui",
        run: () => editorFor(key).Focus(),
      },
      {
        label: "Abrir terminal",
        variant: "secondary",
        run: () =>
          openTerminalSafe(key, {
            sessionId: run.sessionId,
            ptyId: run.ptyId,
            status: "esperando entrada",
            snapshot: "estável",
          }),
      },
    ]);
  };

  const monitor = async (key, sessionId, pty, exitFile) => {
    if (monitors.has(key)) return;
    const token = { cancelled: false };
    monitors.set(key, token);
    let lastText = null;
    let stableSince = 0;
    let waitingNotified = false;
    let signature = "";
    let failures = 0;
    let signalExit;
    try {
      pty.Exited.Once((value) => {
        signalExit = typeof value === "number" ? value : null;
      });
    } catch (error) {
      debug("Exited indisponível", error);
    }
    const isRunning = () => {
      try {
        return pty.Running();
      } catch (error) {
        return true;
      }
    };
    let fileExit;
    const readExitFile = async () => {
      if (!exitFile) return undefined;
      try {
        const result = await service("Workspace").ReadFileAsync(exitFile);
        if (!result || result.error || typeof result.text !== "string") return undefined;
        const value = Number.parseInt(result.text.trim(), 10);
        return Number.isNaN(value) ? undefined : value;
      } catch (error) {
        return undefined;
      }
    };
    try {
      for (;;) {
        if (token.cancelled) return;
        let snapshot;
        try {
          snapshot = await readSnapshot(pty.Id);
          failures = 0;
        } catch (error) {
          failures++;
          const gone = error.status === 404 || !isRunning();
          if (gone) {
            debug("pty terminou durante a leitura", error);
            const goneExit = signalExit === undefined ? null : signalExit;
            patch(key, {
              status: "closed",
              waiting: false,
              exit: goneExit,
            });
            notifyAgent(sessionId, pty.Id, goneExit, lastText).catch((error) => debug("synthetic falhou", error));
            return;
          }
          if (failures >= MAX_FAILURES) {
            patch(key, { status: "error", error: String((error && error.message) || error) });
            reportError("Acompanhar a saída falhou", error, {
              sessionId,
              ptyId: pty.Id,
              status: "erro",
              snapshot: "falhou " + failures + "x",
            });
            return;
          }
          await pause(POLL_MS);
          continue;
        }
        if (fileExit === undefined) fileExit = await readExitFile();
        const info = snapshot.info || {};
        const exitedByFile = fileExit !== undefined;
        const exited = exitedByFile || info.status === "exited" || signalExit !== undefined;
        const died = !exited && !isRunning();
        const text = snapshot.text;
        const now = Date.now();
        if (text !== lastText) {
          lastText = text;
          stableSince = now;
          waitingNotified = false;
        }
        const stableFor = stableSince ? now - stableSince : 0;
        const waiting = !exited && looksWaiting(snapshot, stableFor);
        const exit = exited
          ? exitedByFile
            ? fileExit
            : typeof info.exitCode === "number"
              ? info.exitCode
              : signalExit === undefined
                ? null
                : signalExit
          : null;
        const next = {
          ptyId: pty.Id,
          sessionId,
          text: text.slice(-MAX_TEXT),
          status: exited ? "exited" : died ? "closed" : waiting ? "waiting" : "running",
          waiting,
          exit,
        };
        const nextSignature = JSON.stringify(next);
        if (nextSignature !== signature) {
          signature = nextSignature;
          patch(key, next);
        }
        if (exited) {
          notifyAgent(sessionId, pty.Id, exit, text).catch((error) => debug("synthetic falhou", error));
          const state = runs()[key] || {};
          if (!state.opened) {
            try {
              pty.Close();
            } catch (error) {
              debug("Close falhou", error);
            }
          }
          if (exitedByFile) {
            try {
              service("Workspace").DeleteFileAsync(exitFile).catch(() => {});
            } catch (error) {
              debug("exit file ficou para trás", error);
            }
          }
          return;
        }
        if (died) {
          notifyAgent(sessionId, pty.Id, null, text).catch((error) => debug("synthetic falhou", error));
          return;
        }
        if (waiting && !waitingNotified) {
          waitingNotified = true;
          notifyWaiting(key, { sessionId, ptyId: pty.Id }, text);
        }
        await pause(POLL_MS);
      }
    } finally {
      monitors.delete(key);
    }
  };

  const start = async (props) => {
    if (props.streaming) {
      infoToast("Aguarde o bloco terminar", "O script ainda está sendo escrito.");
      return;
    }
    const key = blockKey(props);
    const current = runs()[key];
    if (current && (current.status === "running" || current.status === "waiting")) {
      infoToast("O script já está rodando", "Acompanhe a saída abaixo ou abra o terminal.", [
        {
          label: "Abrir terminal",
          run: () =>
            openTerminalSafe(key, {
              sessionId: current.sessionId,
              ptyId: current.ptyId,
              status: current.status,
              snapshot: current.waiting ? "esperando" : "acompanhando",
            }),
        },
      ]);
      return;
    }
    const session = resolveSession(props);
    if (!session) {
      reportError("Sem sessão para o bloco", new Error("O bloco não está ligado a uma sessão."), {
        sessionId: props.sessionId,
        status: "sem sessão",
      });
      return;
    }
    const terminal = service("Terminal");
    if (!terminal.Available()) {
      reportError("Terminal indisponível", new Error("Esta janela não pode iniciar terminais."), {
        sessionId: session.id,
        status: "indisponível",
      });
      return;
    }
    const directory = session.directory;
    if (!directory) {
      reportError("Sessão sem diretório", new Error("Não sei onde rodar o script."), {
        sessionId: session.id,
        status: "sem diretório",
      });
      return;
    }
    const shell = SHELLS[props.language] || SHELLS.sh;
    const title = "Script: " + (firstLine(props.code).slice(0, 48) || "shell");
    const exitDir = directory + "/.opencode/run-in-terminal";
    const exitFile = exitDir + "/" + key + ".exit";
    const script = String(props.code || "").trim() ? String(props.code) : ":";
    const opencodeDir = directory + "/.opencode";
    const wrapper = [
      "if [ -L " + quote(opencodeDir) + " ] || [ -L " + quote(exitDir) + " ]; then",
      "  : # symlinked session dir: do not touch exitFile",
      "else",
      "  rm -f " + quote(exitFile),
      "  mkdir -p " + quote(exitDir) + " || exit $?",
      "  find " + quote(exitDir) + " -name '*.exit' -mmin +60 -delete 2>/dev/null || true",
      "fi",
      "(",
      script,
      ")",
      "rc=$?",
      "if [ ! -L " + quote(opencodeDir) + " ] && [ ! -L " + quote(exitDir) + " ] && [ -d " + quote(exitDir) + " ]; then",
      '  printf %s "$rc" > ' + quote(exitFile),
      "fi",
      "exec " + quote(shell) + " -i",
    ].join("\n");
    let pty;
    try {
      pty = terminal.Create({
        directory,
        cwd: directory,
        title,
        command: shell,
        args: ["-c", wrapper],
      });
    } catch (error) {
      reportError("O terminal não abriu", error, { sessionId: session.id, status: "Create falhou" });
      return;
    }
    if (!pty) {
      reportError("O terminal não abriu", new Error("Terminal.Create não devolveu um terminal."), {
        sessionId: session.id,
        status: "sem pty",
      });
      return;
    }
    patch(key, {
      ptyId: pty.Id,
      sessionId: session.id,
      directory,
      code: String(props.code || ""),
      language: props.language,
      status: "running",
      waiting: false,
      text: "",
      exit: null,
      error: null,
      startedAt: Date.now(),
      exitFile,
    });
    service("Server")
      .RequestAsync("PUT", "/api/experimental/persistent-pty/" + encodeURIComponent(pty.Id), {
        size: { cols: 100, rows: 40 },
      })
      .catch((error) => debug("resize falhou", error));
    monitor(key, session.id, pty, exitFile).catch((error) => {
      reportError("Acompanhar o script falhou", error, {
        sessionId: session.id,
        ptyId: pty.Id,
        status: "monitor",
      });
    });
  };

  const statusOf = (run) => {
    if (run.status === "error") return { label: "erro", color: "status-danger", icon: "circle-x" };
    if (run.status === "interrupted") return { label: "acompanhamento perdido", color: "text-weak", icon: "circle-exclamation" };
    if (run.status === "closed") return { label: "terminal fechado", color: "text-weak", icon: "circle-x" };
    if (run.status === "exited" && run.exit === null)
      return { label: "interrompido", color: "text-weak", icon: "circle-x" };
    if (run.waiting) return { label: "esperando entrada", color: "status-warning", icon: "clock" };
    if (run.status === "running") return { label: "rodando", color: "status-info", icon: "refresh" };
    if (run.exit === 0) return { label: "exit 0", color: "status-success", icon: "circle-check" };
    if (typeof run.exit === "number") return { label: "exit " + run.exit, color: "status-danger", icon: "circle-x" };
    return { label: "encerrado", color: "text-weak", icon: "circle-check" };
  };

  const outputBox = (key, run) => {
    const status = statusOf(run);
    const busy = run.status === "running" || run.status === "waiting";
    const extra = {
      sessionId: run.sessionId,
      ptyId: run.ptyId,
      status: run.status,
      snapshot: run.waiting ? "esperando" : "acompanhando",
    };
    const dead = run.status === "closed" || run.status === "interrupted" || run.status === "error";
    const controls = [];
    if (dead) {
      controls.push(
        ui.button({
          key: "again:" + key,
          text: "Rodar de novo",
          icon: "chevron-right",
          size: "small",
          onPress: () => {
            start({ code: run.code, language: run.language, sessionId: run.sessionId }).catch((error) => {
              reportError("Falha ao executar o script", error, extra);
            });
          },
        })
      );
    } else {
      controls.push(
        ui.button({
          key: "open:" + key,
          text: "Abrir terminal",
          icon: "terminal",
          variant: "secondary",
          size: "small",
          onPress: () => openTerminalSafe(key, extra),
        })
      );
    }
    controls.push(
      ui.iconButton({
        key: "copyout:" + key,
        icon: "copy",
        variant: "ghost",
        size: "small",
        label: "Copiar saída",
        onPress: () => service("System").CopyText(run.text || ""),
      })
    );
    if (!busy) {
      if (!dead) {
        controls.push(
          ui.iconButton({
            key: "again:" + key,
            icon: "chevron-right",
            variant: "ghost",
            size: "small",
            label: "Rodar de novo",
            onPress: () => {
              start({ code: run.code, language: run.language, sessionId: run.sessionId }).catch((error) => {
                reportError("Falha ao executar o script", error, extra);
              });
            },
          }),
          ui.iconButton({
            key: "close:" + key,
            icon: "close-small",
            variant: "ghost",
            size: "small",
            label: "Fechar",
            onPress: () => dismiss(key),
          })
        );
      } else {
        controls.push(
          ui.iconButton({
            key: "close:" + key,
            icon: "close-small",
            variant: "ghost",
            size: "small",
            label: "Fechar",
            onPress: () => dismiss(key),
          })
        );
      }
    }
    return ui.frame(
      {
        key: "box:" + key,
        w: "full",
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 8,
        pad: 10,
        gap: 8,
        mt: 6,
      },
      [
        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
          ui.row({ align: "center", gap: 6, grow: 1, shrink: true }, [
            ui.icon(status.icon, { size: 14, color: status.color, spin: run.status === "running" }),
            ui.text(status.label, { size: 12, weight: "medium", color: status.color }),
            run.startedAt
              ? ui.text(
                  (busy ? "desde " : "última execução às ") + clock(run.startedAt),
                  { size: 12, color: "text-weaker" }
                )
              : null,
            run.error
              ? ui.text(run.error, { size: 12, color: "text-weak", truncate: true, grow: 1 })
              : null,
          ]),
          ui.row({ align: "center", gap: 4 }, controls),
        ]),
        ui.box(
          { key: "out:" + key, w: "full", maxH: 260, scrollY: true, fill: "bg-weak", radius: 6, pad: 8 },
          [
            ui.text(run.text || (busy ? "…" : "(sem saída)"), {
              mono: true,
              size: 12,
              color: "text-base",
              selectable: true,
              wrap: true,
            }),
          ]
        ),
        run.waiting
          ? ui.row({ key: "reply-row:" + key, w: "full", gap: 6, align: "center" }, [
              ui.field({
                key: "reply:" + key,
                editor: editorFor(key),
                placeholder: "Responder ao script…",
                mono: true,
                grow: 1,
                onSubmit: (event) => respond(key, event && event.text),
              }),
              ui.iconButton({
                key: "send:" + key,
                icon: "enter",
                variant: "secondary",
                size: "small",
                label: "Enviar resposta",
                onPress: () => respond(key),
              }),
            ])
          : null,
        run.waiting
          ? ui.text("O script pediu uma resposta. Digite acima ou abra o terminal.", {
              size: 12,
              color: "status-warning",
            })
          : run.status === "closed"
            ? ui.text("A aba do terminal foi fechada e o script encerrou. Rode de novo para continuar.", {
                size: 12,
                color: "text-weak",
              })
            : run.status === "exited" && run.exit === null
              ? ui.text("O script foi interrompido sem exit code (a aba do terminal foi fechada?).", {
                  size: 12,
                  color: "text-weak",
                })
              : null,
        run.waiting && run.replyNote
          ? ui.text(run.replyNote, { size: 11, color: "text-weaker" })
          : null,
      ]
    );
  };

  ctx.AddCodeBlock({
    id: "run-in-terminal-block",
    languages: LANGUAGES,
    render: (view, props) => {
      const key = blockKey(props);
      try {
        return view.Memo("run-in-terminal:" + key, store().Version(), () => {
          const run = runs()[key];
          const toolbar = [];
          if (!props.streaming) {
            toolbar.push(
              ui.button({
                key: "run:" + key,
                text: "Executar script",
                icon: "chevron-right",
                variant: "ghost",
                size: "small",
                label: "Executar script",
                onPress: () => {
                  start(props).catch((error) => {
                    reportError("Falha ao executar o script", error, {
                      sessionId: props.sessionId,
                      status: "start",
                    });
                  });
                },
              })
            );
          }
          toolbar.push(
            ui.button({
              key: "copy:" + key,
              text: "Copiar código",
              icon: "copy",
              variant: "ghost",
              size: "small",
              label: "Copiar código",
              onPress: () => service("System").CopyText(props.code),
            })
          );
          return ui.col({ key: "col:" + key, w: "full", gap: 0 }, [
            ui.row({ key: "bar:" + key, w: "full", justify: "end", gap: 2 }, toolbar),
            ui.code({ key: "code:" + key, content: props.code, language: props.language }),
            run ? outputBox(key, run) : null,
          ]);
        });
      } catch (error) {
        debug("render falhou", error);
        return null;
      }
    },
  });
});

Object.defineProperty(__window, "hash", { value: hash, writable: false, enumerable: false, configurable: true });
Object.defineProperty(__window, "blockKey", { value: blockKey, writable: false, enumerable: false, configurable: true });
module.exports = __window;
