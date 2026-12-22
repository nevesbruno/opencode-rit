# Contributing

Thanks for your interest. One topic per issue or pull request, always.

## Before you open

- Search for an existing issue or PR on the same topic.
- For behavior changes, open the issue first and agree on the scope.

## Templates by type

### Bug

Title: `bug: <one-line symptom>`

```markdown
## What happened

## What you expected

## Steps to reproduce
1.
2.

## Environment
- OpenCode Desktop: (version under Help > About)
- Plugin: (commit or version)

## Evidence
(trace copied from the "Copy error" toast, log or screenshot)
```

### Feature

Title: `feat: <one-line capability>`

```markdown
## Problem

## Proposal

## Alternatives considered

## Impact
(who uses it, what changes in the flow)
```

### Code (pull request)

Conventional title: `fix:`, `feat:`, `refactor:` or `docs:`.

```markdown
## What changes

## Why

## How I tested
- node --check init.js
- node tests/run-in-terminal.test.js

## Checklist
- [ ] The stub test covers the new case
- [ ] README updated if behavior changed
- [ ] No secret, token or personal path in the diff
```

### Documentation

Title: `docs: <fixed section>`

```markdown
## What was wrong

## What changes

## Where
```

## Project standards

- CommonJS, no runtime dependencies.
- Every visible failure must carry a copyable trace in the toast.
- Run `node tests/run-in-terminal.test.js` before opening a PR.

## Flow

1. Fork and create the branch `type/topic`.
2. Commit with a conventional message.
3. Open the PR filling in the template above.
