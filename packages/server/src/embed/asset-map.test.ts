import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INDEX_REQUEST_PATH,
  buildAssetTable,
  buildRequestPathMap,
  contentTypeFor,
  resolveEmbeddedAsset,
} from "./asset-map";

/**
 * Materialise a realistic built `dist/` fixture: a root `index.html`, a nested
 * `assets/` dir with content-hashed JS/CSS, and a root static file. This is what
 * `vite build` emits (minus the actual bytes); the tests assert the PURE mapping
 * + SPA fallback over it without any generated manifest or Bun embedding.
 */
async function makeFixtureDist(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "entire-view-embed-fixture-"));
  await writeFile(join(dir, "index.html"), "<!doctype html><div id=root></div>");
  await writeFile(join(dir, "favicon.svg"), "<svg/>");
  await mkdir(join(dir, "assets"), { recursive: true });
  await writeFile(join(dir, "assets", "index-a1b2c3d4.js"), "console.log(1)");
  await writeFile(join(dir, "assets", "index-e5f6a7b8.css"), ".x{}");
  // A deeper nested asset (e.g. fonts) to prove the walk recurses.
  await mkdir(join(dir, "assets", "fonts"), { recursive: true });
  await writeFile(join(dir, "assets", "fonts", "inter-9z8y.woff2"), "font");
  return dir;
}

describe("buildRequestPathMap (pure dist walk)", () => {
  let distDir: string;

  beforeAll(async () => {
    distDir = await makeFixtureDist();
  });

  afterAll(async () => {
    await rm(distDir, { recursive: true, force: true });
  });

  test("maps every file to a leading-slash request path, generically", () => {
    const map = buildRequestPathMap(distDir);

    // Root files, hashed nested assets, and DEEPLY nested assets are all mapped
    // with NO hardcoded filenames — whatever is on disk is what is mapped.
    expect(map.get("/index.html")).toBe("index.html");
    expect(map.get("/favicon.svg")).toBe("favicon.svg");
    expect(map.get("/assets/index-a1b2c3d4.js")).toBe("assets/index-a1b2c3d4.js");
    expect(map.get("/assets/index-e5f6a7b8.css")).toBe("assets/index-e5f6a7b8.css");
    expect(map.get("/assets/fonts/inter-9z8y.woff2")).toBe(
      "assets/fonts/inter-9z8y.woff2",
    );
    expect(map.size).toBe(5);
  });
});

describe("resolveEmbeddedAsset (resolution + SPA fallback)", () => {
  let table: ReturnType<typeof buildAssetTable<string>>;

  beforeAll(async () => {
    const distDir = await makeFixtureDist();
    // Build the table the way the generated manifest would: request path -> a
    // source handle (here just the dist-relative path stands in for a bunfs path).
    table = buildAssetTable(buildRequestPathMap(distDir).entries());
    await rm(distDir, { recursive: true, force: true });
  });

  test("resolves a hashed nested asset exactly, with correct content-type", () => {
    const js = resolveEmbeddedAsset(table, "/assets/index-a1b2c3d4.js");
    expect(js?.source).toBe("assets/index-a1b2c3d4.js");
    expect(js?.contentType).toBe("text/javascript; charset=utf-8");

    const css = resolveEmbeddedAsset(table, "/assets/index-e5f6a7b8.css");
    expect(css?.contentType).toBe("text/css; charset=utf-8");

    const font = resolveEmbeddedAsset(table, "/assets/fonts/inter-9z8y.woff2");
    expect(font?.source).toBe("assets/fonts/inter-9z8y.woff2");
    expect(font?.contentType).toBe("font/woff2");
  });

  test("resolves index.html directly", () => {
    const idx = resolveEmbeddedAsset(table, INDEX_REQUEST_PATH);
    expect(idx?.source).toBe("index.html");
    expect(idx?.contentType).toBe("text/html; charset=utf-8");
  });

  test("falls back to index.html for the bare root", () => {
    const root = resolveEmbeddedAsset(table, "/");
    expect(root?.source).toBe("index.html");
    expect(root?.contentType).toBe("text/html; charset=utf-8");
  });

  test("falls back to index.html for an unknown extensionless client route", () => {
    const route = resolveEmbeddedAsset(table, "/branch/feature%2Fx");
    expect(route?.source).toBe("index.html");

    const deep = resolveEmbeddedAsset(table, "/session/abc123/0");
    expect(deep?.source).toBe("index.html");
  });

  test("returns undefined for a missing asset request (has an extension)", () => {
    // A missing hashed asset must 404, NOT serve index.html as a stylesheet/script.
    expect(resolveEmbeddedAsset(table, "/assets/gone-00000000.js")).toBeUndefined();
    expect(resolveEmbeddedAsset(table, "/missing.css")).toBeUndefined();
  });
});

describe("contentTypeFor", () => {
  test("infers known extensions and defaults unknown ones", () => {
    expect(contentTypeFor("/index.html")).toBe("text/html; charset=utf-8");
    expect(contentTypeFor("x.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeFor("a/b/c.woff2")).toBe("font/woff2");
    expect(contentTypeFor("noext")).toBe("application/octet-stream");
    expect(contentTypeFor("weird.xyz")).toBe("application/octet-stream");
  });
});
