/**
 * HTTP host — SEAM 2 adapter.
 *
 * A Bun server that:
 *   - mounts the tRPC `appRouter` at `/trpc/*` via `fetchRequestHandler`
 *     (queries, the `openFile` mutation, and the `onSnapshot` SSE subscription),
 *   - serves the built React app (`@entire-view/frontend`'s `dist/`) for
 *     everything else, falling back to `index.html` so client-side routes
 *     deep-link correctly.
 *
 * Binds to 127.0.0.1 (localhost only) so session data is never exposed on the
 * network. `createServer` accepts `port: 0` to grab an ephemeral port, which
 * lets tests run many servers concurrently; it returns the resolved URL.
 *
 * The client/server CONTRACT lives in `router.ts` (see ADR 0003); this file is
 * only the transport + static-asset adapter around it.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import type { Context } from "./trpc";

/** Options for {@link createServer}. */
export interface CreateServerOptions {
  /** Directory inside the git repository whose data is served. */
  repoDir: string;
  /**
   * TCP port to bind. Use `0` for an OS-assigned ephemeral port (recommended
   * for tests). Defaults to `0`.
   */
  port?: number;
  /**
   * Directory of built frontend assets to serve. Defaults to the
   * `@entire-view/frontend` package's `dist/`; if that has no `index.html`
   * (e.g. before a build, in tests), falls back to the frontend package root
   * (its Vite `index.html` template).
   */
  webRoot?: string;
  /**
   * Injectable editor launcher for the `openFile` mutation. Defaults to a real
   * detached `Bun.spawn`. Tests inject a spy so no editor actually opens, and
   * can then assert the exact argv that WOULD be spawned. The launcher only
   * spawns a process on an already-existing repo file; it never writes git or
   * `entire` state.
   */
  spawnEditor?: (argv: string[]) => void;
  /**
   * Environment used to resolve the editor command (`$VISUAL`/`$EDITOR`).
   * Defaults to `process.env`. Injectable so tests are deterministic.
   */
  editorEnv?: Record<string, string | undefined>;
}

/** A running entire-view server plus its resolved bind info. */
export interface EntireViewServer {
  /** The underlying Bun server. */
  readonly raw: Server<unknown>;
  /** Bound hostname, always "127.0.0.1". */
  readonly hostname: string;
  /** Resolved TCP port (concrete even when `port: 0` was requested). */
  readonly port: number;
  /** Fully-resolved base URL, e.g. "http://127.0.0.1:53821/". */
  readonly url: string;
  /** Stop the server. */
  stop(): void;
}

const HOSTNAME = "127.0.0.1";

/**
 * The `@entire-view/frontend` package root — a sibling under `packages/`. This
 * file lives at `packages/server/src/server.ts`, so the frontend package is two
 * dirs up and over. Resolved by PATH (not `import.meta.resolve`) deliberately:
 * the server must not take a runtime dependency on the frontend package (that
 * would invert the type-only frontend→server edge into a cycle — see ADR 0002).
 */
const FRONTEND_ROOT = join(import.meta.dir, "..", "..", "frontend");

/**
 * Resolve the dir of built frontend assets to serve. Prefers the frontend's
 * built `dist/`; falls back to the frontend package root (its Vite template
 * `index.html`) pre-build / in tests.
 */
function resolveWebRoot(explicit?: string): string {
  if (explicit) return explicit;
  const distDir = join(FRONTEND_ROOT, "dist");
  if (existsSync(join(distDir, "index.html"))) return distDir;
  return FRONTEND_ROOT;
}

/**
 * Create and start an entire-view server bound to localhost.
 *
 * @returns the running server plus its resolved hostname/port/url.
 */
export function createServer(options: CreateServerOptions): EntireViewServer {
  const { repoDir, port = 0 } = options;
  const webRoot = resolveWebRoot(options.webRoot);
  const indexHtml = join(webRoot, "index.html");

  // Editor launch is injectable; the default fire-and-forgets a detached
  // process so the request doesn't block on the editor. It NEVER touches git or
  // `entire` state — only launches an editor on an already-validated repo file.
  const spawnEditor =
    options.spawnEditor ??
    ((argv: string[]) => {
      Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
    });
  const editorEnv = options.editorEnv ?? process.env;

  const createContext = (): Context => ({ repoDir, spawnEditor, editorEnv });

  const raw = Bun.serve({
    hostname: HOSTNAME,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;

      // tRPC: queries, mutations, and the onSnapshot SSE subscription.
      if (pathname.startsWith("/trpc")) {
        return fetchRequestHandler({
          endpoint: "/trpc",
          req,
          router: appRouter,
          createContext,
        });
      }

      // Static asset serving. Never allow path traversal outside webRoot.
      if (pathname !== "/") {
        const filePath = join(webRoot, pathname);
        if (filePath.startsWith(webRoot)) {
          const file = Bun.file(filePath);
          if (await file.exists()) {
            return new Response(file);
          }
        }
      }

      // SPA fallback: serve index.html for "/" and unknown client routes.
      if (existsSync(indexHtml)) {
        return new Response(Bun.file(indexHtml), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      // Pre-build / server-only test: no index.html to serve.
      return new Response("", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  const resolvedPort = raw.port ?? port;
  return {
    raw,
    hostname: HOSTNAME,
    port: resolvedPort,
    url: `http://${HOSTNAME}:${resolvedPort}/`,
    stop: () => {
      raw.stop();
    },
  };
}
