// Bun test preload: register happy-dom globals (document, window, ...) so
// React Testing Library can render components under Bun's test runner without
// a real browser.
//
// happy-dom's GlobalRegistrator also swaps in its own `fetch` (and the
// `Request`/`Response`/`Headers` classes), which cannot reach a real localhost
// server nor interoperate with Bun's HTTP server (`server.raw.fetch` rejects a
// happy-dom `Request` as a non-string Object). Bun runs every test file in ONE
// process, so this preload's globals leak into the server tests (Seam 2), which
// rely on Bun's native fetch primitives against a live server. We capture the
// native fetch primitives first and restore them after registration. Frontend
// tests never hit the network (they inject fetchers), so keeping the native
// implementations is safe for both suites.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const nativeFetch = globalThis.fetch;
const nativeRequest = globalThis.Request;
const nativeResponse = globalThis.Response;
const nativeHeaders = globalThis.Headers;

GlobalRegistrator.register();

globalThis.fetch = nativeFetch;
globalThis.Request = nativeRequest;
globalThis.Response = nativeResponse;
globalThis.Headers = nativeHeaders;

// happy-dom does not implement `Element.prototype.getAnimations` (part of the
// Web Animations API). shadcn's base-ui ScrollArea (used by BranchDetail (#4)
// and SessionDetail (#5)) calls it from a deferred timeout after render to
// recompute scrollbar geometry; without it the timeout throws noisy (but
// harmless) errors after tests complete. Provide a no-op stub so component
// output stays pristine. Guarded so we never clobber a real implementation if
// happy-dom adds one later.
const elementProto = globalThis.Element?.prototype as
  | (Element & { getAnimations?: () => Animation[] })
  | undefined;
if (elementProto && typeof elementProto.getAnimations !== "function") {
  elementProto.getAnimations = function getAnimations(): Animation[] {
    return [];
  };
}
