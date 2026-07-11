/**
 * The tRPC vanilla client — the frontend's single entry to the server (SEAM 2).
 *
 * Type-safe end to end: `AppRouter` is imported TYPE-ONLY from the server
 * package (erased at build; no runtime coupling), so every query/mutation/
 * subscription is inferred from the server's procedures (see ADR 0003).
 *
 * We deliberately use the VANILLA client (no TanStack Query): the components
 * already take injectable fetcher props, so `api.ts`/`events.ts` wrap this
 * client behind the same function signatures they had over `fetch`, and tests
 * keep injecting fakes with zero new infrastructure.
 *
 * Links:
 *   - `httpSubscriptionLink` handles the `onSnapshot` subscription over SSE.
 *   - `httpBatchLink` handles queries + the `openFile` mutation.
 * `splitLink` routes each operation to the right link by type. In dev, Vite
 * proxies `/trpc` to the Bun server (see vite.config.ts); in prod the same-origin
 * Bun server serves both the app and `/trpc`.
 */

import {
  createTRPCClient,
  httpBatchLink,
  httpSubscriptionLink,
  splitLink,
} from "@trpc/client";
import type { AppRouter } from "@entire-view/server";

/** Base URL for the tRPC endpoint. Same-origin; `/trpc` is proxied in dev. */
const TRPC_URL = "/trpc";

/** The shared vanilla tRPC client used by the default api/events wrappers. */
export const trpc = createTRPCClient<AppRouter>({
  links: [
    splitLink({
      condition: (op) => op.type === "subscription",
      true: httpSubscriptionLink({ url: TRPC_URL }),
      false: httpBatchLink({ url: TRPC_URL }),
    }),
  ],
});

/** The client type, for props/tests that want to inject a fake. */
export type TrpcClient = typeof trpc;
