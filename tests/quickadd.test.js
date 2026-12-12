import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { parseQuick } from "../src/lib/quickadd.js";

const lists = [{id:"L1", name:"Bills"}, {id:"L2", name:"Side Projects"}];
const P = (s, skip) => parseQuick(s, skip, lists);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 12, 10, 0)); }); // Sat 12 Dec 2026, 10:00
afterEach(() => vi.useRealTimers());

describe("parseQuick", () => {
  it("parses the full example", () => {
    const o = P("Pay rent tomorrow 3pm !high #home ^Bills every month");
    expect(o).toMatchObject({title:"Pay rent", due:"2026-12-13", time:"15:00", priority:"high", tags:["home"], list:"L1", rep:"monthly"});
  });
  it("offers a new list for an unknown ^name", () => { expect(P("Draft logo ^Senyales")).toMatchObject({list:"", newList:"Senyales", title:"Draft logo"}); });
  it("matches list names without spaces", () => { expect(P("Fix bug ^sideprojects").list).toBe("L2"); });
  it("keeps short date words inside a sentence", () => {
    expect(P("Call Tom about the sat dish")).toMatchObject({title:"Call Tom about the sat dish", due:""});
    expect(P("Mon cheri chocolates").due).toBe("");
  });
  it("reads short date words at the end or after on/next/by", () => {
    expect(P("Call mom tom").due).toBe("2026-12-13");
    expect(P("Laundry on mon please").due).toBe("2026-12-14");
    expect(P("Market sat").due).toBe("2026-12-12");
  });
  it("reads full weekday names anywhere", () => { expect(P("Wednesday groceries").due).toBe("2026-12-16"); });
  it("reads month dates and rolls past ones into next year", () => {
    expect(P("Dentist dec 20").due).toBe("2026-12-20");
    expect(P("Renew passport 3 jan").due).toBe("2027-01-03");
    expect(P("Old thing 12/1").due).toBe("2027-12-01");
  });
  it("puts a time-only task on tomorrow once the time has passed", () => {
    expect(P("Standup 9am").due).toBe("2026-12-13");
    expect(P("Lunch at noon").due).toBe("2026-12-12");
  });
  it("tonight means today at 20:00", () => { expect(P("Read tonight")).toMatchObject({due:"2026-12-12", time:"20:00"}); });
  it("every weekday name sets weekly from that day", () => { expect(P("Gym every tuesday")).toMatchObject({rep:"weekly", due:"2026-12-15", title:"Gym"}); });
  it("in N weeks", () => { expect(P("Review in 2 weeks").due).toBe("2026-12-26"); });
  it("skip keeps a part as plain text", () => {
    const o = P("Watch Friday Night Lights", new Set(["date"]));
    expect(o).toMatchObject({title:"Watch Friday Night Lights", due:""});
    expect(P("Watch Friday Night Lights").found).toContain("date");
  });
  it("collects several tags once each", () => { expect(P("Plan #work #q1 #work").tags).toEqual(["work","q1"]); });
});
