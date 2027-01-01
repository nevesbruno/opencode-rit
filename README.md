# run-in-terminal

Runs shell code blocks from OpenCode Desktop in the session's terminal and shows the output inline, without stealing focus.

## Flow

- Fences in `sh`, `bash`, `zsh` or `shell` render with a play button and a copy button.
- Play starts a server-side pty and runs the whole block in it: sequential commands share the same cwd and environment. No terminal tab opens at this point.
- When the script ends, the pty hands over to an interactive shell instead of exiting, so the tab stays open with the final output.
- The result (exit code and output tail) is sent to the agent as a synthetic message with `resume: true`, so the agent picks it up and reacts right away.
- An output box under the block shows the live output, the exit code, an **Open terminal** button and a copy button for the output.
- **Open terminal** reuses the pty's tab and focuses it. If the pty is gone, a toast offers to re-run the script or open a new terminal instead of silently opening a bare one.
- Closing the terminal tab ends the script in this app (the pty dies with the tab). The box then shows "terminal closed" and keeps the output it had.
- When the script looks like it is waiting for input (cursor idle on a prompt, or a question line), a toast offers to reply inline or open the terminal, and the box shows a reply field. Tracking continues and shows what is typed until the script ends.
- Answering inline writes to the pty without opening a tab. Since this app ends the script when its terminal tab closes, the inline field is the safe way to answer.
- Failures become a persistent error toast; **Copy error** carries the session, status, terminal id, snapshot state and stack.

![Block toolbar](docs/screenshots/block-toolbar.png)

![Output box](docs/screenshots/output-box.png)

## How it works

- `Terminal.Create` starts the pty on the server without opening a tab; only `Terminal.Select(..., true)` gives the terminal focus.
- The script runs in a subshell; its exit code is written to a small file under `<session>/.opencode/run-in-terminal/` that the plugin reads, so nothing extra is printed in the terminal. The shell then `exec`s an interactive session to keep the tab alive.
- Waiting is detected from an idle cursor on a prompt, a question line, or an idle shell/interactive foreground process.
- On exit the plugin posts the summary to `POST /api/session/<id>/synthetic`; nothing is injected while the script is still running.
- Output comes from the pty snapshot (`GET /api/experimental/persistent-pty/<id>/snapshot`), stripped of ANSI codes.
- The plugin never writes to the pty on its own: the terminal shows only what the script prints. The inline reply field writes exactly what you submit, through `PtySession.Write`.
- The pty is resized to 100x40 right after creation so output wraps less. A run whose terminal was never opened is closed when it ends; one that was opened keeps its shell, so the tab stays.
- Live state lives in `Store.Memory`, which survives a hot reload and resets when the app restarts. After a reload, runs that were in flight show as "tracking lost" and can still be opened in the terminal.
- Registering `AddCodeBlock` also hides the native copy/action row, so the block renders its own toolbar.

## Activation

Desktop loads GUI plugins from `~/.config/opencode/plugins`. Approve `server-write` and `terminal` when the app asks.

## Diagnostics

Failures become a persistent error toast; **Copy error** brings the session, status, terminal id, snapshot state and stack.

## Verified

- `node --check init.js` clean.
- Stub test (13 cases): shell fences only, run without opening a tab, waiting toast with inline reply and continued tracking, closed tab reopened, lost terminal offers a re-run, snapshot failure with copyable trace, pty gone during read ends without an error toast, exit code read from the wrapper file with the tab kept alive, pty death shows "terminal closed" without an error, wrapper refuses a symlink at `.opencode/run-in-terminal`, block keys differ for different blocks, wrapper stops when the exit directory cannot be created, run action visible without hover.
- Headless GUI render with the app binary: toolbar and output box render with no runtime errors.

## License

MIT. See [LICENSE](LICENSE).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the expected template of each contribution type.
