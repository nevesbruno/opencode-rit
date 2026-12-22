# run-in-terminal

Adds a "Run in terminal" action to fenced code blocks in `sh`, `bash`, `zsh` or `shell` inside OpenCode Desktop. Commands go to one terminal owned by the plugin, in sequence, and the output shows inline under the code block.

## How it works

- The pty id is kept in the plugin store (`[[stores]] runner`), so the sequence survives a window reload.
- The terminal list comes from the server through the API; if the saved pty is gone, `Terminal.OpenAsync` opens a tab (even when its POST times out).
- The command is wrapped with `__RUN_START__` and `__RUN_DONE__<exit>` markers, and the pty snapshot is polled to capture the output between them.
- The code block renderer shows the original code plus an output box with the captured text, the exit code and an **Open terminal** button.
- If the output stops changing while the process still runs, it flags "waiting for input" in the box and shows a toast with an Open terminal action.
- With no tab available it shows an error with a trace. It never runs the command in a hidden shell.

## Activation

Desktop loads GUI plugins from `~/.config/opencode/plugins`. Approve `server-write` and `terminal` when the app asks.

## Diagnostics

Failures become a persistent error toast; **Copy error** brings the session, listed ids, saved pty, `OpenAsync` return, `Select` result, chosen id, snapshot status and stack.

## Verified

- `node --check init.js` clean.
- Stub test (5 cases): capture between markers, renderer with terminal button, no output keeps the default render, stalled output flags waiting and toasts, snapshot failure does not crash the action.
- Headless GUI render with the app binary: plugin loads with no runtime errors and the action appears on code blocks.

## License

MIT. See [LICENSE](LICENSE).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the expected template of each contribution type.
