# Repository Instructions

## Git workflow (required)

- **Every new change must be committed and pushed to the remote repository
  (`origin`) before the task is considered done.** Do not leave work sitting
  uncommitted in the working tree at the end of a session.
- Commit messages: short imperative summary of what changed.
- Only stage files relevant to the change. This repo contains unrelated
  uncommitted work in other directories (Python files, `tools/`, `docs/`,
  `probe_results/`, etc.) — never sweep those into a commit unless explicitly
  asked.

## Project layout

- `zuli-go/` — Golang module (`github.com/lsanwick/zuli-go`): BLE library for
  Zuli smart plugs, `internal/hub` (scan/connect/sync/SSE), `cmd/zuliserver`
  (REST API + embedded React UI, single binary), `web/` (React + Vite +
  TypeScript + Tailwind 4 + Mantine frontend).
- Frontend commands run from `zuli-go/web/`: `pnpm lint` (oxlint),
  `pnpm test` (vitest), `pnpm build:go` (builds UI into
  `zuli-go/cmd/zuliserver/webui/`; built assets are gitignored).
- Server dev loop: `pnpm build:go` in `web/`, then `go build -o /tmp/zuliserver
  ./cmd/zuliserver` from `zuli-go/`, restart the binary (default port 8737).
- API contract lives in `zuli-go/api/openapi.yaml`; keep it in sync with
  `cmd/zuliserver` handlers.

## Hardware safety

- Never run BLE clients (zulictl, zuliscan, zulitui, zuliserver) concurrently
  with `tools/probe_send.py` — only one BLE connection at a time.
- When live-testing against a plug, leave it in a benign end state
  (disconnected; power off unless the test requires otherwise).