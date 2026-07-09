/**
 * HTTP API + static host — SEAM 2.
 *
 * A Bun server that:
 *   - serves `GET /api/snapshot` -> `readSnapshot(repoDir)` as JSON,
 *   - returns 404 JSON for any other `/api/*` route (reserved for #4+),
 *   - serves the built React app (`dist/`) for everything else, falling back
 *     to `index.html` so client-side routes deep-link correctly.
 *
 * Binds to 127.0.0.1 (localhost only) so session data is never exposed on the
 * network. `createServer` accepts `port: 0` to grab an ephemeral port, which
 * lets tests run many servers concurrently; it returns the resolved URL.
 *
 * The SSE stream (#7) will be added here as another `/api/*` route.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import { readSnapshot, resolveRepoRoot } from "@/server/reader";
import { readBranchDetail } from "@/server/reader/branch-detail";
import { readLandingCommit } from "@/server/reader/git-context";
import { readSessionTranscript } from "@/server/reader/sessions";

/** Options for {@link createServer}. */
export interface CreateServerOptions {
  /** Directory inside the git repository whose snapshot is served. */
  repoDir: string;
  /**
   * TCP port to bind. Use `0` for an OS-assigned ephemeral port (recommended
   * for tests). Defaults to `0`.
   */
  port?: number;
  /**
   * Directory of built frontend assets to serve. Defaults to `dist/` next to
   * the repo root; if that has no `index.html` (e.g. before a build, in
   * tests), falls back to the repo-root `index.html` template.
   */
  webRoot?: string;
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

/** Repo root = parent of this `server/` directory. */
const REPO_ROOT = join(import.meta.dir, "..");

function resolveWebRoot(explicit?: string): string {
  if (explicit) return explicit;
  const distDir = join(REPO_ROOT, "dist");
  if (existsSync(join(distDir, "index.html"))) return distDir;
  // Pre-build / test fallback: the Vite template index.html at the repo root.
  return REPO_ROOT;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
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

  const raw = Bun.serve({
    hostname: HOSTNAME,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;

      if (pathname === "/api/snapshot") {
        const snapshot = await readSnapshot(repoDir);
        return jsonResponse(snapshot);
      }

      // #4 branch detail: `GET /api/branch/:branch`. The branch segment is
      // URL-encoded (branches contain slashes), so decode the raw pathname
      // remainder rather than URL's already-split segments. Fail-soft: the
      // reader never throws for entire-format problems, so a successful repo
      // read always yields a valid BranchDetail.
      if (pathname.startsWith("/api/branch/")) {
        const encoded = pathname.slice("/api/branch/".length);
        const branch = decodeURIComponent(encoded);
        if (branch.length === 0) {
          return jsonResponse({ error: "missing branch" }, 400);
        }
        const detail = await readBranchDetail(repoDir, branch);
        return jsonResponse(detail);
      }

      // #5: session transcript. Address is (checkpointId, index) — the numbered
      // session shard under a committed checkpoint. The reader is fail-soft, so
      // an unknown checkpoint returns an empty transcript + warnings (200), not
      // an error; only a malformed index is a 400.
      const sessionMatch = /^\/api\/session\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (sessionMatch) {
        const checkpointId = decodeURIComponent(sessionMatch[1]);
        const index = Number.parseInt(sessionMatch[2], 10);
        if (!Number.isInteger(index) || index < 0) {
          return jsonResponse(
            { error: "invalid session index", index: sessionMatch[2] },
            400,
          );
        }
        const repoRoot = (await resolveRepoRoot(repoDir)) ?? repoDir;
        const transcript = await readSessionTranscript(
          repoRoot,
          checkpointId,
          index,
        );
        return jsonResponse(transcript);
      }

      // #6: landing commit + diffs for a checkpoint (git-as-context). The
      // checkpoint id is URL-encoded. The reader is fail-soft and resolves the
      // user commit whose `Entire-Checkpoint` trailer matches; when none does,
      // there is genuinely no landing commit for this checkpoint => 404 JSON.
      const commitMatch = /^\/api\/commit\/([^/]+)$/.exec(pathname);
      if (commitMatch) {
        const checkpointId = decodeURIComponent(commitMatch[1]);
        const repoRoot = (await resolveRepoRoot(repoDir)) ?? repoDir;
        const landing = await readLandingCommit(repoRoot, checkpointId);
        if (landing === undefined) {
          return jsonResponse(
            { error: "no landing commit", checkpointId },
            404,
          );
        }
        return jsonResponse(landing);
      }

      // Reserved API namespace — anything else under /api is a real 404.
      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "not found", path: pathname }, 404);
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
      return new Response(Bun.file(indexHtml), {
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
    stop: () => raw.stop(),
  };
}
