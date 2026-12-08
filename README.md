<div align="center">
  <img src="src/public/logo.svg" width="96" height="96" alt="Git Time Machine logo">

  <h1>Git Time Machine</h1>

  <p>Explore any Git repository's history in your browser or inside VS Code.<br>
  Commit graph, diffs, blame, reflog, insights, time travel, and opt-in safe history editing. One command, zero dependencies.</p>

  <a href="https://github.com/nandhu-44/Git-Time-Machine/actions/workflows/ci.yml"><img src="https://github.com/nandhu-44/Git-Time-Machine/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="https://www.npmjs.com/package/git-tm"><img src="https://img.shields.io/npm/v/git-tm?color=f05133" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/git-tm"><img src="https://img.shields.io/npm/dm/git-tm?color=f05133" alt="npm downloads per month"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=nandhu-44.git-tm"><img src="https://img.shields.io/badge/VS%20Code-Marketplace-007acc" alt="VS Code Marketplace"></a>
  <a href="https://open-vsx.org/extension/nandhu-44/git-tm"><img src="https://img.shields.io/open-vsx/v/nandhu-44/git-tm?label=Open%20VSX&color=a60ee5" alt="Open VSX"></a>
  <img src="https://img.shields.io/node/v/git-tm?color=339933" alt="node version">
  <img src="https://img.shields.io/badge/dependencies-0-2ea44f" alt="zero dependencies">
  <img src="https://img.shields.io/npm/l/git-tm" alt="license">
  <a href="https://git-time-machine.js.org"><img src="https://img.shields.io/badge/docs-git--time--machine.js.org-0969da" alt="documentation"></a>
</div>

<br>

![Demo: time travel from main to another branch, stepping through every commit on the way, then the history of a few lines of a file back to when they were written](docs/img/demo.gif)

> **Full documentation:** the [guide](https://git-time-machine.js.org/guide.html) covers every feature, the VS Code extension, time travel, keyboard shortcuts and troubleshooting, and the [API reference](https://git-time-machine.js.org/api.html) every function, method and type of the JavaScript API.

## Install

### CLI (browser)

```bash
npm install -g git-tm
```

Or run it once without installing:

```bash
npx git-tm
```

With other package managers: `pnpm add -g git-tm` or `pnpm dlx git-tm`, `bun add -g git-tm` or `bunx git-tm`, and `yarn global add git-tm` (Yarn 1) or `yarn dlx git-tm` (Yarn 2 and newer).

Requires Node.js 18.3 or newer and `git` on your `PATH`.

### VS Code, Cursor, Windsurf & VSCodium

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=nandhu-44.git-tm) or [Open VSX](https://open-vsx.org/extension/nandhu-44/git-tm) (or download the `.vsix` from [GitHub Releases](https://github.com/nandhu-44/Git-Time-Machine/releases)):

```bash
code --install-extension nandhu-44.git-tm
```

- Open from the **Activity Bar** (with *Recent Commits* and *Stashes* views), the **Source Control** title bar, the **`Git TM`** Status Bar button, right-click any file for **File History**, select lines and right-click for **Line History**, or hover **inline blame** (`gitTm.inlineBlame`) to jump straight to a commit.
- **Open diff** shows a change in VS Code's own diff editor, and **Open in Editor** jumps back to the file. The view refreshes as soon as VS Code's Git sees a change, and tabs come back after a restart.
- Runs directly inside VS Code with no local server or port, so it works over **Remote SSH, WSL, Dev Containers, and Codespaces** — free forever, private repos included, no account, no telemetry.
- Read-only by default; turn on `gitTm.enableEditMode` in your **User** settings to enable safe history editing.

## Usage

Run it inside any repository (or any folder within one):

```bash
git-tm
```

Then open `http://localhost:7890`, or start it with `git-tm --open` to open the browser for you. Point it at another repository with `git-tm ../other-repo`.

It also works as a Git subcommand. Git runs any `git-<name>` program on your `PATH` as `git <name>`, so once installed you can type:

```bash
git tm
```

`git -C ../other-repo tm` works too. Use `git tm -h` for help: Git handles `git tm --help` itself and looks for a manual page instead.

While it runs, press `o` in the terminal to open the browser, `r` to restart the server (picks up repository changes), `h` to list these keys and `q` (or `Ctrl+C`) to stop.

| Option | Description |
| --- | --- |
| `-p, --port <number>` | Port to listen on (default `7890`; the next free port is used if it is busy) |
| `--host <address>` | Interface to bind (default `127.0.0.1`) |
| `-o, --open` | Open the browser once the server is running |
| `--no-avatars` | Do not load author avatars from GitHub or Gravatar |
| `--no-emails` | Hide author and committer email addresses, for example when sharing your screen |
| `--edit` | Allow changing history: reword, change author or date, squash, drop and revert (off by default; see [Edit mode](#edit-mode)) |
| `-v, --version` | Print the version |
| `-h, --help` | Print help |

## Features

**History**
- Commit graph with branch lanes, merges, and badges for the current branch, local and remote branches and tags
- Smooth on large repositories: the list is virtualised and history loads page by page as you scroll
- Show all branches or a single branch, tag or remote
- Uncommitted changes appear on top of `HEAD`, split into **staged** and **not staged** (with untracked files), like `git status`
- **Stashes** are listed in the sidebar; open one to see its changes against the commit it was made on

**Commits**
- Full message, author and committer, parents, and every branch and tag that contains the commit
- Unified or split diffs with word-level highlights, a hide-whitespace toggle and full-file context
- Syntax highlighting in diffs and the file viewer for common languages (JavaScript and TypeScript, Python, Go, Rust, C and C++, Java, Ruby, shell, HTML, CSS, JSON, YAML, SQL, Markdown, Dockerfiles), with no dependencies
- Merge commits can be diffed against any parent
- Open the commit on GitHub, GitLab or Bitbucket when the repository has a remote

**Browse and blame**
- Walk the file tree as it was at any commit
- View a file at any point in time, with `git blame` alongside, and step back to the version before the change that blame shows
- File history that follows renames
- Line history: click a line number (shift-click for a range) to see every commit that changed those lines, newest first, each with just their diff (`git log -L`), following the lines through renames
- Function history: when the picked lines are inside a function, method or class, follow the whole of it instead (like `git log -L :name:file`)

**Time travel (Compare)**
- Travel from any commit, branch or tag to any other, or to your working tree, and see exactly what changes
- Works in every direction: forward (commits applied), back in time (commits undone), or across branches (back to the common ancestor, then forward)
- Step through the journey one snapshot at a time with a slider or the arrow keys; the diff updates at each step
- Pick commits with a picker that searches like the search box (text, `author:`, `path:`, a commit id), with *Time travel* mode in History (click From, then To), from a commit's detail pane, or by shift-clicking a second commit
- *Direct* (`a..b`) or *since branch point* (`a...b`, like a pull request)

**Reflog**
- Recent `HEAD` movements: commits, checkouts, resets, rebases, merges and pulls
- Commits that are no longer on any branch or tag are marked *lost*, with copyable commands to recover them
- Read-only like everything else: git-tm shows the commands, you decide whether to run them

**Search**

| Query | Finds |
| --- | --- |
| `fix login` | Commit messages |
| `author:ada` | Commits by an author (name or email) |
| `path:src/app.js` | Commits that touched a path |
| `file:src/app.js` | One file's history, following renames |
| `code:parseConfig` | Commits that added or removed a string (`git log -S`) |
| `a1b2c3d` | Jumps straight to a commit |

**Insights**
- Activity heatmap for the past year, weekly rhythm by day and hour, and top contributors

**Everything else**
- Light and dark themes (follows your system by default)
- Notices when the repository changes on disk and offers to refresh; if the git-tm process stops, the page says so and reconnects when it is back
- Fetch all remotes with one click
- Keyboard shortcuts: `j`/`k` to move, `Enter` to open, `t` for time travel mode, `←`/`→` to step through a journey, `/` to search, `Esc` to close, `g h`/`g c`/`g r`/`g i` to switch views, `?` for help. Right-click a commit or a branch for quick actions such as copying the SHA or comparing
- Works on phones and tablets

## Edit mode

Start git-tm with `--edit` and the time machine can change the past:

```bash
git tm --edit
```

Every commit gets an **Edit** button (and an *Edit commit* item when you right-click it in History):

- **Reword** the message, **change the author**, or just **change the date**
- **Squash** a commit into its parent
- **Drop** a commit and its changes
- **Revert** a commit: adds a new commit that undoes it, without rewriting anything
- **Check out** a commit or a branch at it, **create a branch** or **tag** there, or **cherry-pick** it onto the branch you're on

Without `--edit`, each commit's **Commands** button (or *Git commands…* when you right-click it) lists the same actions as ready-to-copy `git` commands, so git-tm itself stays read-only.

![The Edit dialog: history edits (reword, change author or date, squash, drop, revert) and Git actions (check out, create branch, create tag, cherry-pick)](docs/img/edit.jpg)

Edit mode is built to be hard to regret:

- **Off by default.** Without `--edit`, git-tm stays read-only. It only works on a local address, never with `--host 0.0.0.0`.
- **Preview first.** You see the new timeline before anything changes: which commits get new IDs, the file changes, and who still has the old commits.
- **Everything can be undone.** Before each edit, git-tm saves a backup of the branch under `refs/git-tm/backups/`. Undo it from the toast or from the Reflog view, or restore it as a new branch if you've moved on since.
- **Your work stays safe.** Message, author and squash edits never touch your working tree. Drop and revert refuse if you have staged changes, and stop if anything conflicts, leaving everything as it was.
- **Pushed commits** can be rewritten only after a clear warning: it means a force-push and a different history for everyone else. git-tm never pushes for you.

Each edit is printed in the terminal with its backup id. Drop and revert need Git 2.40 or newer. git-tm keeps backups for your last 200 edits per repository and removes older ones automatically (`git for-each-ref refs/git-tm/backups/` lists them, `git update-ref -d <ref>` removes one).

## Use it from code

git-tm is also a library, with TypeScript types included:

```js
import { openRepo } from "git-tm";

const repo = await openRepo(".");
const { commits } = await repo.log({ ref: "main", limit: 20 });
const trip = await repo.range("v1.0.0", "main");
console.log(`${trip.addedCount} commits applied, ${trip.removedCount} undone`);
```

Entry points: `git-tm`, `git-tm/git`, `git-tm/server`, `git-tm/edit` and `git-tm/graph`. See the [API reference](https://git-time-machine.js.org/api.html) for every function, method and type, with examples.

## Privacy and safety

- Everything runs locally. The server binds to `127.0.0.1` and rejects requests for other host names, so other websites cannot read your repository.
- Read-only by default. Git Time Machine never checks out, commits or rewrites anything unless you start it with `--edit`, and even then only after a preview, with a backup you can undo. The only command that touches the network is **Fetch**, and only when you press it.
- Author avatars are loaded from GitHub (for `users.noreply.github.com` addresses) or Gravatar. Use `--no-avatars` to keep everything offline; initials are shown instead.

## How it works

`git-tm` starts a small HTTP server built on Node's standard library. It asks `git` for machine-readable output (for example `git log --format=...`, `git diff --raw -z`, `git blame --porcelain`), so it works with every Git feature your installed `git` supports: worktrees, submodules, SHA-256 repositories, `.mailmap` and more. The interface is plain HTML, CSS and JavaScript modules, with no framework and no build step.

```
src/
  cli.js           command-line entry point
  index.js         JavaScript API
  server.js        HTTP server and JSON API
  git.js           git commands and output parsing
  public/          the web interface
    js/graph.js    commit graph layout
    js/diff.js     diff rendering
  types/           TypeScript declarations
test/              node:test suites
```

## Contributing

Contributions are welcome! There is nothing to install or build:

```bash
git clone https://github.com/nandhu-44/Git-Time-Machine.git
cd Git-Time-Machine
node src/cli.js .
```

Run the tests with `npm test`. Questions and ideas are welcome in [Discussions](https://github.com/nandhu-44/Git-Time-Machine/discussions). See [CONTRIBUTING.md](CONTRIBUTING.md) for how the project is organised, its principles and how to send a pull request.

## Background

Git Time Machine started at [FOSS Hack 2025](https://fossunited.org/fosshack/2025). Version 1 is a complete rewrite focused on speed, a clean interface and deeper Git features.

## License

[MIT](LICENSE)
