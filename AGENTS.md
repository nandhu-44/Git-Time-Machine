# Git Time Machine (`git-tm`)

Zero-dependency local web UI and Node.js API for exploring Git history (commit graph, diffs, blame, reflog, insights, and time travel), with an opt-in edit mode (`--edit`) for changing history safely. Node.js >= 18.3, plain ES modules, no build step, MIT.

## Commands

- `npm test` — Run all `node:test` suites (must pass before finishing any change).
- `node src/cli.js .` — Run locally on this repo (`http://localhost:7890`).
- `npm pack --dry-run` — Verify package contents and tarball size.
- `node vscode/build-vsix.mjs` — Build the VS Code extension (`git-tm-<version>.vsix`).

## Architecture

Browser (`api()` in `src/public/js/ui.js`) -> HTTP route (`src/server.js`) -> `Repo` method (`src/git.js`) -> `git` CLI.

- `src/git.js` — `Repo` class and `git()` runner (NUL/record-separated output, LRU cache for immutable objects).
- `src/edit.js` — Edit mode engine: plan (no side effects), apply (compare-and-swap), backups and undo. The only module that changes refs or the working tree.
- `src/server.js` — `createApiHandler()` (transport-agnostic JSON API: routes, validation, edit tokens) and `createServer()` (`node:http`: loopback Host check, strict CSP, CSRF header check, static files). Edit routes only with `--edit`.
- `src/cli.js` — CLI arg parsing (`node:util` `parseArgs`), startup, interactive TTY shortcuts.
- `src/index.js` & `src/types/*.d.ts` — Public JS API and TypeScript declarations.
- `src/public/` — Vanilla ESM frontend (`app.css`, `index.html`, `js/{main,history,compare,detail,diff,highlight,graph,reflog,insights,lines,functions,route,patch,edit,ui}.js`).
- `test/` — `node:test` suites using throwaway git repos from `test/fixture.js`.
- `docs/` — Static GitHub Pages site (`git-time-machine.js.org`).
- `vscode/` — VS Code extension (not in the npm package). `vscode/e2e/` runs the extension inside a real VS Code in CI (`@vscode/test-electron`, installed only in that job). `extension.cjs` serves `src/public` in a webview and answers its API calls over `postMessage` with `createApiHandler()`; `webview-bridge.js` is the page side; `webview-html.cjs` rewrites asset URLs and adds the webview CSP; `line-map.cjs` matches editor lines to the last commit's for Open Line History; `build-vsix.mjs` packages `git-tm-<version>.vsix` with the root version. Released from the same tag as npm.

## Non-Negotiable Rules

- **Zero runtime dependencies.** Use only Node stdlib and built-in browser APIs. No bundlers, frameworks, or build steps.
- **Read-only by default.** Outside edit mode, never run git commands that mutate history, refs, or the working tree (`git fetch` is the only network write).
- **Edit mode is opt-in and contained.** All mutations live in `src/edit.js` and only run when started with `--edit` on a loopback host, or in the VS Code extension when `gitTm.enableEditMode` is on in user (not workspace) settings. Every edit is planned without side effects (`commit-tree`, `merge-tree --write-tree`), previewed, applied with a compare-and-swap on the branch tip (`update-ref <ref> <new> <old>`), and backed up under `refs/git-tm/backups/<id>` so it can be undone. Never move refs any other way, never touch the index or working tree for tree-preserving edits, and refuse rather than risk losing staged or uncommitted work.
- **Escape & validate everything.**
  - Git: pass user revisions through `checkRev()`, paths through `checkPath()`, and place paths after `--`. Always use machine-readable flags (`-z`, `--format=...%x00...%x1e`).
  - UI: render all dynamic content with the `html` tagged template from `src/public/js/ui.js`. Use `raw()` only for trusted HTML you constructed yourself.
  - Server: preserve loopback Host validation, strict CSP, and `x-git-tm: 1` header check on `POST` routes.
- **Avoid ad-blocker URL patterns.** Never name API routes/params like `/api/log?ref=...` (EasyPrivacy blocks them; use `/api/history?rev=...` etc.).
- **Keep pure modules Node-importable.** Guard browser globals (`typeof document !== "undefined"`) in shared modules like `ui.js`, `graph.js`, and `highlight.js` so `node:test` can import them directly.
- **Keep `src/types/*.d.ts` and `src/index.js` in sync** whenever adding or changing public `Repo`, server, or graph exports.
- **Performance on large repos.** Paginate/virtualise lists, highlight only rendered lines, skip very long lines, and avoid full-history walks per request.
- **Cross-platform & themes.** Must work on Linux, macOS, and Windows; support both light and dark themes (`:root`, `:root[data-theme="dark"]`, and `prefers-color-scheme: dark`).

## Code Style & More Context

- Plain ESM, 2-space indent, double quotes, semicolons. Comment *why*, not *what*.
- Add `node:test` coverage for every bug fix, new `Repo` method, API route, or pure frontend module.
- For deeper guidelines, see `CONTRIBUTING.md` and `SECURITY.md` when relevant.
