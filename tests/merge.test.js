import { describe, it, expect } from "vitest";
import { mergeData, mergeList, mergeObj, mergeLog } from "../src/lib/merge.js";

const t = (id, title, updated, extra) => Object.assign({id, title, updated}, extra);

describe("mergeList", () => {
  const B = [t("a","A",1), t("b","B",1), t("c","C",1)];
  it("keeps one-sided edits and additions from both sides", () => {
    const L = [t("a","A2",2), t("b","B",1), t("c","C",1), t("l","new here",3)];
    const R = [t("a","A",1), t("b","B3",3), t("c","C",1), t("r","new there",4)];
    const out = mergeList(B, L, R);
    expect(out.map(x => x.id + ":" + x.title)).toEqual(["a:A2","b:B3","c:C","l:new here","r:new there"]);
  });
  it("honours a delete when the other side did not touch the record", () => {
    expect(mergeList(B, [t("a","A",1), t("b","B",1)], B).map(x => x.id)).toEqual(["a","b"]);
  });
  it("an edit beats a delete", () => {
    expect(mergeList(B, [t("a","A",1), t("b","B",1)], [t("a","A",1), t("b","B",1), t("c","C edited",5)]).find(x => x.id === "c").title).toBe("C edited");
  });
  it("both edited: the later edit wins, and habit logs are combined", () => {
    const b = [{id:"h", name:"Run", updated:1, log:{"2026-12-01":1}}];
    const L = [{id:"h", name:"Run", updated:2, log:{"2026-12-01":1, "2026-12-02":1}}];
    const R = [{id:"h", name:"Running", updated:3, log:{"2026-12-01":1, "2026-12-03":1}}];
    const [x] = mergeList(b, L, R);
    expect(x.name).toBe("Running");
    expect(Object.keys(x.log).sort()).toEqual(["2026-12-01","2026-12-02","2026-12-03"]);
  });
});

describe("mergeObj and mergeLog", () => {
  it("merges object keys independently", () => {
    expect(mergeObj({a:1, b:1}, {a:2, b:1}, {a:1, b:3, c:4})).toEqual({a:2, b:3, c:4});
  });
  it("dedupes and sorts the activity log, newest first", () => {
    const e = (t, act) => ({t, mod:"Tasks", act, name:"x"});
    expect(mergeLog([e(1,"a"), e(3,"c")], [e(3,"c"), e(2,"b")]).map(x => x.t)).toEqual([3,2,1]);
  });
});

describe("mergeData", () => {
  it("merges each part and keeps this device's sync settings", () => {
    const B = {tasks:[t("a","A",1)], settings:{theme:"dark", habitWeek:6}, meta:{updated:1}, sync:{id:"me"}};
    const L = {tasks:[t("a","A",1), t("b","B",2)], settings:{theme:"light", habitWeek:6}, meta:{updated:2}, sync:{id:"me"}};
    const R = {tasks:[t("a","A edited",3)], settings:{theme:"dark", habitWeek:7}, meta:{updated:3}, sync:{id:"other"}};
    const out = mergeData(B, L, R);
    expect(out.tasks.map(x => x.title)).toEqual(["A edited","B"]);
    expect(out.settings).toEqual({theme:"light", habitWeek:7});
    expect(out.sync).toEqual({id:"me"});
    expect(out.meta.updated).toBe(3);
  });
  it("works with no common base", () => {
    const out = mergeData(null, {tasks:[t("a","A",1)], meta:{}}, {tasks:[t("b","B",1)], meta:{}});
    expect(out.tasks.map(x => x.id)).toEqual(["a","b"]);
  });
});

describe("field-level merge (both devices edited the same record)", () => {
  it("keeps a title edit from one device and a due-date edit from the other", () => {
    const B = [t("a","Pay rent",1,{due:"2026-12-15", priority:""})];
    const L = [t("a","Pay rent + water",2,{due:"2026-12-15", priority:""})];
    const R = [t("a","Pay rent",3,{due:"2026-12-20", priority:"high"})];
    expect(mergeList(B, L, R, "tasks")[0]).toEqual(t("a","Pay rent + water",3,{due:"2026-12-20", priority:"high"}));
  });
  it("on a true conflict the later edit wins that field only", () => {
    const B = [t("a","A",1,{desc:"x"})], L = [t("a","From L",5,{desc:"x"})], R = [t("a","From R",3,{desc:"y"})];
    expect(mergeList(B, L, R, "tasks")[0]).toMatchObject({title:"From L", desc:"y", updated:5});
  });
  it("merges subtasks by id", () => {
    const s = (id, text, done) => ({id, text, done});
    const B = [t("a","A",1,{subs:[s(1,"one",false), s(2,"two",false)]})];
    const L = [t("a","A",2,{subs:[s(1,"one",true), s(2,"two",false)]})];
    const R = [t("a","A edited",3,{subs:[s(1,"one",false), s(2,"two",false), s(3,"three",false)]})];
    const x = mergeList(B, L, R, "tasks")[0];
    expect(x.title).toBe("A edited");
    expect(x.subs).toEqual([s(1,"one",true), s(2,"two",false), s(3,"three",false)]);
  });
  it("habit logs merge day by day, so an un-tick on one device sticks", () => {
    const B = [{id:"h", name:"Run", updated:1, log:{"d1":1, "d2":1}}];
    const L = [{id:"h", name:"Run", updated:2, log:{"d1":1}}];            // un-ticked d2
    const R = [{id:"h", name:"Run daily", updated:3, log:{"d1":1, "d2":1, "d3":1}}];
    expect(mergeList(B, L, R, "habits")[0]).toEqual({id:"h", name:"Run daily", updated:3, log:{"d1":1, "d3":1}});
  });
  it("keeps the losing note text as a separate note, with the same id on both devices", () => {
    const n = (body, updated, title = "Plan") => ({id:"n", title, body, updated});
    const B = [n("v1", 1)], L = [n("mine", 2)], R = [n("theirs", 3, "Plan 2")];
    const a = mergeList(B, L, R, "notes"), b = mergeList(B, R, L, "notes");
    expect(a.map(x => x.title)).toEqual(["Plan 2", "Plan (other device)"]);
    expect(a.find(x => x.id === "n").body).toBe("theirs");
    expect(a.find(x => x.id !== "n").body).toBe("mine");
    expect(b.map(x => x.id).sort()).toEqual(a.map(x => x.id).sort());
  });
});
