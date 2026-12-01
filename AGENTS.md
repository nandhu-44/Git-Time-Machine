# Git Time Machine (`git-tm`)

Zero-dependency local web UI and Node.js API for exploring Git history (commit graph, diffs, blame, reflog, insights, and time travel). Node.js >= 18.3, plain ES modules, no build step, MIT.

## Commands

- `npm test` — Run all `node:test` suites (must pass before finishing any change).
- `node src/cli.js .` — Run locally on this repo (`http://localhost:7890`).
- `npm pack --dry-run` — Verify package contents and tarball size.

## Architecture

Browser (`api()` in `src/public/js/ui.js`) -> HTTP route (`src/server.js`) -> `Repo` method (`src/git.js`) -> `git` CLI.

- `src/git.js` — `Repo` class and `git()` runner (NUL/record-separated output, LRU cache for immutable objects).
- `src/server.js` — `node:http` server, JSON API, loopback Host check, strict CSP, CSRF header check.
- `src/cli.js` — CLI arg parsing (`node:util` `parseArgs`), startup, interactive TTY shortcuts.
- `src/index.js` & `src/types/*.d.ts` — Public JS API and TypeScript declarations.
- `src/public/` — Vanilla ESM frontend (`app.css`, `index.html`, `js/{main,history,compare,detail,diff,highlight,graph,reflog,insights,ui}.js`).
- `test/` — `node:test` suites using throwaway git repos from `test/fixture.js`.
- `docs/` — Static GitHub Pages site (`git-time-machine.js.org`).

## Non-Negotiable Rules

- **Zero runtime dependencies.** Use only Node stdlib and built-in browser APIs. No bundlers, frameworks, or build steps.
- **Read-only.** Never run git commands that mutate history, refs, or the working tree (`git fetch` is the only network write).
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
