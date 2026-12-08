# Git Time Machine for VS Code

Explore your repository's history without leaving the editor: interactive commit graph, syntax-highlighted diffs, optional inline blame, reflog recovery, insights, and **time travel** between any two commits, step by step.

**Free forever · MIT · Private repos included · No account · No telemetry · Zero dependencies.**

![Time travel between two commits](https://git-time-machine.js.org/img/time-travel.jpg)

## Easy ways to open it

- **Activity Bar sidebar:** the Git Time Machine icon on the left opens buttons for History, Compare & Time Travel, Reflog, Insights and File History, plus **Recent Commits** and **Stashes** views (click one to open it).
- **Status Bar:** click **`Git TM`** in the bottom-left Status Bar.
- **Inline Blame hover:** hover any line's blame annotation and click *Open commit in Git Time Machine*, *File History* or *Line History*.
- **Source Control view:** click the Git Time Machine button in the Source Control title bar.
- **File history:** right-click any file in the Explorer or an editor and choose *Open File History in Git Time Machine*.
- **Line history:** select some lines, right-click and choose *Open Line History in Git Time Machine* to see every commit that changed them, each with just their diff. Uncommitted edits are allowed: your selection is matched to the same lines in the last commit first.
- **Function history:** put the cursor in a function, method or class, right-click and choose *Open Function History in Git Time Machine* to follow the whole of it. It uses your language's own outline when there is one.
- **Command Palette:** *Git Time Machine: Open Git Time Machine*.

Inside, **Open diff** on any changed file opens it in VS Code's own side-by-side diff editor. The view updates as soon as VS Code's Git sees a change, and open tabs come back after VS Code restarts.

It runs next to your repository, so it works identically over **Remote SSH, WSL, Dev Containers, and Codespaces** — no local server and no open port.

## Read-only unless you opt in

By default Git Time Machine only reads your repository; each commit's **Commands** button gives you the `git` commands to switch to it, branch, tag or cherry-pick, which you can copy or type into a terminal. Turn on **`gitTm.enableEditMode`** in your user settings to reword, change the author or date, squash, drop or revert commits, and to check out, create branches and tags, or cherry-pick from Git Time Machine itself. Every edit is previewed first without touching your working tree, backed up under `refs/git-tm/backups/`, and can be undone in one click. A workspace's own `.vscode/settings.json` can never turn edit mode on.

![The Edit dialog with history edits and Git actions](https://git-time-machine.js.org/img/edit.jpg)

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `gitTm.showStatusBarItem` | `true` | Show the **Git TM** launch button in the bottom-left Status Bar |
| `gitTm.inlineBlame` | `false` | Show subtle inline Git blame on the active editor line with hover links |
| `gitTm.enableEditMode` | `false` | Allow changing history (user or remote-machine settings only) |
| `gitTm.showEmails` | `true` | Show author and committer emails (turn off when sharing your screen) |
| `gitTm.avatars` | `true` | Show author avatars from GitHub and Gravatar |

## Requirements

Git installed on the machine where the workspace lives. Drop and revert need Git 2.40 or newer.

## Also a command-line tool

The same app runs in your browser with `npx git-tm`. See the [documentation](https://git-time-machine.js.org) and the [changelog](https://github.com/nandhu-44/Git-Time-Machine/blob/main/CHANGELOG.md).

MIT licensed. Source and issues: [github.com/nandhu-44/Git-Time-Machine](https://github.com/nandhu-44/Git-Time-Machine).
