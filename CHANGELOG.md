# Changelog

All notable changes to git-tm. Each version is on [npm](https://www.npmjs.com/package/git-tm) and has a [GitHub release](https://github.com/nandhu-44/Git-Time-Machine/releases).

## v2.7.1: Function history and blame fixes

_Released 2026-12-08_

#### Fixes
- **Function history:** very long minified lines are skipped so picking a line in a bundle no longer stalls, and braces in multi-line JavaScript template literals or flush-left lines in Python triple-quoted strings no longer end a function early.
- **Blame:** stepping back to "before this change" ignores late responses if you already navigated away.

## v2.7.0: Function history

_Released 2026-12-08_

#### New
- **Function history:** when the lines you pick are inside a function, method or class, a second button, *History of `name()`*, follows the whole of it: line history over all of the function's lines, as `git log -L :name:file` does. Functions are found in JavaScript and TypeScript (including methods, arrow functions and class fields), Python, Go, Rust, C and C++, Java, C#, Kotlin, Swift, PHP, Ruby and shell, by their header line and where their body ends. git's own way of finding functions misses indented JavaScript unless a repository sets it up.
- **Time travel picker:** the commit picker next to From and To searches like the search box: text, `author:`, `path:`, `file:`, `code:` or a commit id (it only matched commit messages before). Commits show their author and date, **Show more** goes further back, and the arrow keys and Enter choose.
- **API reference:** a new [API page](https://git-time-machine.js.org/api.html), generated from the TypeScript declarations: every function, method, constant and type, with its signature, parameters, return type, an example and where it's declared, and a sidebar with search. The declarations gained `@param`, `@returns` and `@example` tags, so editors show the same. The guide moved to the same layout, and the home page has a section on using git-tm as a library.
- **Docs:** install and run commands have tabs for npm, pnpm, yarn and bun (the choice is remembered across pages), and the README lists them too.

#### Fixes
- **JavaScript API:** `checkRev` is exported from `git-tm`, as its type declarations already said. `EDIT_OPS` (from `git-tm/edit`) has a type declaration.
- **Phones:** the search box was squeezed to an empty sliver next to the tabs. It's a magnifier now that opens across the bar, and shows when a search is on; the bar no longer scrolls sideways.

#### VS Code
- Lines picked in a file (and blame turned on) come back after VS Code restarts, like the rest of the view.
- **Open Function History in Git Time Machine:** from the editor's right-click menu or the Command Palette, for the function around the cursor. It uses the language's own outline (the same symbols as the Outline view), and the heuristic above for languages without one. Uncommitted edits are handled as in Open Line History.

## v2.6.0: Blame before this change

_Released 2026-12-04_

#### New
- **Blame: before this change.** The commit blame shows is often just a reformat or a rename. Each blame entry now has an arrow that opens the file as it was just before that commit, with the same line picked and blame still on, so you can keep stepping back through older versions of the code. It follows renames, and Back returns to where you were. Blame is also kept in the address (`?blame=1`), so links and Back keep it.
- **JavaScript API:** `blame()` also returns `orig` (each line's number in its commit) and, for each commit, `path`, `previous` (the parent and the file's name there) and `boundary`.

#### Fixes
- **Line history:** the file bar stays at the top while you scroll a file, so *History of lines…* is in reach after picking lines far down a long file.
- **Line history:** picking a line no longer moves the code under the pointer when the button wraps the file bar onto a second row in a narrow panel (Safari; Chrome and Firefox already kept it still), so a shift-click lands on the line you meant.

#### Notes
- A new demo for the README and the website: time travel across branches, then line history.

## v2.5.1: Diff highlight fixes

_Released 2026-12-04_

#### Fixes
- Word highlights in diffs no longer break emoji: when two emoji shared their first half, the highlight landed in the middle of a character and showed as two broken glyphs.
- Accented and non-Latin words are highlighted whole in diffs, like other words (`café` → `cafés` used to mark only the `s`).

#### Notes
- The diff parser and word diff moved to `src/public/js/patch.js`, which has no DOM, and have tests now (`test/diff.test.js`), as do more search query cases.

## v2.5.0: Line history

_Released 2026-12-04_

#### New
- **Line history:** in a commit's *Files* tab, click a line number (or click one and shift-click another for a range), then *History of lines…*. You get every commit that changed those lines, newest first, each with a diff of just those lines. It follows them back through renames and moves (it uses `git log -L`), and the oldest commit, at the bottom, is where they first appeared. *View in file* opens the file as a commit left it, with the same lines picked; `j` / `k` move between commits and Esc goes back to the file. The picked lines stay in the address, so links and Back keep them.
- **JavaScript API:** `lineHistory({ rev, path, start, end, skip, limit })`.

#### VS Code
- **Open Line History in Git Time Machine:** select some lines and pick it from the editor's right-click menu or the Command Palette, or click *Line History* in the inline blame hover. Uncommitted and unsaved edits are fine: the selection is first matched to the same lines in the last commit, so the history follows the lines you picked, and the page says when their numbers differ.

#### Fixes
- Files and branches with a `%` in their name open from links and the address bar. Their names were decoded twice, which failed.

## v2.4.1: Clickable tabs and links in VS Code

_Released 2026-12-04_

#### Fixes
- **VS Code:** clicking now works everywhere it does in the browser: the History, Compare, Reflog and Insights tabs, a commit's *Changes* and *Files* tabs, folders and breadcrumbs in *Files*, parent and other commit links, *To HEAD* and *To working tree*, the close button, the logo, and the *Stashes* and *Uncommitted changes* items in the sidebar. VS Code cancels clicks on links inside a webview, so until now these only worked through keyboard shortcuts like `g h` and `g r`.
- **VS Code:** a clicked tab or link no longer gets a yellow outline. Keyboard focus still shows one, in your theme's focus colour.

## v2.4.0: Git actions, stashes, staged changes and a native VS Code feel

_Released 2026-12-03_

#### New
- **Stashes** are listed in the sidebar (and in VS Code's Git Time Machine view). Opening one shows its changes against the commit it was made on; git-tm never applies or drops them.
- **Staged and not staged:** the uncommitted-changes row says "2 staged · 3 not staged", and opening it shows the two groups like `git status`, with untracked files under *Not staged*. Time travel to the working tree still shows everything together.
- **Git actions in edit mode:** *Check out* a commit or a branch at it, *Create branch*, *Create tag* and *Cherry-pick* onto the branch you're on. Like the history edits, each is previewed, backed up and undoable from the toast or *Edits by git-tm*. Checkout is refused while tracked files have changes.
- **Commands** on every commit (and *Git commands…* in the right-click menu): the same actions as `git` commands to copy, so read-only mode stays read-only. In VS Code a command can also be typed into a terminal for the repository; it only runs when you press Enter.
- **JavaScript API:** `INDEX` for staged comparisons (`files("HEAD", INDEX)`, `files(INDEX, WORKTREE)`), and `info()` now returns `stashes`, `staged`, `unstaged` and `untracked`.

#### VS Code
- **Open diff** shows a changed file in VS Code's own diff editor (the working tree side is the real, editable file).
- A **Git Time Machine icon** of its own in the Source Control title bar and the Activity Bar, instead of VS Code's history icon.
- **A redesigned sidebar:** native buttons for History, Compare & Time Travel, Reflog, Insights and File History, plus *Recent Commits* and *Stashes* views. The Source Control panel gets a small collapsed launcher.
- **Live updates:** the view refreshes as soon as VS Code's Git reports a change, with slower polling only as a fallback.
- **Tabs come back** after VS Code restarts.
- **Roomier layout in narrower editors:** the branch panel slides out from the menu button below 1300 px, and the commit pane uses tighter type.

#### Fixes
- Branch and tag badges in *Contained in* and at the top of a commit wrap onto more lines instead of running off the edge.
- A commit's branch and tag badges no longer go stale after branches or tags change (the commit was cached together with them).

#### Notes
- Extension tests now run inside a real VS Code in CI, and `extension.cjs` is also tested against a stand-in for VS Code in `npm test`.

## v2.3.0: Hide emails, file history fixes and VS Code theme

_Released 2026-12-03_

#### New
- **Hide emails:** `--no-emails` on the command line, or the `gitTm.showEmails` setting in VS Code (on by default). Emails are replaced before they reach the page, so they don't show in History, commit details, Insights or blame. Emails written inside commit messages are still shown.
- **`file:` search** shows one file's history and follows renames (`path:` doesn't follow them).

#### Fixes
- **History on a file in a commit's Changes tab** now works. A second click handler was clearing the filter the button had just set.
- **History buttons** close the open commit, so the filtered list is visible in narrow editors where the commit covered it.
- **VS Code:**
  - *Open File History* reaches a panel that's still loading.
  - It finds the right file when the path goes through a symlink or the drive letter's case differs.
  - It works when a diff or the Git Time Machine tab has focus.
  - It follows renames.
- **VS Code look:**
  - The panel uses VS Code's theme colours and fonts, without the extra side padding VS Code adds by default.
  - The file viewer's toolbar wraps instead of squeezing the line count.

## v2.2.1: VS Code extension display name

_Released 2026-12-02_

- Renamed the VS Code extension display name to **Git TM (Git Time Machine)**.

## v2.2.0: VS Code sidebar, inline blame & Open in Editor

_Released 2026-12-02_

#### New (VS Code extension)
- **Activity Bar view** with quick links to History, Compare and Time Travel, Reflog, Insights, the active file's history and the edit-mode setting. The same links appear in the Source Control sidebar.
- **Status Bar button** to open Git Time Machine (`gitTm.showStatusBarItem`, on by default).
- **Inline blame** for the line under the cursor, with links to open the commit or the file's history (`gitTm.inlineBlame`, off by default). It blames what's in the editor, so unsaved changes show as uncommitted instead of pointing at the wrong commit.
- **Open in Editor** from a commit's changes and from the file viewer.

#### Security
- The inline blame hover escapes the author and subject, and can only run Git Time Machine's own two commands, so a crafted commit can't add links to other commands.
- *Open in Editor* refuses paths and symlinks that lead outside the repository.

## v2.1.1: VS Code Marketplace listing

_Released 2026-12-02_

- Updated the VS Code extension display name to **Git Time Machine — Git Graph & History** and refined its Marketplace description and keywords.

## v2.1.0: VS Code extension

_Released 2026-12-02_

#### New
- **VS Code extension:** Git Time Machine in an editor tab, from the Source Control title bar, the Command Palette, or *Open File History in Git Time Machine* on any file. It answers the page directly inside VS Code, with no local server or port, so it works over Remote SSH, WSL and Codespaces. It follows VS Code's light or dark theme. It is read-only unless `gitTm.enableEditMode` is on in your user settings.
- **JavaScript API:** `createApiHandler(repo, options)` runs the JSON API without HTTP, the same handler `createServer()` uses.
- The terminal shows the repository's remotes at startup, with any credentials in their URLs left out.
- **Right-click menu in the Reflog view:** open a commit, compare it with HEAD, copy its SHA or the command to recover a lost commit.
- **`e`** opens the Edit dialog for the selected commit in edit mode.

#### Fixes
- Recovery commands in the Reflog view use the full commit hash, so they can't match the wrong object in large repositories.
- Keyboard shortcuts no longer act on the views behind an open Edit dialog.
- *Expand all* switches to *Collapse all* once every file is open, and Compare refreshes after an edit.
- No more "repository changed on disk" banner caused by git-tm's own edits when a background check overlapped them.

#### Notes
- git-tm keeps backups for your last 200 edits per repository and removes older ones automatically.

## v2.0.0: Edit mode

_Released 2026-12-01_

The time machine can now change the past, if you ask it to. git-tm stays read-only unless you start it with `--edit`.

#### New
- **Edit mode** (`git tm --edit`): every commit gets an Edit menu to **reword** it, **change the author**, **change the date**, **squash** it into its parent, **drop** it, or **revert** it with a new commit.
- **Preview the new timeline** before anything changes: which commits get new IDs, the file changes at the branch tip, and which branches and tags keep the old commits.
- **Undo anything:** each edit backs up the branch under `refs/git-tm/backups/`. Undo from the toast or from *Edits by git-tm* in the Reflog view, or restore the old timeline as a new branch.
- **Terminal audit log:** every edit is printed where git-tm runs, with its backup id.
- **Right-click menus** on commits (open, time travel from or to, compare to HEAD, copy SHA or subject, edit) and on branches and tags (view history, compare, copy name). They also open from the keyboard with Shift+F10 or the Menu key.
- **Request log in the terminal:** each view you open (history, commit, compare, blame, reflog, insights) is printed with its timing, and errors with their reason.
- **`r` in the terminal** restarts the server on the same port and re-reads the repository.
- **Mode banner:** a yellow banner while edit mode is on, and a dismissible hint about `--edit` in read-only mode.
- **JavaScript API:** `planEdit`, `applyEdit`, `listBackups` and `undoEdit`, from `git-tm` or `git-tm/edit`, with TypeScript types. `git()` gains `env` and `allowExit` options.

#### Safety
- `--edit` only works on a local address (`127.0.0.1`, `localhost` or `::1`).
- Edits are applied with a compare-and-swap on the branch tip, so nothing happens if the branch moved since the preview.
- Reword, author and squash never touch the working tree or staged changes. Drop and revert refuse when changes are staged, and stop on any conflict with nothing changed.
- Rewriting commits that are already pushed needs an explicit confirmation. git-tm never pushes.
- Refused during a rebase, merge, cherry-pick or bisect, and for branches checked out in another worktree.
- Edits that would change nothing (same message, author and date) are refused instead of giving every later commit a new ID.

#### Fixes
- Hide whitespace and the diff layout toggle no longer reload or collapse the open files; the time travel step buttons disable at either end.

#### Notes
- Drop and revert need Git 2.40 or newer. Merge commits can be reworded, but not squashed, dropped or reverted yet. Signed commits lose their signature when rewritten.

**Contributors:** @nandhu-44

## v1.2.0: Reflog, syntax highlighting and terminal shortcuts

_Released 2026-12-01_

#### New
- **Reflog view** (`g r`): recent `HEAD` movements such as commits, checkouts, resets, rebases, merges and pulls. Commits that are no longer on any branch or tag are marked *lost*, with copyable commands to recover them, and *To HEAD* opens time travel from any entry. Still read-only: git-tm only shows the commands.
- **Syntax highlighting** in diffs and the file viewer for JavaScript and TypeScript, Python, Go, Rust, C and C++, Java, Ruby, shell, HTML, CSS, JSON, YAML, SQL, Markdown and Dockerfiles. Built in, with no dependencies, and it works together with the word-level change highlights.
- **Terminal shortcuts** while git-tm runs: `o` opens the browser, `h` lists the keys, `q` or `Ctrl+C` stops it. Only active in an interactive terminal. Thanks @dharamdan01!
- **JavaScript API:** `repo.reflog({ ref, skip, limit })`, with TypeScript types.

#### Fixes
- The terminal shortcut help is dimmed, prints only once, and the duplicate "Press Ctrl+C to stop" hint is gone.

**Contributors:** @nandhu-44, @dharamdan01

## v1.1.2

_Released 2026-11-26_

#### Fixes
- Stopping git-tm (Ctrl+C or SIGTERM) right after it starts now always exits cleanly. Found by the new command-line tests from @avaldivieso-meraki.
- The Weekly rhythm chart in Insights fits all 24 hours on desktop without scrolling.

#### Project
- Command-line tests for `--version`, `--help`, errors and server startup (thanks @avaldivieso-meraki).
- `npm test` works on Windows with every supported Node.js version.
- A code of conduct, a security policy and this changelog. GitHub releases are now created from it, and only after the npm package is published.
- Website: tap screenshots to zoom them, better spacing on phones, and refreshed screenshots.

## v1.1.1

_Released 2026-11-25_

#### Fixes
- Untracked symlinks now show their target, like git, instead of the file they point to; paths that lead outside the repository through a symlinked folder are refused.
- The startup error message is escaped.
- The Host header check ignores letter case, and malformed URLs get a 400 instead of a server error.
- Long branch names in badges end with an ellipsis.
- The last month and hour labels in Insights are no longer cut off.
- Time travel tells you when a very long trip skips part of the middle on the slider.
- `git()` in the JavaScript API always resolves with a plain string.

#### Project
- A demo GIF in the README, a demo video and fresh screenshots on the website.
- A contributing guide, issue forms and a pull request template.

## v1.1.0: JavaScript API

_Released 2026-11-24_

git-tm is now a library as well as a command, with TypeScript types included and still no dependencies.

```js
import { openRepo } from "git-tm";

const repo = await openRepo(".");
const trip = await repo.range("v1.0.0", "main");
console.log(`${trip.addedCount} commits applied, ${trip.removedCount} undone`);
```

- Entry points: `git-tm`, `git-tm/git`, `git-tm/server` and `git-tm/graph`.
- Read history, commits, diffs, trees, blame and insights, embed the web interface with `createServer`, or reuse the commit graph layout.
- See the [API documentation](https://git-time-machine.js.org/guide.html#api).

## v1.0.2: documentation website

_Released 2026-11-17_

- New documentation website at **[git-time-machine.js.org](https://git-time-machine.js.org)**, covering every feature, time travel, keyboard shortcuts and troubleshooting.
- The npm package now links to the website, with a refreshed description and keywords.

## v1.0.1

_Released 2026-11-07_

- Documents running git-tm as the Git subcommand `git tm`, in `--help` and the README.

## v1.0.0: a complete rewrite

_Released 2026-11-06_

Version 1 rebuilds Git Time Machine from scratch: no runtime dependencies, a new interface and much deeper Git features.

#### Highlights
- **Time travel** between any two commits, branches or tags, or your working tree: forward, back in time, or across branches. Step through every snapshot on the way with a slider or the arrow keys, and pick commits straight from History (press `t`).
- **Commit graph** with branch lanes, merges and badges for branches, remote branches and tags. The list is virtualised and loads page by page, so large repositories stay smooth.
- **Diffs** in unified or split view, with word-level highlights, a hide-whitespace toggle, full-file context and diffs against any parent of a merge.
- **Browse and blame**: the file tree at any commit, any file at any point in time with `git blame`, and file history that follows renames.
- **Search** by message, `author:`, `path:` or `code:` (like `git log -S`), or paste a commit id to jump to it.
- **Insights**: an activity heatmap, weekly rhythm and top contributors.
- Keyboard shortcuts for everything (`?` lists them), light and dark themes, and layouts for phones and tablets.

#### Command line
- Works as `git-tm` and as the Git subcommand `git tm`.
- `--open` opens the browser (opening is now opt-in), plus `-p/--port`, `--host` and `--no-avatars`.

#### Safety
- Read-only: it never checks out, commits or rewrites anything.
- Binds to `127.0.0.1`, rejects other host names (DNS rebinding), uses a strict content security policy and never lets input reach git as an option.
- Notices when the repository changes on disk, and shows a banner and reconnects if the git-tm process stops.
- Branch history is no longer blocked by ad blockers.

## Before v1.0.0

Versions 0.1.0 to 0.4.1 were the original FOSS Hack 2025 project, before the rewrite.
