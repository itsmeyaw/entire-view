import { afterEach, describe, expect, test } from "bun:test";
import { copyText } from "./clipboard";

const originalClipboard = (
  globalThis as { navigator?: Navigator }
).navigator?.clipboard;

afterEach(() => {
  // Restore whatever clipboard (if any) existed before each test's stub.
  if (typeof globalThis.navigator === "object") {
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
      writable: true,
    });
  }
});

function stubClipboard(
  writeText: (text: string) => Promise<void>,
): { calls: string[] } {
  const calls: string[] = [];
  const clipboard = {
    writeText: (text: string) => {
      calls.push(text);
      return writeText(text);
    },
  };
  if (typeof globalThis.navigator !== "object") {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
  }
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: clipboard,
    configurable: true,
    writable: true,
  });
  return { calls };
}

describe("copyText", () => {
  test("writes the exact text to the Clipboard API", async () => {
    const { calls } = stubClipboard(() => Promise.resolve());

    await copyText("entire session resume main");

    expect(calls).toEqual(["entire session resume main"]);
  });

  test("copies full ids verbatim (never truncated)", async () => {
    const { calls } = stubClipboard(() => Promise.resolve());
    const fullId = "b591971e-f20a-4d42-9916-f8de02d0f617";

    await copyText(fullId);

    expect(calls[0]).toBe(fullId);
  });

  test("rejects when the Clipboard API is unavailable", async () => {
    if (typeof globalThis.navigator === "object") {
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }
    await expect(copyText("x")).rejects.toThrow(/clipboard/i);
  });
});
