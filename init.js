const plugin = require("@opencode/plugin");

const LANGUAGES = ["sh", "bash", "zsh", "shell"];
const LIST_POLLS = 40;
const POLL_MS = 100;
const SHELL_WAIT_MS = 600;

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

module.exports = plugin.defineWindow((ctx) => {
  const Terminal = ctx.GetService("Terminal");
  const Server = ctx.GetService("Server");
  // O id do pty fica salvo no store do plugin: a mesma aba recebe os comandos
  // em sequência, mesmo depois de recarregar a janela.
  // O store pode não estar disponível na metade de UI; nesse caso o id vive só
  // na memória da janela.
  let runner = null;
  let memoryPtyId = "";
  try {
    runner = ctx.GetService("Store").Value("runner", { ptyId: "" });
  } catch (error) {
    runner = null;
  }
  const getPtyId = () => {
    try {
      const saved = runner && runner.Get();
      return (saved && saved.ptyId) || memoryPtyId;
    } catch (error) {
      return memoryPtyId;
    }
  };
  const setPtyId = (id) => {
    memoryPtyId = id;
    try {
      if (runner) runner.Set({ ptyId: id });
    } catch (error) {
      // Sem persistência: fica só na memória.
    }
  };

  const listTerminals = async (sessionId) => {
    const response = await Server.RequestAsync(
      "GET",
      "/api/experimental/session/" + sessionId + "/terminal"
    );
    const body = response.json || {};
    const data = body.data || body;
    return Array.isArray(data) ? data.map((item) => item.id).filter(Boolean) : [];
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

  const info = (title, description) => {
    try {
      ctx.GetService("Toast").Info(title, description);
    } catch (error) {
      // Sem toast disponível.
    }
  };

  ctx.AddCodeBlockAction({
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
        const savedId = getPtyId();
        diag.push("pty salvo: " + (savedId || "nenhum"));

        let ids = [];
        try {
          ids = await listTerminals(sessionId);
        } catch (error) {
          diag.push("GET terminals: " + String((error && error.message) || error));
        }
        diag.push("api List: " + safeJson(ids));

        let pty = savedId && ids.indexOf(savedId) >= 0 ? Terminal.Attach(savedId) : null;
        let fresh = false;

        if (pty && pty.Running()) {
          // Select traz a aba à frente; se ela foi fechada, ele falha e criamos outra.
          try {
            if (typeof Terminal.Select !== "function") throw new Error("Select indisponível");
            Terminal.Select(sessionId, pty.Id, true);
            diag.push("Select: ok");
          } catch (error) {
            diag.push("Select: " + String((error && error.message) || error));
            pty = null;
          }
        }

        if (!pty || !pty.Running()) {
          // OpenAsync abre a aba mesmo quando o POST estoura timeout.
          const before = ids.slice();
          try {
            const opened = await Terminal.OpenAsync(sessionId);
            diag.push("OpenAsync: " + safeJson(opened));
          } catch (error) {
            diag.push("OpenAsync erro: " + String((error && error.message) || error));
          }
          let newId = null;
          for (let attempt = 0; attempt < LIST_POLLS && !newId; attempt++) {
            await wait(POLL_MS);
            try {
              ids = await listTerminals(sessionId);
            } catch (error) {
              // Mantém a última lista conhecida.
            }
            newId = ids.find((id) => before.indexOf(id) < 0) || null;
          }
          diag.push("id novo: " + newId);
          if (newId) {
            pty = Terminal.Attach(newId);
            setPtyId(newId);
            fresh = true;
          }
        }

        if (!pty || !pty.Running()) {
          report("Terminal não abriu", "Nenhuma aba de terminal apareceu.", diag);
          return;
        }

        if (fresh) {
          // Dá tempo do shell recém-aberto assumir o terminal; mesmo que a
          // escrita chegue antes, o tty enfileira e o shell executa depois.
          await wait(SHELL_WAIT_MS);
          pty.Write("clear\n");
          await wait(80);
        }
        pty.Write(code);
        info("Comando enviado ao terminal", code.trim().split("\n")[0]);
      } catch (error) {
        diag.push("stack: " + ((error && error.stack) || error));
        report("Falha no Rodar no terminal", String((error && error.message) || error), diag);
      }
    },
  });
});
