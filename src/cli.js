#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { openRepo } from "./git.js";
import { createServer, listen } from "./server.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const useColor = process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = {
  bold: paint("1"),
  dim: paint("2"),
  red: paint("31"),
  green: paint("32"),
  cyan: paint("36"),
  yellow: paint("33"),
  accent: (s) => (useColor ? `\x1b[38;2;240;81;51m${s}\x1b[0m` : String(s)),
};

const HELP = `
${c.accent(c.bold("git-tm"))} ${c.dim(`v${pkg.version}`)}  Explore a repository's history in your browser

${c.bold("Usage")}
  git-tm [path] [options]
  git tm [path] [options]    ${c.dim("same thing, as a Git subcommand (use -h for help)")}

${c.bold("Options")}
  -p, --port <number>   Port to listen on ${c.dim("(default 7890, next free port is used if busy)")}
      --host <address>  Interface to bind ${c.dim("(default 127.0.0.1)")}
  -o, --open            Open the browser once the server is running
      --no-avatars      Do not load author avatars from GitHub / Gravatar
      --edit            Allow changing history: reword, squash, drop, revert ${c.dim("(off by default)")}
  -v, --version         Print the version
  -h, --help            Print this help

${c.bold("Examples")}
  git-tm                 ${c.dim("current directory")}
  git-tm ../other-repo   ${c.dim("another repository")}
  git-tm -p 8080 --open

${c.dim(pkg.homepage)}
`;

function fail(message) {
  console.error(`${c.red("error")} ${message}`);
  console.error(c.dim("Run git-tm --help for usage."));
  process.exit(1);
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        port: { type: "string", short: "p", default: "7890" },
        host: { type: "string", default: "127.0.0.1" },
        open: { type: "boolean", short: "o", default: false },
        "no-open": { type: "boolean", default: false }, // accepted for compatibility; opening is now opt-in
        "no-avatars": { type: "boolean", default: false },
        edit: { type: "boolean", default: false },
        version: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    fail(err.message);
  }
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* no browser available; the URL is printed anyway */
  }
}

function tildify(p) {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

async function main() {
  const { values, positionals } = parse();
  if (values.help) return console.log(HELP);
  if (values.version) return console.log(pkg.version);
  if (positionals.length > 1) fail("Only one repository path can be given");

  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`Invalid port: ${values.port}`);

  if (values.edit && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(values.host)) {
    fail("--edit only works on 127.0.0.1, localhost or ::1, so nothing else on your network can change your history");
  }

  const target = path.resolve(positionals[0] ?? ".");
  let repo;
  try {
    repo = await openRepo(target);
  } catch (err) {
    fail(err.message);
  }

  // In edit mode, log every change to the terminal as an audit trail.
  const onEdit = (e) => {
    const what =
      e.op === "undo" ? `undid an edit on ${e.branch}.`
      : e.op === "restore" ? `restored the old timeline as ${e.branch}.`
      : e.summary || `${e.op} on ${e.branch}.`;
    const backup = e.id ? c.dim(` (backup ${e.id})`) : "";
    console.log(`  ${c.yellow("edit")}  ${what}${backup}`);
  };
  const server = createServer(repo, { avatars: !values["no-avatars"], host: values.host, edit: values.edit, onEdit });
  let actual;
  try {
    actual = await listen(server, port, values.host);
  } catch (err) {
    fail(`Could not start server: ${err.message}`);
  }

  let rawModeEnabled = false;
  let stopping = false;
  let onKeypress;
  const restoreTerminal = () => {
    if (onKeypress) {
      process.stdin.off("data", onKeypress);
      onKeypress = undefined;
    }
    if (!rawModeEnabled) return;
    try {
      process.stdin.setRawMode(false);
    } catch {
      // The process may be exiting after the terminal has already disconnected.
    }
    rawModeEnabled = false;
    process.stdin.pause();
  };

  // Restore terminal input even if another code path exits the process.
  process.once("exit", restoreTerminal);

  // Handle Ctrl+C and SIGTERM before printing the address, so a signal that
  // arrives right after startup still shuts down cleanly with exit code 0.
  const stop = () => {
    if (stopping) return;
    stopping = true;
    restoreTerminal();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const shownHost = ["127.0.0.1", "::1", "0.0.0.0", "::"].includes(values.host) ? "localhost" : values.host;
  const url = `http://${shownHost}:${actual}`;
  const info = await repo.info().catch(() => ({}));
  const where = info.branch ?? (info.head ? info.head.slice(0, 7) : "no commits yet");

  console.log();
  console.log(`  ${c.accent(c.bold("git-tm"))} ${c.dim(`v${pkg.version}`)}`);
  console.log();
  console.log(`  ${c.dim("repo")}  ${tildify(repo.root)} ${c.dim(`(${where})`)}`);
  console.log(`  ${c.dim("url ")}  ${c.cyan(url)}`);
  if (actual !== port && port !== 0) console.log(`  ${c.dim(`port ${port} was busy, using ${actual}`)}`);
  if (values.edit) console.log(`  ${c.yellow("edit")}  on: history can be changed. Every edit is backed up and can be undone. Mind the timeline.`);
  console.log();

  if (values.open) openBrowser(url);

  let interactiveInput = false;
  let shortcutsShown = false;
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
    try {
      process.stdin.setRawMode(true);
      rawModeEnabled = true;
      onKeypress = (chunk) => {
        for (const key of chunk.toString()) {
          const normalizedKey = key.toLowerCase();
          if (key === "\u0003" || normalizedKey === "q") {
            stop();
            return;
          }
          if (normalizedKey === "o") {
            openBrowser(url);
          } else if (normalizedKey === "h" && !shortcutsShown) {
            shortcutsShown = true;
            console.log(c.dim("  Keyboard shortcuts:"));
            console.log(c.dim("    o       Open browser"));
            console.log(c.dim("    h       Show shortcuts"));
            console.log(c.dim("    q       Quit server"));
            console.log(c.dim("    Ctrl+C  Quit server"));
            console.log();
          }
        }
      };
      process.stdin.on("data", onKeypress);
      process.stdin.resume();
      interactiveInput = true;
    } catch {
      restoreTerminal();
    }
  }

  console.log(
    c.dim(
      interactiveInput
        ? "  Press o to open, h for help, q to quit (Ctrl+C to quit)"
        : "  Press Ctrl+C to stop",
    ),
  );
  console.log();

  // Keep serving if something unexpected goes wrong; say what happened instead of dying silently.
  const report = (err) => console.error(`${c.red("error")} ${err?.stack || err}`);
  process.on("uncaughtException", report);
  process.on("unhandledRejection", report);
}

main();
