import { describe, it, expect } from "vitest";
import { pruneRepeatCopies } from "../src/lib/prune.js";

const DAY = 86400000, NOW = Date.UTC(2026, 11, 12);
const rep = {id:"r", title:"Water plants", rep:"daily", status:"todo"};
const copy = (days, extra) => Object.assign({id:"c"+days, title:"Water plants", status:"done", rep:"", doneAt:NOW - days*DAY}, extra);

describe("pruneRepeatCopies", () => {
  it("drops copies older than 90 days and keeps newer ones", () => {
    const {tasks, removed} = pruneRepeatCopies([rep, copy(10), copy(89), copy(91), copy(400)], NOW);
    expect(removed).toBe(2);
    expect(tasks.map(x => x.id)).toEqual(["r","c10","c89"]);
  });
  it("uses the `of` link when present, even if the title changed", () => {
    const {removed} = pruneRepeatCopies([rep, copy(120, {of:"r", title:"Old name"})], NOW);
    expect(removed).toBe(1);
  });
  it("keeps ordinary completed tasks that are not repeat copies", () => {
    const {removed} = pruneRepeatCopies([rep, {id:"x", title:"File taxes", status:"done", doneAt:NOW - 300*DAY}], NOW);
    expect(removed).toBe(0);
  });
  it("keeps open tasks and the repeating task itself", () => {
    const {removed} = pruneRepeatCopies([Object.assign({}, rep, {doneAt:NOW - 500*DAY}), copy(200, {status:"todo"})], NOW);
    expect(removed).toBe(0);
  });
});
