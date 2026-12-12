// Habit streak maths. `week` is 6 (Monday to Saturday, Sunday is a rest day) or 7.
import { ymd, todayStr, parseYmd, addDays } from "./dates.js";

export const isRestDay = (day, week) => week === 6 && parseYmd(day).getDay() === 0;
export const hGoal = x => Math.max(1, +x.goal || 1);
export const hCount = (x, day) => +x.log[day] || 0;           // older entries store 1
export const hDone = (x, day) => hCount(x, day) >= hGoal(x);

// Current streak. Today only counts once it is done; until then the streak runs to yesterday.
export function streak(x, week){
  let d = new Date(); const t = ymd(d);
  if (isRestDay(t, week) || !hDone(x, t)) d = addDays(d, -1);
  let n = 0;
  for (let i = 0; i < 4000; i++, d = addDays(d, -1)){ const s = ymd(d); if (isRestDay(s, week)) continue; if (!hDone(x, s)) break; n++; }
  return n;
}
export function bestStreak(x, week){
  const ds = Object.keys(x.log).filter(s => hDone(x, s)).sort(); if (!ds.length) return 0;
  let best = 0, cur = 0; const t = todayStr();
  for (let d = parseYmd(ds[0]); ymd(d) <= t; d = addDays(d, 1)){ const s = ymd(d); if (isRestDay(s, week)) continue; if (hDone(x, s)){ cur++; best = Math.max(best, cur); } else if (s !== t) cur = 0; }
  return best;
}
