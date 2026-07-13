/**
 * Pure asset-mapping logic for the embedded frontend — SEAM boundary for #14.
 *
 * This module knows NOTHING about `{ type: "file" }` imports, `Bun.file`, or the
 * generated manifest. It contains only pure, testable functions over plain data:
 *
 *   - {@link buildRequestPathMap} walks a built `dist/` tree on disk and produces
 *     the request-path → dist-relative-path table the codegen step needs to emit
 *     `{ type: "file" }` imports. Codegen (packages/frontend/scripts/embed-codegen.ts)
 *     is the ONLY caller; the server never walks a real dist at runtime.
 *   - {@link resolveEmbeddedAsset} resolves a request path against an in-memory
 *     asset table (whatever backs each entry — a bunfs path, a disk path, a stub),
 *     applying the SPA `index.html` fallback for unknown client routes.
 *   - {@link contentTypeFor} infers a `content-type` from a file extension.
 *
 * Splitting this out lets the unit test exercise the real resolution + fallback
 * behaviour against a fixture `dist/` WITHOUT depending on a generated module or
 * on Bun's embedded-file machinery.
 */

import { readdirSync } from "node:fs";
import { join, posix, sep } from "node:path";

/** The canonical request path for the SPA entry document. */
export const INDEX_REQUEST_PATH = "/index.html";

/**
 * One embedded asset: the request path a client uses to fetch it, plus an
 * opaque `source` locating its bytes. In the generated manifest `source` is the
 * value of a `{ type: "file" }` import (a `$bunfs` path usable with `Bun.file`);
 * in tests it's whatever the fixture provides. The resolver treats it opaquely.
 */
export interface EmbeddedAsset<TSource = string> {
  /** Absolute request path, e.g. `/index.html`, `/assets/index-a1b2c3.js`. */
  readonly requestPath: string;
  /** Opaque handle to the asset's bytes (bunfs path, disk path, …). */
  readonly source: TSource;
  /** `content-type` header value inferred from the file extension. */
  readonly contentType: string;
}

/** Extension → `content-type`. Extend as the frontend's asset set grows. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
};

const DEFAULT_CONTENT_TYPE = "application/octet-stream";

/**
 * Infer a `content-type` from a request path or filename by its extension.
 * Unknown extensions fall back to `application/octet-stream`.
 */
export function contentTypeFor(pathOrName: string): string {
  const lastDot = pathOrName.lastIndexOf(".");
  if (lastDot === -1) return DEFAULT_CONTENT_TYPE;
  const ext = pathOrName.slice(lastDot + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? DEFAULT_CONTENT_TYPE;
}

/**
 * Recursively list every file under `dir`, returning paths RELATIVE to `dir`
 * using POSIX separators (so they read as request-path suffixes on any OS).
 */
function listFilesRelative(dir: string): string[] {
  const out: string[] = [];
  const walk = (absDir: string, relPrefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}${posix.sep}${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(join(absDir, entry.name), rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(dir, "");
  return out;
}

/** Normalise an OS-specific relative path to a leading-slash POSIX request path. */
function toRequestPath(relPath: string): string {
  const posixRel = relPath.split(sep).join(posix.sep);
  return `/${posixRel}`;
}

/**
 * Walk a built `dist/` tree and build the request-path → dist-relative-path
 * table the codegen step emits as `{ type: "file" }` imports.
 *
 * - Keys are absolute request paths (`/index.html`, `/assets/index-abc123.js`),
 *   handling content-hashed filenames and nested `assets/` generically — nothing
 *   is hardcoded; whatever is on disk is what gets mapped.
 * - Values are dist-relative POSIX paths (`index.html`, `assets/index-abc123.js`)
 *   so codegen can turn each into an import specifier relative to `dist/`.
 *
 * @param distDir absolute path to the built frontend `dist/` directory.
 */
export function buildRequestPathMap(distDir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rel of listFilesRelative(distDir)) {
    map.set(toRequestPath(rel), rel);
  }
  return map;
}

/**
 * Build the in-memory asset table the resolver consumes from a request-path →
 * source table (the shape the generated manifest exports). `content-type` is
 * inferred per entry from its request path's extension.
 */
export function buildAssetTable<TSource>(
  entries: Iterable<readonly [requestPath: string, source: TSource]>,
): Map<string, EmbeddedAsset<TSource>> {
  const table = new Map<string, EmbeddedAsset<TSource>>();
  for (const [requestPath, source] of entries) {
    table.set(requestPath, {
      requestPath,
      source,
      contentType: contentTypeFor(requestPath),
    });
  }
  return table;
}

/**
 * Resolve a request path against an embedded-asset table, applying the SPA
 * fallback: an exact hit returns that asset; the bare root `/` and any unknown
 * path that is NOT an asset request (no file extension — i.e. a client-side
 * route like `/branch/main`) fall back to `index.html`. A request that looks
 * like a missing asset (has an extension, e.g. `/assets/gone.js`) returns
 * `undefined` so the caller can 404 rather than serving HTML for a stylesheet.
 *
 * @returns the matched (or fallback) asset, or `undefined` when nothing applies.
 */
export function resolveEmbeddedAsset<TSource>(
  table: ReadonlyMap<string, EmbeddedAsset<TSource>>,
  requestPath: string,
): EmbeddedAsset<TSource> | undefined {
  const exact = table.get(requestPath);
  if (exact) return exact;

  // SPA fallback for the root and extensionless client routes.
  const lastSegment = requestPath.slice(requestPath.lastIndexOf("/") + 1);
  const looksLikeAsset = lastSegment.includes(".");
  if (!looksLikeAsset) {
    return table.get(INDEX_REQUEST_PATH);
  }
  return undefined;
}
