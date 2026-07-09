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
