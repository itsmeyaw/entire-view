import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import type {
  BranchDetail,
  DomainSnapshot,
  LandingCommit,
  Transcript,
} from "@entire-view/lib";

// Capture the REAL ./trpc module before mocking, so afterAll can re-register it.
const realTrpcModule = await import("./trpc");

// Controllable spies standing in for the tRPC vanilla client's procedures.
const snapshotQuery = mock(async (): Promise<DomainSnapshot> => {
  throw new Error("snapshotQuery not configured");
});
const branchQuery = mock(async (_input: { branch: string }): Promise<BranchDetail> => {
  throw new Error("branchQuery not configured");
});
const sessionQuery = mock(
  async (_input: { checkpointId: string; index: number }): Promise<Transcript> => {
    throw new Error("sessionQuery not configured");
  },
);
const landingCommitQuery = mock(
  async (_input: { checkpointId: string }): Promise<LandingCommit | null> => null,
);
const openFileMutate = mock(
  async (_input: { path: string }): Promise<{ path: string }> => ({ path: "" }),
);

// Bun's mock.module is process-global and persists in the module cache for the
// rest of the `bun test` run. Per-file restore is NOT reliable in Bun 1.3.14
// (verified: neither re-mocking in afterAll nor mock.restore() re-propagates
// the real module to a LATER file's already-cached import). We therefore make
// the mock HARMLESS-IF-LEAKED by exposing the FULL trpc surface other suites
// reach through lib/events.ts: Dashboard/live-refresh's default
// subscribeToSnapshots calls trpc.onSnapshot.subscribe(...).unsubscribe(), so
// we provide a no-op subscription (those suites inject their own fetchers/
// subscribeToSnapshots anyway). The afterAll restore below is belt-and-braces
// for any Bun version where re-mocking DOES propagate.
mock.module("./trpc", () => ({
  trpc: {
    snapshot: { query: snapshotQuery },
    branch: { query: branchQuery },
    session: { query: sessionQuery },
    landingCommit: { query: landingCommitQuery },
    openFile: { mutate: openFileMutate },
    onSnapshot: {
      subscribe: () => ({ unsubscribe() {} }),
    },
  },
}));

// Import the SUT AFTER registering the module mock. A dynamic import (rather
// than a static `import ... from "./api"`, which Bun would hoist above the
// mock.module call) guarantees api.ts binds to the mocked trpc client.
const {
  fetchBranchDetail,
  fetchLandingCommit,
  fetchSessionTranscript,
  openFileInEditor,
} = await import("./api");

afterEach(() => {
  snapshotQuery.mockClear();
  branchQuery.mockClear();
  sessionQuery.mockClear();
  landingCommitQuery.mockClear();
  openFileMutate.mockClear();
});

// Re-register the real ./trpc when this suite finishes, so the mock does not
// leak into later suites on Bun versions where re-mocking propagates. (In Bun
// 1.3.14 this is a no-op for already-cached imports; the complete mock surface
// above is what actually keeps a leak harmless.)
afterAll(() => {
  mock.module("./trpc", () => realTrpcModule);
});

const emptyStats: BranchDetail["stats"] = {
  totalTokens: {
    inputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    apiCallCount: 0,
  },
  filesTouchedCount: 0,
  sessionCount: 0,
  checkpointCount: 0,
};

describe("fetchBranchDetail", () => {
  test("passes the branch through and forwards the result", async () => {
    const detail: BranchDetail = {
      branch: "feature/x",
      commitsAhead: [],
      timeline: [],
      stats: emptyStats,
    };
    branchQuery.mockResolvedValueOnce(detail);

    const result = await fetchBranchDetail("feature/x");

    expect(branchQuery).toHaveBeenCalledTimes(1);
    expect(branchQuery).toHaveBeenCalledWith({ branch: "feature/x" });
    expect(result).toBe(detail);
  });

  test("propagates a rejection from the branch query", async () => {
    branchQuery.mockRejectedValueOnce(new Error("boom"));
    await expect(fetchBranchDetail("main")).rejects.toThrow(/boom/);
  });
});

describe("fetchSessionTranscript", () => {
  test("passes (checkpointId, index) through and forwards the result", async () => {
    const transcript: Transcript = {
      session: { checkpointId: "4c79817c4e8d", index: 0 },
      items: [{ kind: "user", text: "hi" }],
      warnings: [],
    } as unknown as Transcript;
    sessionQuery.mockResolvedValueOnce(transcript);

    const result = await fetchSessionTranscript("4c79817c4e8d", 0);

    expect(sessionQuery).toHaveBeenCalledTimes(1);
    expect(sessionQuery).toHaveBeenCalledWith({
      checkpointId: "4c79817c4e8d",
      index: 0,
    });
    expect(result).toBe(transcript);
  });
});

describe("fetchLandingCommit", () => {
  test("returns the landing commit when the query resolves an object", async () => {
    const payload: LandingCommit = {
      checkpointId: "90bb4c56307d",
      sha: "a".repeat(40),
      shortSha: "aaaaaaa",
      subject: "feat: land",
      message: "feat: land\n\nEntire-Checkpoint: 90bb4c56307d",
      trailers: { checkpoint: "90bb4c56307d" },
      files: [],
    };
    landingCommitQuery.mockResolvedValueOnce(payload);

    const lc = await fetchLandingCommit("90bb4c56307d");

    expect(landingCommitQuery).toHaveBeenCalledWith({
      checkpointId: "90bb4c56307d",
    });
    expect(lc).toBe(payload);
  });

  test("maps a null result to undefined", async () => {
    landingCommitQuery.mockResolvedValueOnce(null);
    const lc = await fetchLandingCommit("ffffffffffff");
    expect(lc).toBeUndefined();
  });
});

describe("openFileInEditor", () => {
  test("calls the openFile mutation with the path", async () => {
    openFileMutate.mockResolvedValueOnce({ path: "/abs/CLAUDE.md" });

    await openFileInEditor("CLAUDE.md");

    expect(openFileMutate).toHaveBeenCalledTimes(1);
    expect(openFileMutate).toHaveBeenCalledWith({ path: "CLAUDE.md" });
  });

  test("propagates a rejection from the mutation", async () => {
    openFileMutate.mockRejectedValueOnce(
      new Error("path is outside the repository"),
    );
    await expect(openFileInEditor("../../etc/passwd")).rejects.toThrow(
      /outside the repository/,
    );
  });
});
