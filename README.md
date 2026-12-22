# run-in-terminal

Adds a "Run in terminal" action to fenced code blocks in `sh`, `bash`, `zsh` or `shell` inside OpenCode Desktop. Commands run in one plugin-owned pty, in sequence, and the output shows inline under the code block. The side terminal opens only on demand.

## How it works

- The pty id is kept in the plugin store (`[[stores]] runner`), so the sequence survives a window reload.
- Running never steals the side panel: if no pty exists, one is created through `POST /api/experimental/session/<id>/terminal` with a minimal body, without opening a tab.
- The command is wrapped with `__RUN_START__` and `__RUN_DONE__<exit>` markers, and the pty snapshot is polled to capture the output between them.
- The code block renderer shows the original code plus an output box with the captured text, the exit code and an **Open terminal** button.
- If the output stops changing while the process still runs, the box shows "waiting for input" and a toast offers an Open terminal action; the plugin keeps following the terminal until the script ends.
- Shell fences only: plain text or markdown blocks never get the action.

## Activation

Desktop loads GUI plugins from `~/.config/opencode/plugins`. Approve `server-write` and `terminal` when the app asks.

## Diagnostics

Failures become a persistent error toast; **Copy error** brings the session, listed ids, saved pty, terminal POST status and id, snapshot state and stack.

## Verified

- `node --check init.js` clean.
- Stub test (6 cases): saved pty runs without opening a tab, renderer with terminal button, no output keeps the default render, POST creates a pty without a tab, waiting warns and follows on demand, snapshot failure does not crash the action.
- Headless GUI render with the app binary: plugin loads with no runtime errors.

## License

MIT. See [LICENSE](LICENSE).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the expected template of each contribution type.
