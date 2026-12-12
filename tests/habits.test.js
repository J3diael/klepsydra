import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { streak, bestStreak, isRestDay, hDone } from "../src/lib/habits.js";

const H = (days, goal) => ({goal, log:Object.fromEntries(days.map(d => [d, goal || 1]))});
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 12, 10, 0)); }); // Sat 12 Dec 2026
afterEach(() => vi.useRealTimers());

describe("habits", () => {
  it("Sunday is a rest day only in a 6-day week", () => { expect(isRestDay("2026-12-13", 6)).toBe(true); expect(isRestDay("2026-12-13", 7)).toBe(false); });
  it("needs the full count to be done", () => { expect(hDone({goal:3, log:{"2026-12-12":2}}, "2026-12-12")).toBe(false); });
  it("a skipped Sunday does not break the streak in a 6-day week", () => {
    const x = H(["2026-12-05","2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11","2026-12-12"]);
    expect(streak(x, 6)).toBe(7);
    expect(streak(x, 7)).toBe(6);
  });
  it("today not done yet keeps yesterday's streak", () => { expect(streak(H(["2026-12-10","2026-12-11"]), 6)).toBe(2); });
  it("a missed day breaks the streak", () => { expect(streak(H(["2026-12-09","2026-12-11","2026-12-12"]), 6)).toBe(2); });
  it("best streak finds the longest run", () => {
    const x = H(["2026-11-02","2026-11-03","2026-11-04","2026-11-05","2026-11-10","2026-12-12"]);
    expect(bestStreak(x, 6)).toBe(4);
    expect(bestStreak({log:{}}, 6)).toBe(0);
  });
});
