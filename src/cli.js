#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { openRepo } from "./git.js";
import { createServer, listen } from "./server.js";
import { listenAgain } from "./listen-again.js";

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
      --no-emails       Hide author and committer email addresses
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
        "no-emails": { type: "boolean", default: false },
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

  let shortcutsShown = false;
  const clock = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const log = (tag, text, extra = "") => {
    shortcutsShown = false;
    console.log(`  ${c.dim(clock())}  ${tag}  ${text}${extra}`);
  };

  // In edit mode, log every change to the terminal as an audit trail.
  const onEdit = (e) => {
    const what =
      e.op === "undo" ? `undid an edit on ${e.branch}.`
      : e.op === "restore" ? `restored the old timeline as ${e.branch}.`
      : e.summary || `${e.op} on ${e.branch}.`;
    const backup = e.id ? c.dim(` (backup ${e.id})`) : "";
    log(c.yellow("edit   "), what, backup);
  };

  const shortRev = (r) => (r && /^[0-9a-f]{40,64}$/i.test(r) ? r.slice(0, 7) : r || "");
  const onLog = ({ path: p, query: q, status, ms, error }) => {
    const timing = c.dim(` (${ms} ms)`);
    if (status >= 400) {
      log(c.red(`${status}    `), `${p}${error ? ` — ${error}` : ""}`, timing);
      return;
    }
    if (p === "/api/history") {
      if (Number(q.get("skip")) > 0) return;
      const parts = [q.get("rev"), q.get("message"), q.get("author") && `author:${q.get("author")}`, q.get("path") && `path:${q.get("path")}`, q.get("code") && `code:${q.get("code")}`].filter(Boolean);
      log(c.dim("history"), parts.length ? parts.join(" ") : "all branches", timing);
    } else if (p === "/api/commit") {
      log(c.dim("commit "), shortRev(q.get("rev")), timing);
    } else if (p === "/api/range") {
      log(c.dim("compare"), `${shortRev(q.get("from"))}..${shortRev(q.get("to"))}`, timing);
    } else if (p === "/api/reflog") {
      if (Number(q.get("skip")) > 0) return;
      log(c.dim("reflog "), q.get("rev") || "HEAD", timing);
    } else if (p === "/api/insights") {
      log(c.dim("insight"), q.get("rev") || "all branches", timing);
    } else if (p === "/api/blame") {
      log(c.dim("blame  "), `${q.get("path")} @ ${shortRev(q.get("rev"))}`, timing);
    } else if (p === "/api/fetch") {
      log(c.green("fetch  "), "fetched all remotes", timing);
    } else if (p === "/api/edit/preview") {
      log(c.dim("preview"), "edit plan ready", timing);
    }
  };

  let server = createServer(repo, { avatars: !values["no-avatars"], emails: !values["no-emails"], host: values.host, edit: values.edit, onEdit, onLog });
  let actual;
  try {
    actual = await listen(server, port, values.host);
  } catch (err) {
    fail(`Could not start server: ${err.message}`);
  }

  let rawModeEnabled = false;
  let stopping = false;
  let reloading = false;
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
  const [info, remotesOut] = await Promise.all([
    repo.info().catch(() => ({})),
    repo.run(["remote", "-v"]).catch(() => ""),
  ]);
  const where = info.branch ?? (info.head ? info.head.slice(0, 7) : "no commits yet");
  const remotes = [];
  const seenRemotes = new Set();
  for (const line of remotesOut.split("\n")) {
    const m = line.match(/^(\S+)\t(\S+)\s+\((fetch|push)\)$/);
    if (!m || seenRemotes.has(m[1])) continue;
    seenRemotes.add(m[1]);
    // Never leak embedded credentials from remote URLs to the terminal.
    const cleanUrl = m[2].replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, "$1");
    remotes.push([m[1], cleanUrl]);
  }

  const reload = async () => {
    if (reloading || stopping) return;
    reloading = true;
    const t0 = performance.now();
    try {
      // Open the repository first: if that fails, the running server keeps serving.
      const nextRepo = await openRepo(target);
      const old = server;
      await new Promise((resolve) => {
        old.close(() => resolve()); // also resolves when a previous reload left it not listening
        old.closeAllConnections?.();
      });
      repo = nextRepo;
      server = createServer(repo, { avatars: !values["no-avatars"], emails: !values["no-emails"], host: values.host, edit: values.edit, onEdit, onLog });
      await listenAgain(server, actual, values.host);
      log(c.green("reload "), `restarted server on ${c.cyan(url)}`, c.dim(` (${Math.round(performance.now() - t0)} ms)`));
    } catch (err) {
      const why = err.code === "EADDRINUSE" ? `port ${actual} is in use by another program` : err.message;
      log(c.red("reload "), `failed: ${why}. Press r to try again, or q to quit.`);
    } finally {
      reloading = false;
    }
  };

  console.log();
  console.log(`  ${c.accent(c.bold("git-tm"))} ${c.dim(`v${pkg.version}`)}`);
  console.log();
  console.log(`  ${c.dim("repo  ")}  ${tildify(repo.root)} ${c.dim(`(${where})`)}`);
  if (remotes.length) {
    const padName = Math.max(...remotes.map(([n]) => n.length));
    remotes.forEach(([name, rUrl], i) => {
      const label = i === 0 ? c.dim("remote") : "      ";
      console.log(`  ${label}  ${name.padEnd(padName)}  ${c.dim(rUrl)}`);
    });
  }
  console.log(`  ${c.dim("url   ")}  ${c.cyan(url)}`);
  if (actual !== port && port !== 0) console.log(`  ${c.dim(`port ${port} was busy, using ${actual}`)}`);
  if (values.edit) console.log(`  ${c.yellow("edit  ")}  on: history can be changed. Every edit is backed up and can be undone. Mind the timeline.`);
  console.log();

  if (values.open) openBrowser(url);

  let interactiveInput = false;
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
            log(c.dim("open   "), c.cyan(url));
          } else if (normalizedKey === "r") {
            reload();
          } else if (normalizedKey === "h" && !shortcutsShown) {
            shortcutsShown = true;
            console.log();
            console.log(c.dim("  Keyboard shortcuts:"));
            console.log(c.dim("    o       Open browser"));
            console.log(c.dim("    r       Reload server"));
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
        ? "  Press o to open, r to reload, h for help, q to quit (Ctrl+C to quit)"
        : "  Press Ctrl+C to stop",
    ),
  );
  console.log();

  // Keep serving if something unexpected goes wrong; say what happened instead of dying silently.
  const report = (err) => {
    shortcutsShown = false;
    console.error(`${c.red("error")} ${err?.stack || err}`);
  };
  process.on("uncaughtException", report);
  process.on("unhandledRejection", report);
}

main();
