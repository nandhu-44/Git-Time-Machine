# Git Time Machine for VS Code

Explore your repository's history without leaving the editor: the commit graph, diffs with syntax highlighting, blame, the reflog, insights, and **time travel** between any two commits, step by step.

![Time travel between two commits](https://git-time-machine.js.org/img/time-travel.jpg)

## Open it

- **Source Control** view: the history button in the title bar.
- **Command Palette:** *Git Time Machine: Open Git Time Machine*.
- **File history:** right-click a file in the Explorer or an editor and choose *Open File History in Git Time Machine*.

It runs next to your repository, so it works the same over Remote SSH, WSL, Dev Containers and Codespaces. There is no local server and no open port.

## Read-only unless you opt in

By default Git Time Machine only reads your repository. Turn on **`gitTm.enableEditMode`** in your user settings to reword, change the author or date, squash, drop or revert commits. Every edit is previewed first, backed up under `refs/git-tm/backups/`, and can be undone. A workspace's own `.vscode/settings.json` can't turn edit mode on.

![Previewing an edit before applying it](https://git-time-machine.js.org/img/edit.jpg)

## Settings

| Setting | Default | |
| --- | --- | --- |
| `gitTm.enableEditMode` | `false` | Allow changing history (user or remote-machine settings only) |
| `gitTm.avatars` | `true` | Show author avatars from GitHub and Gravatar |

## Requirements

Git installed on the machine where the workspace lives. Drop and revert need Git 2.40 or newer.

## Also a command-line tool

The same app runs in your browser with `npx git-tm`. See the [documentation](https://git-time-machine.js.org) and the [changelog](https://github.com/nandhu-44/Git-Time-Machine/blob/main/CHANGELOG.md).

MIT licensed. Source and issues: [github.com/nandhu-44/Git-Time-Machine](https://github.com/nandhu-44/Git-Time-Machine).
