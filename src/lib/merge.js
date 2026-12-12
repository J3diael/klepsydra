// Three-way merge of two copies of the vault data (L = this device, R = the other) against
// their last common copy B. Lists merge per record by id, objects per key.
export const jsonEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const normData = d => d ? JSON.stringify(Object.assign({}, d, {meta:Object.assign({}, d.meta, {updated:0})})) : "";
export const stamp = x => (x && (x.updated || x.doneAt || x.created || x.at || x.t)) || 0;
export function newer(y, z){
  const w = stamp(z) > stamp(y) ? z : y, o = w === z ? y : z;
  if (w.log && o.log && typeof w.log === "object" && !Array.isArray(w.log)) return Object.assign({}, w, {log:Object.assign({}, o.log, w.log)});
  return w;
}
export function mergeList(B, L, R){
  const idx = a => new Map((a||[]).filter(x => x && x.id != null).map(x => [x.id, x]));
  const b = idx(B), l = idx(L), r = idx(R), out = [], seen = new Set();
  const pick = id => {
    const x = b.get(id), y = l.get(id), z = r.get(id);
    if (jsonEq(y, z)) return y;
    if (!x) return !y ? z : !z ? y : newer(y, z);   // added on one or both sides
    if (jsonEq(y, x)) return z;                      // only the other device changed (or deleted) it
    if (jsonEq(z, x)) return y;                      // only this device changed (or deleted) it
    if (!y) return z; if (!z) return y;              // an edit beats a delete
    return newer(y, z);                              // both edited: the latest edit wins
  };
  for (const id of [...l.keys(), ...r.keys()]) if (!seen.has(id)){ seen.add(id); const v = pick(id); if (v) out.push(v); }
  for (const x of (L||[])) if (!x || x.id == null) out.push(x);
  return out;
}
export function mergeObj(B, L, R){
  const out = {};
  for (const k of new Set([...Object.keys(L||{}), ...Object.keys(R||{})])){
    const b = B?.[k], l = L?.[k], r = R?.[k];
    const v = jsonEq(l, b) ? r : l;
    if (v !== undefined) out[k] = v;
  }
  return out;
}
export function mergeLog(L, R){
  const key = e => `${e.t}|${e.mod}|${e.act}|${e.name}`, m = new Map();
  for (const e of [...(L||[]), ...(R||[])]) if (e) m.set(key(e), e);
  return [...m.values()].sort((a,b) => b.t - a.t).slice(0, 400);
}
export function mergeData(B, L, R){
  B = B || {}; const out = {};
  for (const k of new Set([...Object.keys(L), ...Object.keys(R)])){
    const b = B[k], l = L[k], r = R[k];
    if (k === "log") out[k] = mergeLog(l, r);
    else if (Array.isArray(l) || Array.isArray(r)) out[k] = mergeList(b, l, r);
    else if (l && r && typeof l === "object" && typeof r === "object") out[k] = mergeObj(b, l, r);
    else out[k] = jsonEq(l, b) ? r : (l === undefined ? r : l);
  }
  out.sync = L.sync;
  out.meta = Object.assign({}, out.meta, {updated:Math.max(L.meta?.updated||0, R.meta?.updated||0)});
  return out;
}
