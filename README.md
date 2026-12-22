# run-in-terminal

Adds a "Run in terminal" action to fenced code blocks in `sh`, `bash`, `zsh` or `shell` inside OpenCode Desktop. The command goes into the session's integrated terminal, in sequence on the same pty.

## How it works

- The pty id is kept in the plugin store (`[[stores]] runner`), so the sequence survives a window reload.
- The terminal list comes from the server through the API (`GET /api/experimental/session/<id>/terminal`).
- If the saved pty still exists, it calls `Terminal.Select` to bring the tab forward and writes to it.
- If the tab was closed, `Select` fails; the plugin calls `Terminal.OpenAsync` (which opens the tab even when the POST times out), waits for it to appear in the list, saves the new id, clears and writes.
- With no tab available it shows an error with a trace. It never runs the command in a hidden shell.
- On a freshly opened tab it waits 600 ms, clears the screen and writes; if the write arrives early, the tty queues it and the shell runs it later.

## Activation

Desktop loads GUI plugins from `~/.config/opencode/plugins`. Approve `server-write` and `terminal` when the app asks.

## Diagnostics

Failures become a persistent error toast; **Copy error** brings the session, listed ids, saved pty, `OpenAsync` return, `Select` result, chosen id and stack.

## Verified

- `node --check init.js` clean.
- Stub test (6 cases): opens and persists the id, reuses with Select, recreates after the tab closes, shows an error when no tab appears, no session, and exception with trace.

## Screenshots

The action button beside Copy in a code block:

![Run in terminal button in a code block](docs/screenshots/code-block-action.png)

The desktop session it renders in:

![OpenCode Desktop session](docs/screenshots/session.png)

The command's real output, rendered as a terminal:

![Deploy demo output](docs/screenshots/result.png)

## License

MIT. See [LICENSE](LICENSE).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the expected template of each contribution type (bug, feature, code, documentation).
