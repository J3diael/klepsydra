// Quick-add parser: "Pay rent tomorrow 3pm !high #home ^Bills every month" → structured task.
import { pad, ymd, todayStr, addDays } from "./dates.js";
export const WD = ["sun","mon","tue","wed","thu","fri","sat"], MON = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
const WDRE = "(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thu|friday|fri|saturday|sat|sunday|sun)";
export function nextWd(i){ const d = new Date(); return ymd(addDays(d, (i - d.getDay() + 7) % 7)); }
export function mkDate(mo, day, yr){ const n = new Date(); const y = yr ? (+yr < 100 ? 2000 + +yr : +yr) : n.getFullYear(); let d = new Date(y, mo, day); if (!yr && ymd(d) < todayStr()) d = new Date(y+1, mo, day); return ymd(d); }
// Short date words (tom, sun, sat, mon…) are also ordinary words or names, so they only count at
// the very end of the text or right after on/next/by/this. Full words (tomorrow, saturday) count anywhere.
// `skip` holds parts the person tapped to keep as plain text: date, time, rep, prio, tags, list.
export const WD_FULL = "(monday|tuesday|wednesday|thursday|friday|saturday|sunday)", WD_SHORT = "(mon|tues|tue|wed|thurs|thu|fri|sat|sun)";
export const shortRe = tok => new RegExp(`\\s(?:(?:on|next|by|this)\\s+${tok}(?=\\s)|${tok}(?=\\s*$))`, "i");
export function parseQuick(raw, skip, lists = []){
  skip = skip || new Set();
  let s = " " + raw + " "; const o = {due:"", time:"", priority:"", tags:[], list:"", newList:"", rep:"", found:[]};
  const cut = re => { const m = s.match(re); if (m) s = s.replace(m[0], " "); return m; };
  const wdIndex = w => WD.indexOf(w.slice(0,3).toLowerCase());
  let m;
  if (!skip.has("rep")){
    if (cut(/\s(every\s?day|daily)(?=\s)/i)) o.rep = "daily";
    else if (cut(/\severy\s+weekdays?(?=\s)/i)) o.rep = "weekdays";
    else if ((m = cut(new RegExp("\\severy\\s+"+WDRE+"(?=\\s)","i")))){ o.rep = "weekly"; o.due = nextWd(wdIndex(m[1])); }
    else if (cut(/\s(every\s+week|weekly)(?=\s)/i)) o.rep = "weekly";
    else if (cut(/\s(every\s+month|monthly)(?=\s)/i)) o.rep = "monthly";
    else if (cut(/\s(every\s+year|yearly)(?=\s)/i)) o.rep = "yearly";
    if (o.rep) o.found.push("rep");
  }
  if (!skip.has("prio") && (m = cut(/\s!(high|h|medium|med|m|low|l|1|2|3)(?=\s)/i))){ o.priority = {high:"high",h:"high","1":"high",medium:"med",med:"med",m:"med","2":"med",low:"low",l:"low","3":"low"}[m[1].toLowerCase()]; o.found.push("prio"); }
  if (!skip.has("tags")){ while ((m = cut(/\s#([^\s#]+)(?=\s)/))) if (!o.tags.includes(m[1])) o.tags.push(m[1]); if (o.tags.length) o.found.push("tags"); }
  if (!skip.has("list") && (m = cut(/\s\^([^\s]+)(?=\s)/))){ const L = lists.find(l => l.name.toLowerCase().replace(/\s+/g,"") === m[1].toLowerCase()); if (L) o.list = L.id; else o.newList = m[1]; o.found.push("list"); }
  if (!skip.has("time")){
    if ((m = cut(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)(?=\s)/i))){ const hh = (+m[1]) % 12 + (m[3].toLowerCase()==="pm" ? 12 : 0); o.time = pad(hh)+":"+(m[2]||"00"); }
    else if ((m = cut(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/))) o.time = pad(+m[1])+":"+m[2];
    else if (cut(/\s(at\s+)?noon(?=\s)/i)) o.time = "12:00";
    if (!skip.has("date") && cut(/\stonight(?=\s)/i)){ o.due = todayStr(); o.time = o.time || "20:00"; }
    if (o.time) o.found.push("time");
  }
  if (!skip.has("date") && !o.due){
    if (cut(/\s(?:on\s+|by\s+)?today(?=\s)/i) || cut(shortRe("tod"))) o.due = todayStr();
    else if (cut(/\s(?:on\s+|by\s+)?tomorrow(?=\s)/i) || cut(shortRe("(?:tmrw|tmr|tom)"))) o.due = ymd(addDays(new Date(),1));
    else if (cut(/\snext\s+week(?=\s)/i)) o.due = ymd(addDays(new Date(),7));
    else if ((m = cut(/\sin\s+(\d+)\s+(days?|weeks?)(?=\s)/i))) o.due = ymd(addDays(new Date(), +m[1]*(m[2][0].toLowerCase()==="w" ? 7 : 1)));
    else if ((m = cut(new RegExp("\\s(?:on\\s+|next\\s+|by\\s+|this\\s+)?"+WD_FULL+"(?=\\s)","i"))) || (m = cut(shortRe(WD_SHORT)))) o.due = nextWd(wdIndex(m[1] || m[2]));
    else if ((m = cut(/\s(?:on\s+|by\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/))) o.due = mkDate(+m[1]-1, +m[2], m[3]);
    else if ((m = cut(new RegExp("\\s(?:on\\s+|by\\s+)?("+MON.join("|")+")[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?=\\s)","i")))) o.due = mkDate(MON.indexOf(m[1].toLowerCase()), +m[2]);
    else if ((m = cut(new RegExp("\\s(?:on\\s+|by\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+("+MON.join("|")+")[a-z]*(?=\\s)","i")))) o.due = mkDate(MON.indexOf(m[2].toLowerCase()), +m[1]);
    if (o.due) o.found.push("date");
  }
  if (o.time && !o.due){ const n = new Date(), [hh,mi] = o.time.split(":").map(Number); o.due = (hh*60+mi <= n.getHours()*60+n.getMinutes()) ? ymd(addDays(n,1)) : todayStr(); }
  if (o.rep && !o.due) o.due = todayStr();
  o.title = s.trim().replace(/\s+/g," ");
  return o;
}
