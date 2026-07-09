// Bun test preload: register happy-dom globals (document, window, ...) so
// React Testing Library can render components under Bun's test runner without
// a real browser.
//
// happy-dom's GlobalRegistrator also swaps in its own `fetch`, which cannot
// reach a real localhost server (it fails to parse Bun's responses). Since the
// server tests (Seam 2) rely on Bun's native `fetch` against a live server, we
// capture the native `fetch` first and restore it after registration. Frontend
// tests never hit the network (they inject a `fetchSnapshot`), so keeping the
// native fetch is safe for both suites.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const nativeFetch = globalThis.fetch;

GlobalRegistrator.register();

globalThis.fetch = nativeFetch;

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
