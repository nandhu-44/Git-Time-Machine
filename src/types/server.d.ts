import type { Server } from "node:http";
import type { Repo } from "./git.js";

/** Options for `createServer()`. */
export interface ServerOptions {
  /** Load author avatars from GitHub and Gravatar. Default true. */
  avatars?: boolean;
  /** Include author and committer emails. When false they are replaced by stable "hidden:<hash>" tokens. Default true. */
  emails?: boolean;
  /** The host you will listen on. For loopback hosts, requests for other host names are rejected. Default "127.0.0.1". */
  host?: string;
  /** Enable edit mode: the /api/edit/* routes that change history. Only allowed with a loopback host. Default false. */
  edit?: boolean;
  /** Called after each applied edit, undo or restore (for logging). */
  onEdit?: (event: { id?: string; branch: string; newTip: string; op: string; summary?: string; count?: number }) => void;
  /** Called after each handled API request (excluding /api/state polling). */
  onLog?: (event: { method: string; path: string; query: URLSearchParams; status: number; ms: number; error?: string }) => void;
}

/** Options for `createApiHandler()`. */
export interface ApiHandlerOptions {
  /** Include avatar URLs in responses. Default true. */
  avatars?: boolean;
  /** Include author and committer emails. When false they are replaced by stable "hidden:<hash>" tokens. Default true. */
  emails?: boolean;
  /** Enable the /api/edit/* routes. The caller decides who can reach the handler. Default false. */
  edit?: boolean;
  /** Error message for edit routes while edit mode is off. */
  editOffMessage?: string;
  onEdit?: ServerOptions["onEdit"];
  onLog?: ServerOptions["onLog"];
}

/** A request for `ApiHandler.handle()`. */
export interface ApiRequest {
  method?: "GET" | "POST";
  /** For example "/api/history". */
  path: string;
  query?: URLSearchParams | string | Record<string, string>;
  /** A parsed JSON object, or a function that resolves to one (read only by routes that need a body). */
  body?: object | (() => Promise<object>);
}

/** What `ApiHandler.handle()` resolves with. */
export interface ApiResponse {
  status: number;
  /** The route's result, or { error, conflicts? } when status is not 200. */
  data: any;
}

/** The JSON API, from `createApiHandler()`. */
export interface ApiHandler {
  /** True when `method path` is a known endpoint. */
  has(method: string, path: string): boolean;
  /** Run one API request. Never rejects: errors come back with a 4xx/5xx status. */
  handle(request: ApiRequest): Promise<ApiResponse>;
}

/**
 * The git-tm JSON API without a transport, shared by createServer() and the VS Code extension. Use it to
 * serve the API over something else (a worker, a websocket, an editor's message channel).
 * @param repo The repository to serve.
 * @param options Avatars, emails and edit mode.
 * @example
 * const api = createApiHandler(repo, { emails: false });
 * const { status, data } = await api.handle({ path: "/api/history", query: { limit: "10" } });
 * if (status === 200) for (const c of data.commits) console.log(c.subject);
 */
export function createApiHandler(repo: Repo, options?: ApiHandlerOptions): ApiHandler;

/**
 * An HTTP server for the git-tm web interface and its JSON API. Call listen() to start it. It checks
 * the Host header, sends a strict Content-Security-Policy and needs a custom header on POSTs.
 * @param repo The repository to serve.
 * @param options Avatars, emails, the host you'll listen on, edit mode and logging.
 * @example
 * const server = createServer(repo, { avatars: false });
 * const port = await listen(server, 7890, "127.0.0.1");
 * console.log(`http://localhost:${port}`);
 */
export function createServer(repo: Repo, options?: ServerOptions): Server;

/**
 * Listen on `port`, or the next free one (up to `attempts` tries). Resolves with the port used.
 * @param server A server from createServer().
 * @param port The port to try first.
 * @param host The host to listen on. Keep it on 127.0.0.1 unless you trust everyone who can reach it.
 * @param attempts How many ports to try. Default 20.
 * @example
 * const port = await listen(createServer(repo), 7890, "127.0.0.1");
 */
export function listen(server: Server, port: number, host: string, attempts?: number): Promise<number>;
