// Plain date helpers. Dates are local calendar days written as "YYYY-MM-DD".
export const pad = n => String(n).padStart(2, "0");
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
export const todayStr = () => ymd(new Date());
export const parseYmd = s => { const [y,m,d] = s.split("-").map(Number); return new Date(y, m-1, d); };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };
export const mondayOf = d => { const x = new Date(d); x.setHours(0,0,0,0); x.setDate(x.getDate() - (x.getDay()+6)%7); return x; };
export function daysUntil(ds){ return Math.round((parseYmd(ds) - parseYmd(todayStr()))/86400000); }

// Next due date of a repeating task, never in the past. Monthly clamps to the month's last day.
export function nextDue(d, rep){
  let x = parseYmd(d); const day = x.getDate();
  const step = () => {
    if (rep === "daily") x = addDays(x,1);
    else if (rep === "weekdays"){ do x = addDays(x,1); while (x.getDay() === 0 || x.getDay() === 6); }
    else if (rep === "weekly") x = addDays(x,7);
    else if (rep === "monthly"){ x = new Date(x.getFullYear(), x.getMonth()+1, 1); x.setDate(Math.min(day, new Date(x.getFullYear(), x.getMonth()+1, 0).getDate())); }
    else if (rep === "yearly") x = new Date(x.getFullYear()+1, x.getMonth(), x.getDate());
  };
  step(); while (ymd(x) < todayStr()) step();
  return ymd(x);
}
