import type { Server } from "node:http";
import type { Repo } from "./git.js";

export interface ServerOptions {
  /** Load author avatars from GitHub and Gravatar. Default true. */
  avatars?: boolean;
  /** The host you will listen on. For loopback hosts, requests for other host names are rejected. Default "127.0.0.1". */
  host?: string;
  /** Enable edit mode: the /api/edit/* routes that change history. Only allowed with a loopback host. Default false. */
  edit?: boolean;
  /** Called after each applied edit, undo or restore (for logging). */
  onEdit?: (event: { id?: string; branch: string; newTip: string; op: string; summary?: string; count?: number }) => void;
  /** Called after each handled API request (excluding /api/state polling). */
  onLog?: (event: { method: string; path: string; query: URLSearchParams; status: number; ms: number; error?: string }) => void;
}

/** An HTTP server for the git-tm web interface and its JSON API. Call listen() to start it. */
export function createServer(repo: Repo, options?: ServerOptions): Server;

/** Listen on `port`, or the next free one (up to `attempts` tries). Resolves with the port used. */
export function listen(server: Server, port: number, host: string, attempts?: number): Promise<number>;
