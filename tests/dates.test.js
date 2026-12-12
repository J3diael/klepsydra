import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ymd, parseYmd, addDays, mondayOf, daysUntil, nextDue } from "../src/lib/dates.js";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 12, 10, 0)); }); // Sat 12 Dec 2026
afterEach(() => vi.useRealTimers());

describe("dates", () => {
  it("round-trips YYYY-MM-DD", () => { expect(ymd(parseYmd("2026-02-03"))).toBe("2026-02-03"); });
  it("adds days across months", () => { expect(ymd(addDays(parseYmd("2026-01-30"), 3))).toBe("2026-02-02"); });
  it("finds Monday of the week", () => {
    expect(ymd(mondayOf(parseYmd("2026-12-12")))).toBe("2026-12-07");
    expect(ymd(mondayOf(parseYmd("2026-12-13")))).toBe("2026-12-07"); // Sunday belongs to the week before
  });
  it("counts days until a date", () => { expect(daysUntil("2026-12-19")).toBe(7); expect(daysUntil("2026-12-11")).toBe(-1); });
});

describe("nextDue", () => {
  it("steps daily, weekly, yearly", () => {
    expect(nextDue("2026-12-12", "daily")).toBe("2026-12-13");
    expect(nextDue("2026-12-12", "weekly")).toBe("2026-12-19");
    expect(nextDue("2026-12-12", "yearly")).toBe("2027-12-12");
  });
  it("skips weekends for weekdays", () => { expect(nextDue("2026-12-11", "weekdays")).toBe("2026-12-14"); });
  it("clamps monthly to the last day", () => {
    vi.setSystemTime(new Date(2027, 0, 1));
    expect(nextDue("2027-01-31", "monthly")).toBe("2027-02-28");
  });
  it("never returns a past date", () => { expect(nextDue("2026-11-01", "weekly")).toBe("2026-12-13"); });
});
