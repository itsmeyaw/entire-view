/**
 * tRPC initialization + request context — SEAM 2 core.
 *
 * The context carries everything a procedure needs to serve a request against a
 * specific repository: the `repoDir` the server was started for, plus the two
 * injectable seams the old REST server exposed for the `openFile` mutation (a
 * spawn function and the editor environment). Keeping these on the context
 * means `appRouter.createCaller(ctx)` can drive every procedure in tests with
 * NO HTTP and NO real editor — the same testability the REST handlers had.
 *
 * There is no auth/session layer: entire-view binds to localhost for a single
 * local user (see server.ts), so the context is just the ambient repo + seams.
 */

import { initTRPC } from "@trpc/server";

/** Per-request context shared by every procedure. */
export interface Context {
  /** Directory inside the git repository this server serves. */
  repoDir: string;
  /**
   * Editor launcher for the `openFile` mutation. Defaults (in the HTTP adapter)
   * to a detached `Bun.spawn`; tests inject a spy so no editor opens and the
   * exact argv can be asserted. Never mutates git/`entire` state.
   */
  spawnEditor: (argv: string[]) => void;
  /** Environment used to resolve `$VISUAL`/`$EDITOR`. Injectable for tests. */
  editorEnv: Record<string, string | undefined>;
}

const t = initTRPC.context<Context>().create();

/** Build a router / merge routers. */
export const router = t.router;
/** A public procedure (no auth — localhost single-user tool). */
export const publicProcedure = t.procedure;
