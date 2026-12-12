// Repeating tasks leave a completed copy behind every time they are ticked off. A daily task makes
// 365 of them a year, and every one travels with each sync. Copies older than KEEP_DAYS are dropped.
// A copy is recognised by `of` (the repeating task's id, set since 0.13.1) or, for older copies, by a
// still-repeating task with the same title.
export const KEEP_DAYS = 90;
export function pruneRepeatCopies(tasks, nowMs = Date.now(), keepDays = KEEP_DAYS){
  const cutoff = nowMs - keepDays * 86400000;
  const ids = new Set(tasks.filter(x => x.rep).map(x => x.id));
  const titles = new Set(tasks.filter(x => x.rep).map(x => (x.title || "").trim().toLowerCase()));
  const isOldCopy = x => x.status === "done" && !x.rep && x.doneAt && x.doneAt < cutoff &&
    (x.of ? ids.has(x.of) || !tasks.some(y => y.id === x.of) : titles.has((x.title || "").trim().toLowerCase()));
  const kept = tasks.filter(x => !isOldCopy(x));
  return {tasks: kept, removed: tasks.length - kept.length};
}
