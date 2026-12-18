import { describe, it, expect, beforeEach, vi } from "vitest";
import { redis } from "../../../../lib/redis.js";
import {
  runReleaseRefreshWithLock,
  releaseRefreshSchedule,
  RELEASE_REFRESH_LOCK_KEY,
} from "../release-refresh.scheduler.js";

const noopLog = { info: vi.fn(), error: vi.fn() } as never;

beforeEach(async () => {
  await redis.del(RELEASE_REFRESH_LOCK_KEY);
});

describe("runReleaseRefreshWithLock", () => {
  it("pose le verrou et lance le run", async () => {
    const run = vi.fn(async () => ({ checked: 0, updated: 0, failedBatches: 0, failedGames: 0 }));
    const summary = await runReleaseRefreshWithLock(noopLog, run);
    expect(run).toHaveBeenCalledOnce();
    expect(summary).toEqual({ checked: 0, updated: 0, failedBatches: 0, failedGames: 0 });
  });

  it("ne lance rien si le verrou est deja pris (autre instance)", async () => {
    await redis.set(RELEASE_REFRESH_LOCK_KEY, "1", "EX", 60);
    const run = vi.fn(async () => ({ checked: 0, updated: 0, failedBatches: 0, failedGames: 0 }));
    const summary = await runReleaseRefreshWithLock(noopLog, run);
    expect(run).not.toHaveBeenCalled();
    expect(summary).toBeNull();
  });
});

describe("releaseRefreshSchedule", () => {
  it.each([
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "6" }, { pattern: "0 6 * * *", invalid: false }],
    [{ RELEASE_REFRESH_ENABLED: "true" }, { pattern: "0 6 * * *", invalid: false }],
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "0" }, { pattern: "0 0 * * *", invalid: false }],
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "23" }, { pattern: "0 23 * * *", invalid: false }],
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "24" }, { pattern: null, invalid: true }],
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "abc" }, { pattern: null, invalid: true }],
    [{ RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "6.5" }, { pattern: null, invalid: true }],
    [{ RELEASE_REFRESH_ENABLED: "false", RELEASE_REFRESH_HOUR: "6" }, { pattern: null, invalid: false }],
    [{ RELEASE_REFRESH_HOUR: "6" }, { pattern: null, invalid: false }],
  ])("%j -> %j", (env, expected) => {
    expect(releaseRefreshSchedule(env)).toEqual(expected);
  });
});
