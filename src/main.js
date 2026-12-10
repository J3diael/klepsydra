import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import "./style.css";

(() => {
/* ================= constants ================= */
const PREF = "klepsydra.prefs";             // non-secret look & feel, readable while locked
const ACCENTS = {green:["#2f5d50","#7fb8a6"], blue:["#2b5c9e","#8ab4f8"], purple:["#6a4c93","#c3a6f0"], rose:["#a23e5a","#f2a0b6"], amber:["#8a5a00","#f0c060"], slate:["#3d4a5c","#a9b8cc"]};
const FOLDER_COLORS = ["#2f5d50","#2b5c9e","#6a4c93","#a23e5a","#b26a00","#5a6b2f","#00838f","#616161"];
const CURRENCIES = ["PHP","USD","EUR","GBP","JPY","SGD","AUD","CAD"];
const INCOME_CATS = ["Freelance","Salary","Business","Allowance","Gift","Investment","Other"];
const STATUSES = [["todo","To Do"],["doing","In Progress"],["done","Completed"]];
const PRIOS = [["","None"],["low","Low"],["med","Medium"],["high","High"]];
const CLOCKS = [["Manila","Asia/Manila"],["Tokyo","Asia/Tokyo"],["London","Europe/London"],["New York","America/New_York"]];
const VIEWS = [
  ["dashboard","Dashboard","◧"],["vault","Vault","🔑"],["notes","Notes","✎"],["tasks","Tasks","☑"],
  ["calendar","Calendar","▦"],["income","Income","₱"],["folders","Folders","▤"],["favorites","Favorites","★"],
  ["generator","Generator","⚄"],["activity","Activity","↺"],["settings","Settings","⚙"]
];

/* ================= helpers ================= */
const $ = id => document.getElementById(id);
const te = new TextEncoder(), td = new TextDecoder();
const b64 = buf => { const u = new Uint8Array(buf); let s = ""; for (let i=0;i<u.length;i+=0x8000) s += String.fromCharCode(...u.subarray(i,i+0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : b64(rand(12)));
const now = () => Date.now();
const pad = n => String(n).padStart(2,"0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());
const parseYmd = s => { const [y,m,d] = s.split("-").map(Number); return new Date(y, m-1, d); };
const addDays = (d,n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };
const fmtDate = s => s ? parseYmd(s).toLocaleDateString(undefined,{month:"short",day:"numeric",year: parseYmd(s).getFullYear()!==new Date().getFullYear()?"numeric":undefined}) : "";
const fmtTime = t => new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const money = (n,c) => { try { return new Intl.NumberFormat(undefined,{style:"currency",currency:c||"PHP",maximumFractionDigits:2}).format(n||0); } catch { return (c||"")+" "+(n||0).toFixed(2); } };
function lsGet(k){ try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k,v){ try { localStorage.setItem(k,v); return true; } catch { return false; } }
function lsDel(k){ try { localStorage.removeItem(k); } catch {} }

function h(tag, props, ...kids){
  const el = document.createElement(tag);
  for (const [k,v] of Object.entries(props||{})){
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)){ if (c == null || c === false) continue; el.append(c instanceof Node ? c : String(c)); }
  return el;
}
const opt = (value, text, sel) => h("option", {value, selected: sel ? true : null}, text);

let toastT;
function toast(msg){ const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }

/* ================= prefs (non-secret) ================= */
let prefs = (() => { try { return JSON.parse(lsGet(PREF)) || {}; } catch { return {}; } })();
prefs = Object.assign({theme:"system", accent:"green", font:"normal", name:""}, prefs);
function savePrefs(){ lsSet(PREF, JSON.stringify(prefs)); applyPrefs(); }
function applyPrefs(){
  const r = document.documentElement;
  if (prefs.theme === "system") r.removeAttribute("data-theme"); else r.setAttribute("data-theme", prefs.theme);
  const dark = prefs.theme === "dark" || (prefs.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const a = ACCENTS[prefs.accent] || ACCENTS.green;
  r.style.setProperty("--accent", dark ? a[1] : a[0]);
  r.style.fontSize = {small:"15px", normal:"16px", large:"18px"}[prefs.font] || "16px";
}
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyPrefs);
applyPrefs();

/* ================= legacy crypto: only to import old Jediael / My Vault backups ================= */
async function kek(secret, salt, iters){
  const base = await crypto.subtle.importKey("raw", te.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2", salt, iterations:iters, hash:"SHA-256"}, base, {name:"AES-GCM", length:256}, false, ["encrypt","decrypt"]);
}
async function unwrapKey(w, secret){
  const k = await kek(secret, unb64(w.salt), w.iterations);
  return new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM", iv:unb64(w.iv)}, k, unb64(w.key)));
}
const importDek = bytes => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt","decrypt"]);
async function decryptData(rec, key){
  const pt = await crypto.subtle.decrypt({name:"AES-GCM", iv:unb64(rec.iv)}, key, unb64(rec.data));
  return JSON.parse(td.decode(pt));
}
const isJediaelBackup = r => r && r.app === "Jediael" && r.format === 1 && r.pw && r.rc && typeof r.iv === "string" && typeof r.data === "string";

/* ================= backend (Rust engine: Argon2id + AES-256-GCM + SQLite) ================= */
const api = (cmd, args) => invoke(cmd, args || {});
const errText = e => { const s = String(e?.message ?? e); return s === "wrong_secret" ? null : s; };

/* ================= state ================= */
const S = { key:false, d:null, view:"dashboard", ui:{} };
function blankData(name){
  return {profile:{name:name||"Jediael", created:now()}, settings:{autoLock:5, clipSecs:30, currency:"PHP"},
    folders:[], logins:[], notes:[], tasks:[], income:[], log:[], meta:{lastBackup:0, updated:now()}};
}
function migrate(d){
  const b = blankData(d?.profile?.name);
  for (const k of Object.keys(b)) if (d[k] == null) d[k] = b[k];
  d.settings = Object.assign({}, b.settings, d.settings);
  d.meta = Object.assign({}, b.meta, d.meta);
  return d;
}
let saveChain = Promise.resolve();
function save(){
  if (!S.d) return saveChain;
  S.d.meta.updated = now();
  const json = JSON.stringify(S.d);
  saveChain = saveChain.then(() => api("vault_save", {data:json})).catch(e => toast("Couldn't save: " + (errText(e) || "unknown error")));
  return saveChain;
}
function log(mod, act, name){
  S.d.log.unshift({t:now(), mod, act, name:name||""});
  if (S.d.log.length > 400) S.d.log.length = 400;
}
/* ================= clipboard ================= */
let clipT;
async function copy(text, what){
  if (!text) return toast("Nothing to copy");
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = h("textarea",{style:"position:fixed;opacity:0"}); ta.value = text; document.body.append(ta); ta.select(); try{document.execCommand("copy");}catch{} ta.remove(); }
  const secs = S.d?.settings.clipSecs ?? 30;
  toast(secs ? `${what} copied. Clipboard clears in ${secs} seconds.` : `${what} copied.`);
  clearTimeout(clipT);
  if (secs) clipT = setTimeout(async () => { try { if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText(""); } catch { try { await navigator.clipboard.writeText(""); } catch {} } }, secs*1000);
}

/* ================= auto-lock ================= */
let lockT, hiddenAt = 0;
function bump(){ if (!S.key) return; clearTimeout(lockT); const m = S.d.settings.autoLock; if (m) lockT = setTimeout(lock, m*60000); }
["pointerdown","keydown","scroll","touchstart"].forEach(e => document.addEventListener(e, bump, {passive:true}));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenAt = now();
  else if (S.key && hiddenAt && S.d.settings.autoLock && now()-hiddenAt > S.d.settings.autoLock*60000) lock();
});

/* ================= gates ================= */
function gate(id){
  for (const g of ["g-unsupported","g-create","g-recovery","g-unlock"]) $(g).classList.toggle("hidden", g !== id);
  $("app").classList.toggle("hidden", id !== "app");
}
function lock(){
  clearTimeout(lockT); clearInterval(S.ui.clockT);
  if ($("dlg").open) $("dlg").close();
  const pending = saveChain;
  S.key = false; S.d = null; S.ui = {};
  pending.finally(() => api("vault_lock").catch(() => {}));
  $("main").replaceChildren(); $("side").replaceChildren();
  $("u-pw").value = ""; $("u-err").textContent = "";
  $("f-recover").classList.add("hidden"); $("f-unlock").classList.remove("hidden");
  $("u-hello").textContent = prefs.name ? `Welcome back, ${prefs.name}. Locked.` : "Locked.";
  gate("g-unlock"); setTimeout(() => $("u-pw").focus(), 0);
}

$("f-create").addEventListener("submit", async e => {
  e.preventDefault();
  const a = $("c-pw").value, b = $("c-pw2").value, name = $("c-name").value.trim() || "Jediael";
  if (a.length < 12) return $("c-err").textContent = "Use at least 12 characters. 4 or 5 random words works well.";
  if (a !== b) return $("c-err").textContent = "The two passwords don't match.";
  $("c-err").textContent = ""; $("c-btn").disabled = true; $("c-btn").textContent = "Creating...";
  try {
    S.d = blankData(name);
    log("Vault","created","Klepsydra");
    const code = await api("vault_create", {password:a, data:JSON.stringify(S.d)});
    S.key = true;
    prefs.name = name; savePrefs();
    $("c-pw").value = $("c-pw2").value = "";
    showRecovery(code, () => enterApp());
  } catch (err) { S.d = null; $("c-err").textContent = errText(err) || "Couldn't create the vault."; }
  finally { $("c-btn").disabled = false; $("c-btn").textContent = "Create my vault"; }
});

function showRecovery(code, then){
  $("r-code").textContent = code; $("r-ok").checked = false; $("r-done").disabled = true;
  $("r-copy").onclick = () => copy(code, "Recovery code");
  $("r-ok").onchange = () => $("r-done").disabled = !$("r-ok").checked;
  $("r-done").onclick = () => { $("r-code").textContent = ""; then(); };
  gate("g-recovery");
}

$("f-unlock").addEventListener("submit", async e => {
  e.preventDefault();
  $("u-btn").disabled = true; $("u-btn").textContent = "Unlocking...";
  try {
    S.d = migrate(JSON.parse(await api("vault_unlock", {password:$("u-pw").value})));
    S.key = true;
    $("u-pw").value = ""; $("u-err").textContent = "";
    enterApp();
  } catch (err) { $("u-err").textContent = errText(err) || "That's not the right master password."; }
  finally { $("u-btn").disabled = false; $("u-btn").textContent = "Unlock"; }
});
$("u-forgot").onclick = () => { $("f-recover").classList.remove("hidden"); $("rc-code").focus(); };
$("rc-cancel").onclick = () => $("f-recover").classList.add("hidden");
$("f-recover").addEventListener("submit", async e => {
  e.preventDefault();
  const a = $("rc-pw").value, b = $("rc-pw2").value;
  if (a.length < 12) return $("rc-err").textContent = "Use at least 12 characters.";
  if (a !== b) return $("rc-err").textContent = "The new passwords don't match.";
  $("rc-btn").disabled = true;
  try {
    S.d = migrate(JSON.parse(await api("vault_recover", {code:$("rc-code").value, newPassword:a})));
    S.key = true;
    log("Security","recovered","Master password reset with recovery code");
    await save();
    for (const id of ["rc-code","rc-pw","rc-pw2"]) $(id).value = "";
    $("rc-err").textContent = "";
    enterApp(); toast("New master password set.");
  } catch (err) { $("rc-err").textContent = errText(err) || "That recovery code doesn't match this vault."; }
  finally { $("rc-btn").disabled = false; }
});

/* ================= restore / import ================= */
function pickFile(accept, cb){
  const f = $("file-in"); f.value = ""; f.accept = accept;
  f.onchange = async () => { const file = f.files[0]; if (file) cb(file); };
  f.click();
}
async function restoreBackup(){
  const path = await openFileDialog({multiple:false, directory:false, filters:[{name:"Klepsydra backup", extensions:["json"]}]});
  if (!path) return;
  const st = await api("vault_status");
  if (st.exists && !confirm("Replace everything in Klepsydra with this backup? Your current data will be overwritten.")) return;
  try {
    await saveChain;
    await api("vault_restore_backup", {path});
    lock(); toast("Backup restored. Unlock it with that backup's master password.");
  } catch (err) { toast((errText(err) || "") + " Old Jediael backups go in through Settings → Import instead."); }
}
$("c-restore").onclick = restoreBackup;

/* ================= app shell ================= */
function enterApp(){
  gate("app");
  prefs.name = S.d.profile.name; savePrefs();
  renderSide(); go(S.view || "dashboard"); bump();
}
function renderSide(){
  $("side").replaceChildren(...[
    h("div",{class:"brand"}, h("div",{class:"logo"},"K"), h("strong",null,"Klepsydra")),
    VIEWS.map(([id,label,ic]) => h("button",{class:"nav", type:"button", "aria-current": S.view===id ? "page" : null, onclick:() => go(id)}, h("span",{class:"ic","aria-hidden":"true"},ic), label)),
    h("div",{class:"foot"}, h("button",{class:"nav", type:"button", onclick:lock}, h("span",{class:"ic","aria-hidden":"true"},"🔒"), "Lock"))
  ].flat());
}
function go(view, ui){
  clearInterval(S.ui.clockT);
  S.view = view; S.ui = Object.assign({}, ui||{});
  renderSide(); render(); window.scrollTo(0,0);
}
function render(){
  const fn = {dashboard:vDashboard, vault:vVault, notes:vNotes, tasks:vTasks, calendar:vCalendar, income:vIncome, folders:vFolders, favorites:vFavorites, generator:vGenerator, activity:vActivity, settings:vSettings}[S.view] || vDashboard;
  $("main").replaceChildren(fn());
}
function head(title, ...right){ return h("div",{class:"head"}, h("h1",null,title), right); }

/* ================= dialog helpers ================= */
function openDialog(build){
  const d = $("dlg"); d.replaceChildren(build(() => d.close())); d.showModal();
  const first = d.querySelector("input:not([type=checkbox]),select,textarea"); if (first) first.focus();
}
function field(label, input, hint){ return h("div",null, h("label",null,label), input, hint ? h("div",{class:"hint"},hint) : null); }

/* ================= password tools ================= */
function randInt(n){ const lim = Math.floor(0x100000000/n)*n, a = new Uint32Array(1); do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; }
function generatePw(o){
  const sets = [];
  if (o.upper) sets.push("ABCDEFGHJKLMNPQRSTUVWXYZ");
  if (o.lower) sets.push("abcdefghijkmnopqrstuvwxyz");
  if (o.digits) sets.push("23456789");
  if (o.symbols) sets.push("!@#$%^&*-_=+?");
  if (!sets.length) sets.push("abcdefghijkmnopqrstuvwxyz");
  const all = sets.join(""), out = sets.map(s => s[randInt(s.length)]);
  while (out.length < o.length) out.push(all[randInt(all.length)]);
  for (let i=out.length-1;i>0;i--){ const j = randInt(i+1); [out[i],out[j]] = [out[j],out[i]]; }
  return out.join("").slice(0, o.length);
}
function strength(pw){
  if (!pw) return {score:0, label:"Empty", color:"var(--chip)"};
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26; if (/[A-Z]/.test(pw)) pool += 26; if (/\d/.test(pw)) pool += 10; if (/[^A-Za-z0-9]/.test(pw)) pool += 20;
  let bits = pw.length * Math.log2(pool || 1);
  if (/^(.)\1+$/.test(pw) || /password|qwerty|123456|abc123|iloveyou|admin|letmein/i.test(pw)) bits = Math.min(bits, 20);
  if (/^[A-Za-z]+\d{1,4}[!@#$.]?$/.test(pw)) bits = Math.min(bits, 40);
  const score = bits < 36 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
  return {score, bits:Math.round(bits), label:["Empty","Weak","Fair","Strong","Very strong"][score], color:["var(--chip)","var(--danger)","var(--p-med)","var(--ok)","var(--ok)"][score]};
}
function meter(pw){ const s = strength(pw); return h("div",null, h("div",{class:"meter"}, h("i",{style:`width:${s.score*25}%;background:${s.color}`})), h("div",{class:"hint"}, s.label + (pw ? ` · about ${s.bits} bits` : ""))); }
function reusedSet(){ const c = {}; for (const l of S.d.logins) if (l.pw) c[l.pw] = (c[l.pw]||0)+1; return new Set(Object.keys(c).filter(k => c[k] > 1)); }

/* ================= common bits ================= */
function avatar(text, seed){
  const col = FOLDER_COLORS[[...String(seed||text||"?")].reduce((a,c)=>a+c.charCodeAt(0),0) % FOLDER_COLORS.length];
  return h("div",{class:"av", style:`background:${col}`, "aria-hidden":"true"}, (text||"?").trim()[0] || "?");
}
const folderName = id => S.d.folders.find(f => f.id === id)?.name;
const tagsOf = s => [...new Set(String(s||"").split(",").map(t => t.trim()).filter(Boolean))];
const tagChips = tags => (tags||[]).map(t => h("span",{class:"chip"},"#"+t));
const host = u => { try { return new URL(/^https?:/.test(u) ? u : "https://"+u).hostname.replace(/^www\./,""); } catch { return u||""; } };
function folderSelect(kind, val, withAll){
  const s = h("select",null);
  if (withAll) s.append(opt("", "All folders", !val));
  s.append(opt(withAll ? "__none" : "", "No folder", withAll ? val==="__none" : !val));
  for (const f of S.d.folders.filter(f => f.kind === kind)) s.append(opt(f.id, f.name, val===f.id));
  return s;
}
function favBtn(obj, onChange){
  return h("button",{class:"btn sm ghost", type:"button", title: obj.fav ? "Remove from favorites" : "Add to favorites", "aria-label": obj.fav ? "Remove from favorites" : "Add to favorites",
    onclick: async ev => { ev.stopPropagation(); obj.fav = !obj.fav; await save(); onChange(); }}, h("span",{class: obj.fav ? "star" : "muted"}, obj.fav ? "★" : "☆"));
}

/* ================= DASHBOARD ================= */
function vDashboard(){
  const d = S.d, t = todayStr(), hr = new Date().getHours();
  const greet = hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  const open = d.tasks.filter(x => x.status !== "done");
  const overdue = open.filter(x => x.due && x.due < t).sort((a,b) => a.due.localeCompare(b.due));
  const in7 = ymd(addDays(new Date(),7));
  const upcoming = open.filter(x => x.due && x.due >= t && x.due <= in7).sort((a,b) => a.due.localeCompare(b.due));
  const cur = d.settings.currency, ym = t.slice(0,7);
  const monthInc = d.income.filter(i => i.currency===cur && i.date?.startsWith(ym)).reduce((s,i)=>s+i.amount,0);
  const weak = d.logins.filter(l => l.pw && strength(l.pw).score <= 1).length;
  const reused = reusedSet(), reusedN = d.logins.filter(l => reused.has(l.pw)).length;
  const lb = d.meta.lastBackup, days = lb ? Math.floor((now()-lb)/86400000) : null;
  const backupOk = lb && (days < 7 || d.meta.updated <= lb);

  const clocks = h("div",{class:"grid", style:"grid-template-columns:repeat(2,1fr);gap:.5rem"});
  const tick = () => clocks.replaceChildren(...CLOCKS.map(([n,z]) => h("div",null,
    h("div",{class:"small muted"},n),
    h("div",{style:"font-weight:650;font-size:1.05rem"}, new Date().toLocaleTimeString(undefined,{timeZone:z,hour:"numeric",minute:"2-digit"})),
    h("div",{class:"small muted"}, new Date().toLocaleDateString(undefined,{timeZone:z,weekday:"short",month:"short",day:"numeric"})))));
  tick(); S.ui.clockT = setInterval(tick, 20000);

  const taskLine = x => h("li",{class:"li clickable", onclick:() => editTask(x, render)},
    prioDot(x.priority), h("div",{class:"grow"}, h("div",{class:"name"},x.title), h("div",{class:"due"+(x.due<t?" over":"")}, x.due < t ? "Overdue · "+fmtDate(x.due) : fmtDate(x.due))));
  const protect = [
    [backupOk, backupOk ? `Backup ${days===0?"made today":days+" day(s) ago"}` : lb ? `Last backup ${days} day(s) ago, changes since` : "No backup yet"],
    [true, "Recovery code is set"],
    [d.settings.autoLock > 0, d.settings.autoLock ? `Auto-lock after ${d.settings.autoLock} min` : "Auto-lock is off"],
    [weak === 0, weak ? `${weak} weak password(s)` : "No weak passwords"],
    [reusedN === 0, reusedN ? `${reusedN} login(s) share a password` : "No reused passwords"]
  ];
  return h("div",null,
    head(`${greet}, ${d.profile.name}`, h("span",{class:"muted small"}, new Date().toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"}))),
    h("div",{class:"grid g4", style:"margin-bottom:1rem"},
      stat(d.logins.length,"Saved logins",() => go("vault")),
      stat(d.notes.length,"Notes",() => go("notes")),
      stat(open.length, overdue.length ? `Open tasks · ${overdue.length} overdue` : "Open tasks",() => go("tasks")),
      stat(money(monthInc,cur),"Income this month",() => go("income"))),
    h("div",{class:"grid g2"},
      h("div",{class:"card"}, h("h2",null,"Overdue and next 7 days"),
        overdue.length+upcoming.length ? h("ul",{class:"list"}, [...overdue, ...upcoming].slice(0,8).map(taskLine)) : h("p",{class:"muted"},"Nothing due. Nice."),
        h("button",{class:"btn sm", type:"button", onclick:() => editTask(null, render)},"+ Task")),
      h("div",{class:"card"}, h("h2",null,"Vault protection"),
        h("ul",{class:"list"}, protect.map(([ok,txt]) => h("li",{class:"li"}, h("span",{style:`color:${ok?"var(--ok)":"var(--danger)"};font-weight:700`}, ok?"✓":"!"), txt))),
        !backupOk ? h("button",{class:"btn sm primary", type:"button", onclick:downloadBackup},"Download backup now") : null),
      h("div",{class:"card"}, h("h2",null,"Recent logins"),
        d.logins.length ? h("ul",{class:"list"}, [...d.logins].sort((a,b)=>b.updated-a.updated).slice(0,5).map(l => h("li",{class:"li"}, avatar(l.name,l.url||l.name), h("div",{class:"grow"}, h("div",{class:"name"},l.name), h("div",{class:"meta"},l.user||host(l.url))),
          h("button",{class:"btn sm", type:"button", onclick:() => copy(l.pw,"Password")},"Copy password")))) : h("p",{class:"muted"},"No logins yet.")),
      h("div",{class:"card"}, h("h2",null,"World clocks"), clocks))
  );
}
function stat(n,l,onclick){ return h("button",{class:"card stat clickable", type:"button", style:"text-align:left", onclick}, h("div",{class:"n"},n), h("div",{class:"l"},l)); }

/* ================= VAULT ================= */
function vVault(){
  const ui = S.ui; ui.q ??= ""; ui.folder ??= ""; ui.favOnly ??= false; ui.layout ??= (lsGet("klepsydra.vaultLayout") || "list");
  const listBox = h("div");
  const fsel = folderSelect("login", ui.folder, true); fsel.onchange = () => { ui.folder = fsel.value; draw(); };
  const search = h("input",{type:"search", placeholder:"Search name, website, username or #tag", "aria-label":"Search logins", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  const favT = h("button",{class:"btn", type:"button", "aria-pressed":String(ui.favOnly), onclick:() => { ui.favOnly = !ui.favOnly; favT.setAttribute("aria-pressed", String(ui.favOnly)); draw(); }}, "★ Only");
  const lay = h("div",{class:"seg", role:"group", "aria-label":"Layout"}, ["list","grid"].map(v => h("button",{type:"button", "aria-pressed":String(ui.layout===v), onclick:() => { ui.layout = v; lsSet("klepsydra.vaultLayout", v); render(); }}, v==="list"?"List":"Grid")));
  function draw(){
    const q = ui.q.trim().toLowerCase(), reused = reusedSet();
    const items = S.d.logins.filter(l => (!ui.folder || (ui.folder==="__none" ? !l.folderId : l.folderId===ui.folder)) && (!ui.favOnly || l.fav)
      && (!q || [l.name,l.url,l.user,...(l.tags||[]).map(t=>"#"+t)].some(s => (s||"").toLowerCase().includes(q))))
      .sort((a,b) => (b.fav-a.fav) || a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
    if (!S.d.logins.length) return listBox.replaceChildren(h("div",{class:"empty"}, "Your vault is empty.", h("br"), h("button",{class:"btn primary", style:"margin-top:.75rem", type:"button", onclick:() => editLogin(null)},"+ Add your first login")));
    if (!items.length) return listBox.replaceChildren(h("div",{class:"empty"},"Nothing matches."));
    const card = l => {
      const s = l.pw ? strength(l.pw) : null;
      const flags = [s && s.score <= 1 ? h("span",{class:"chip", style:"color:var(--danger)"},"weak") : null, reused.has(l.pw) ? h("span",{class:"chip", style:"color:var(--p-med)"},"reused") : null];
      return h("div",{class:"card item"}, avatar(l.name, l.url||l.name),
        h("div",{class:"grow clickable", onclick:() => editLogin(l)}, h("div",{class:"name"}, l.name, " ", flags), h("div",{class:"meta"}, [l.user, host(l.url)].filter(Boolean).join(" · ")), h("div",null, l.folderId ? h("span",{class:"chip"},"▤ "+(folderName(l.folderId)||"")) : null, tagChips(l.tags))),
        h("div",{class:"acts"}, favBtn(l, draw), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.user,"Username")},"Copy user"), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.pw,"Password")},"Copy password"), h("button",{class:"btn sm", type:"button", onclick:() => editLogin(l)},"Open")));
    };
    listBox.replaceChildren(h("div",{class:"grid "+(ui.layout==="grid"?"g3":""), style: ui.layout==="list" ? "gap:.5rem" : ""}, items.map(card)));
  }
  draw();
  return h("div",null, head("Vault", h("button",{class:"btn primary", type:"button", onclick:() => editLogin(null)},"+ Add login")),
    h("div",{class:"toolbar"}, search, fsel, favT, lay), listBox);
}
function editLogin(l, preset){
  const isNew = !l; l = l || Object.assign({name:"", url:"", user:"", pw:"", tags:[], folderId:S.ui.folder && S.ui.folder!=="__none" ? S.ui.folder : "", fav:false, notes:""}, preset||{});
  openDialog(close => {
    const name = h("input",{value:l.name, required:true, placeholder:"e.g. Gmail, BDO, Facebook"});
    const url = h("input",{value:l.url, inputmode:"url", placeholder:"e.g. gmail.com"});
    const user = h("input",{value:l.user, autocomplete:"off"});
    const pw = h("input",{type:"password", class:"mono", value:l.pw, autocomplete:"off"});
    const mBox = h("div",null, meter(l.pw));
    pw.oninput = () => mBox.replaceChildren(meter(pw.value));
    const showB = h("button",{class:"btn sm", type:"button", onclick:() => { const hid = pw.type==="password"; pw.type = hid?"text":"password"; showB.textContent = hid?"Hide":"Show"; }},"Show");
    const gen = h("button",{class:"btn sm", type:"button", onclick:() => { pw.value = generatePw({length:20, upper:true, lower:true, digits:true, symbols:true}); pw.type="text"; showB.textContent="Hide"; mBox.replaceChildren(meter(pw.value)); }},"Generate");
    const folder = folderSelect("login", l.folderId, false);
    const tags = h("input",{value:(l.tags||[]).join(", "), placeholder:"e.g. bank, school"});
    const fav = h("input",{type:"checkbox", checked:l.fav});
    const notes = h("textarea",{placeholder:"Security questions, PIN hints, backup codes..."}, l.notes||"");
    const err = h("div",{class:"err", role:"alert"});
    return h("form",{autocomplete:"off", onsubmit: async e => {
        e.preventDefault();
        if (!name.value.trim()) { err.textContent = "Give it a name."; return name.focus(); }
        Object.assign(l, {name:name.value.trim(), url:url.value.trim(), user:user.value.trim(), pw:pw.value, folderId:folder.value, tags:tagsOf(tags.value), fav:fav.checked, notes:notes.value, updated:now()});
        if (isNew){ l.id = uid(); l.created = now(); S.d.logins.push(l); }
        log("Vault", isNew ? "created" : "updated", l.name);
        await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add login" : "Edit login"),
      field("Name", name), field("Website", url), h("label",null,"Username or email"), h("div",{class:"row"}, h("div",{class:"grow"},user), h("button",{class:"btn sm", type:"button", onclick:() => copy(user.value,"Username")},"Copy")),
      h("label",null,"Password"), h("div",{class:"row"}, h("div",{class:"grow"},pw), showB, h("button",{class:"btn sm", type:"button", onclick:() => copy(pw.value,"Password")},"Copy"), gen), mBox,
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Folder", folder), field("Tags", tags, "Separate with commas")),
      h("label",{class:"row", style:"font-weight:500"}, fav, "Favorite"),
      field("Notes", notes),
      !isNew ? h("div",{class:"hint"}, "Created "+fmtTime(l.created||l.updated)+" · Last changed "+fmtTime(l.updated)) : null,
      err,
      h("div",{class:"row", style:"margin-top:.75rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { if (!confirm(`Delete "${l.name}"? This can't be undone.`)) return; S.d.logins = S.d.logins.filter(x => x !== l); log("Vault","deleted",l.name); await save(); close(); render(); toast("Deleted"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= NOTES ================= */
function esc(s){ return s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function inline(s){
  return s.replace(/`([^`]+)`/g,"<code>$1</code>").replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>").replace(/(^|[^*])\*([^*]+)\*/g,"$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g,"<del>$1</del>").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,'<span class="lnk" title="$2">$1</span>');
}
function markdown(src){
  const lines = esc(src||"").split("\n"); let out = "", list = null, code = false;
  const close = () => { if (list){ out += `</${list}>`; list = null; } };
  for (const ln of lines){
    if (/^```/.test(ln)){ close(); out += code ? "</pre>" : "<pre>"; code = !code; continue; }
    if (code){ out += ln + "\n"; continue; }
    let m;
    if ((m = ln.match(/^(#{1,3})\s+(.*)/))){ close(); out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; }
    else if ((m = ln.match(/^\s*[-*]\s+\[( |x)\]\s+(.*)/i))){ if (list!=="ul"){ close(); out += "<ul style='list-style:none;padding-left:.4rem'>"; list="ul"; } out += `<li>${m[1].trim()?"☑":"☐"} ${inline(m[2])}</li>`; }
    else if ((m = ln.match(/^\s*[-*]\s+(.*)/))){ if (list!=="ul"){ close(); out += "<ul>"; list="ul"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = ln.match(/^\s*\d+\.\s+(.*)/))){ if (list!=="ol"){ close(); out += "<ol>"; list="ol"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = ln.match(/^&gt;\s?(.*)/))){ close(); out += `<blockquote>${inline(m[1])}</blockquote>`; }
    else if (/^---+$/.test(ln.trim())){ close(); out += "<hr>"; }
    else if (!ln.trim()){ close(); out += ""; }
    else { close(); out += `<p>${inline(ln)}</p>`; }
  }
  close(); if (code) out += "</pre>";
  return out;
}
function vNotes(){
  const ui = S.ui; ui.q ??= ""; ui.folder ??= ""; ui.mode ??= "write";
  const wrap = h("div",{class:"notes"+(ui.noteId ? " editing" : "")});
  const listEl = h("div",{class:"nlist"});
  const fsel = folderSelect("note", ui.folder, true); fsel.onchange = () => { ui.folder = fsel.value; drawList(); };
  const search = h("input",{type:"search", placeholder:"Search notes", "aria-label":"Search notes", value:ui.q, oninput:e => { ui.q = e.target.value; drawList(); }});
  function newNote(){
    const n = {id:uid(), title:"Untitled", body:"", folderId: ui.folder && ui.folder!=="__none" ? ui.folder : "", fav:false, created:now(), updated:now()};
    S.d.notes.push(n); log("Notes","created",n.title); save(); ui.noteId = n.id; ui.mode = "write"; render();
  }
  function drawList(){
    const q = ui.q.trim().toLowerCase();
    const items = S.d.notes.filter(n => (!ui.folder || (ui.folder==="__none" ? !n.folderId : n.folderId===ui.folder)) && (!q || (n.title+" "+n.body).toLowerCase().includes(q)))
      .sort((a,b) => (b.fav-a.fav) || b.updated-a.updated);
    listEl.replaceChildren(...(items.length ? items.map(n => h("button",{class:"nitem", type:"button", "aria-current":String(n.id===ui.noteId), onclick:() => { ui.noteId = n.id; render(); }},
      h("div",{class:"t"}, n.fav ? h("span",{class:"star"},"★ ") : null, n.title || "Untitled"), h("div",{class:"s"}, fmtTime(n.updated)+" · "+(n.body.replace(/\s+/g," ").slice(0,60)||"Empty")))) : [h("div",{class:"empty"}, S.d.notes.length ? "Nothing matches." : "No notes yet.")]));
  }
  drawList();
  const side = h("div",{class:"nside"}, h("div",{class:"toolbar", style:"margin-bottom:.5rem"}, search), h("div",{class:"toolbar"}, fsel), listEl);
  const note = S.d.notes.find(n => n.id === ui.noteId);
  let editor;
  if (note){
    let saveT;
    const queueSave = () => { note.updated = now(); clearTimeout(saveT); saveT = setTimeout(() => { save(); drawList(); }, 500); };
    const title = h("input",{class:"title", value:note.title, "aria-label":"Note title", oninput:e => { note.title = e.target.value; queueSave(); }, onblur:() => log("Notes","updated",note.title)});
    const body = h("textarea",{"aria-label":"Note text", placeholder:"Write here. Markdown works: # heading, **bold**, - list, - [ ] checkbox", oninput:e => { note.body = e.target.value; queueSave(); }}, note.body);
    const prev = h("div",{class:"md card", html: markdown(note.body)});
    const mv = folderSelect("note", note.folderId, false); mv.style.width = "auto";
    mv.onchange = async () => { note.folderId = mv.value; log("Notes","moved",note.title); await save(); toast("Moved"); };
    editor = h("div",{class:"editor"},
      h("div",{class:"toolbar"},
        h("button",{class:"btn sm backbtn", type:"button", onclick:() => { ui.noteId = null; render(); }},"‹ Notes"),
        h("div",{class:"seg", role:"group", "aria-label":"Mode"}, ["write","preview"].map(m => h("button",{type:"button", "aria-pressed":String(ui.mode===m), onclick:() => { ui.mode = m; render(); }}, m==="write"?"Write":"Preview"))),
        favBtn(note, () => { render(); }), mv,
        h("span",{class:"spacer"}),
        h("button",{class:"btn sm", type:"button", onclick: async () => { const c = Object.assign({}, note, {id:uid(), title:note.title+" (copy)", fav:false, created:now(), updated:now()}); S.d.notes.push(c); log("Notes","duplicated",c.title); await save(); ui.noteId = c.id; render(); toast("Duplicated"); }},"Duplicate"),
        h("button",{class:"btn sm danger", type:"button", onclick: async () => { if (!confirm(`Delete "${note.title}"?`)) return; S.d.notes = S.d.notes.filter(n => n !== note); log("Notes","deleted",note.title); await save(); ui.noteId = null; render(); toast("Deleted"); }},"Delete")),
      title, h("div",{class:"hint", style:"margin:0 0 .5rem"}, "Saves automatically · "+fmtTime(note.updated)),
      ui.mode === "write" ? body : prev);
  } else editor = h("div",{class:"editor card empty"}, "Pick a note or make a new one.");
  wrap.append(side, editor);
  return h("div",null, head("Notes", h("button",{class:"btn primary", type:"button", onclick:newNote},"+ New note")), wrap);
}

/* ================= TASKS ================= */
const prioDot = p => p ? h("span",{class:"pdot", style:`background:var(--p-${p})`, title:`${({high:"High",med:"Medium",low:"Low"})[p]} priority`}) : null;
function vTasks(){
  const ui = S.ui; ui.q ??= "";
  const board = h("div",{class:"board"}), t = todayStr();
  const search = h("input",{type:"search", placeholder:"Search tasks or #tag", "aria-label":"Search tasks", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  function draw(){
    const q = ui.q.trim().toLowerCase(), pr = {high:0, med:1, low:2, "":3};
    const match = x => !q || [x.title, x.desc, ...(x.tags||[]).map(s => "#"+s)].some(s => (s||"").toLowerCase().includes(q));
    board.replaceChildren(...STATUSES.map(([st, label]) => {
      const items = S.d.tasks.filter(x => x.status === st && match(x)).sort((a,b) => st==="done" ? (b.doneAt||0)-(a.doneAt||0) : ((a.due||"9999").localeCompare(b.due||"9999")) || pr[a.priority||""]-pr[b.priority||""]);
      return h("section",{class:"col", "aria-label":label}, h("h3",null, h("span",null,label), h("span",{class:"muted"}, items.length)),
        items.map(x => h("div",{class:"task"+(st==="done"?" done":""), onclick:() => editTask(x, draw)},
          h("div",{class:"row", style:"flex-wrap:nowrap;align-items:flex-start"},
            h("input",{type:"checkbox", checked: st==="done", "aria-label":"Mark complete", style:"margin-top:.2rem", onclick:e => e.stopPropagation(), onchange: async e => { setStatus(x, e.target.checked ? "done" : "todo"); await save(); draw(); }}),
            h("div",{class:"grow"}, h("div",{class:"t"}, prioDot(x.priority), x.title), x.desc ? h("div",{class:"meta", style:"white-space:nowrap;overflow:hidden;text-overflow:ellipsis"}, x.desc) : null,
              h("div",null, x.due ? h("span",{class:"due"+(st!=="done" && x.due<t ? " over":"")}, (st!=="done" && x.due<t ? "Overdue · " : "Due ")+fmtDate(x.due)+" ") : null, tagChips(x.tags))),
            st !== "done" ? h("button",{class:"btn sm ghost", type:"button", title: st==="todo" ? "Start" : "Complete", "aria-label": st==="todo" ? "Move to In Progress" : "Mark complete",
              onclick: async e => { e.stopPropagation(); setStatus(x, st==="todo" ? "doing" : "done"); await save(); draw(); }}, "→") : null))),
        st === "todo" ? h("button",{class:"btn sm ghost", type:"button", onclick:() => editTask(null, draw)},"+ Add task") : null);
    }));
  }
  draw();
  return h("div",null, head("Tasks", h("button",{class:"btn primary", type:"button", onclick:() => editTask(null, draw)},"+ Add task")), h("div",{class:"toolbar"}, search), board);
}
function setStatus(x, st){ if (x.status === st) return; x.status = st; x.doneAt = st==="done" ? now() : null; x.updated = now(); log("Tasks", st==="done" ? "completed" : "moved", x.title); }
function editTask(x, after, preset){
  const isNew = !x; x = x || Object.assign({title:"", desc:"", status:"todo", due:"", priority:"", tags:[]}, preset||{});
  openDialog(close => {
    const title = h("input",{value:x.title, required:true, placeholder:"What needs doing?"});
    const desc = h("textarea",null, x.desc||"");
    const status = h("select",null, STATUSES.map(([v,l]) => opt(v,l,x.status===v)));
    const due = h("input",{type:"date", value:x.due||""});
    const prio = h("select",null, PRIOS.map(([v,l]) => opt(v,l,(x.priority||"")===v)));
    const tags = h("input",{value:(x.tags||[]).join(", "), placeholder:"e.g. school, client"});
    return h("form",{onsubmit: async e => {
        e.preventDefault(); if (!title.value.trim()) return title.focus();
        const st = status.value;
        Object.assign(x, {title:title.value.trim(), desc:desc.value, due:due.value, priority:prio.value, tags:tagsOf(tags.value), updated:now()});
        if (isNew){ x.id = uid(); x.created = now(); x.status = st; if (st==="done") x.doneAt = now(); S.d.tasks.push(x); log("Tasks","created",x.title); }
        else { setStatus(x, st); log("Tasks","updated",x.title); }
        await save(); close(); (after||render)(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add task" : "Edit task"),
      field("Task", title), field("Description", desc),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Status", status), field("Due date", due), field("Priority", prio), field("Tags", tags, "Separate with commas")),
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { if (!confirm(`Delete "${x.title}"?`)) return; S.d.tasks = S.d.tasks.filter(t => t !== x); log("Tasks","deleted",x.title); await save(); close(); (after||render)(); toast("Deleted"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= CALENDAR ================= */
function vCalendar(){
  const ui = S.ui; ui.mode ??= "month"; ui.cursor ??= todayStr();
  const c = parseYmd(ui.cursor), t = todayStr();
  const byDay = {};
  for (const x of S.d.tasks) if (x.due) (byDay[x.due] ??= []).push({type:"task", x});
  for (const i of S.d.income) if (i.date) (byDay[i.date] ??= []).push({type:"inc", i});
  const evs = ds => (byDay[ds]||[]).map(e => e.type==="task"
    ? h("div",{class:"ev"+(e.x.status==="done"?" done":""), title:e.x.title, onclick:ev => { ev.stopPropagation(); editTask(e.x, render); }}, e.x.title)
    : h("div",{class:"ev inc", title:e.i.source, onclick:ev => { ev.stopPropagation(); editIncome(e.i); }}, "+"+money(e.i.amount,e.i.currency)));
  const shift = n => { const d = new Date(c); if (ui.mode==="month") d.setMonth(d.getMonth()+n, 1); else if (ui.mode==="week") d.setDate(d.getDate()+7*n); else d.setFullYear(d.getFullYear()+n); ui.cursor = ymd(d); render(); };
  let body, label;
  const dows = [...Array(7)].map((_,i) => new Date(2024,0,7+i).toLocaleDateString(undefined,{weekday:"short"}));
  if (ui.mode === "month"){
    label = c.toLocaleDateString(undefined,{month:"long", year:"numeric"});
    const first = new Date(c.getFullYear(), c.getMonth(), 1), start = addDays(first, -first.getDay());
    body = h("div",{class:"cal"}, dows.map(d => h("div",{class:"dh"},d)), [...Array(42)].map((_,i) => {
      const d = addDays(start,i), ds = ymd(d);
      return h("div",{class:"day"+(d.getMonth()!==c.getMonth()?" out":"")+(ds===t?" today":""), onclick:() => editTask(null, render, {due:ds})}, h("span",{class:"dn"}, d.getDate()), evs(ds));
    }));
  } else if (ui.mode === "week"){
    const start = addDays(c, -c.getDay());
    label = `${start.toLocaleDateString(undefined,{month:"short",day:"numeric"})} – ${addDays(start,6).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"})}`;
    body = h("div",{class:"grid", style:"gap:.5rem"}, [...Array(7)].map((_,i) => { const d = addDays(start,i), ds = ymd(d);
      return h("div",{class:"card", style: ds===t ? "border-color:var(--accent)" : ""}, h("div",{class:"row"}, h("strong",null, d.toLocaleDateString(undefined,{weekday:"long", month:"short", day:"numeric"})), h("span",{class:"spacer"}), h("button",{class:"btn sm ghost", type:"button", onclick:() => editTask(null, render, {due:ds})},"+ Task")),
        (byDay[ds]||[]).length ? h("div",null, evs(ds)) : h("div",{class:"muted small"},"Nothing scheduled")); }));
  } else {
    label = String(c.getFullYear());
    body = h("div",{class:"grid g4"}, [...Array(12)].map((_,m) => {
      const key = `${c.getFullYear()}-${pad(m+1)}`;
      const tasks = S.d.tasks.filter(x => x.due?.startsWith(key)), inc = S.d.income.filter(i => i.date?.startsWith(key) && i.currency===S.d.settings.currency).reduce((s,i)=>s+i.amount,0);
      return h("button",{class:"card clickable", type:"button", style:"text-align:left", onclick:() => { ui.mode = "month"; ui.cursor = key+"-01"; render(); }},
        h("strong",null, new Date(c.getFullYear(), m, 1).toLocaleDateString(undefined,{month:"long"})),
        h("div",{class:"meta"}, `${tasks.length} task(s) · ${tasks.filter(x=>x.status!=="done").length} open`), h("div",{class:"meta", style:"color:var(--ok)"}, inc ? "+"+money(inc,S.d.settings.currency) : ""));
    }));
  }
  return h("div",null,
    head("Calendar", h("button",{class:"btn primary", type:"button", onclick:() => editTask(null, render, {due:todayStr()})},"+ Task")),
    h("div",{class:"toolbar"},
      h("button",{class:"btn sm", type:"button", "aria-label":"Previous", onclick:() => shift(-1)},"‹"), h("button",{class:"btn sm", type:"button", "aria-label":"Next", onclick:() => shift(1)},"›"),
      h("button",{class:"btn sm", type:"button", onclick:() => { ui.cursor = todayStr(); render(); }},"Today"),
      h("strong",{style:"margin-left:.25rem"}, label), h("span",{class:"spacer"}),
      h("div",{class:"seg", role:"group", "aria-label":"View"}, [["week","Week"],["month","Month"],["year","Year"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String(ui.mode===v), onclick:() => { ui.mode = v; render(); }}, l)))),
    body, h("p",{class:"hint"},"Tap a day to add a task due that day. Income shows in green."));
}

/* ================= INCOME ================= */
function vIncome(){
  const ui = S.ui; ui.q ??= "";
  const cur = S.d.settings.currency, t = new Date(), ym = ymd(t).slice(0,7);
  const lm = ymd(new Date(t.getFullYear(), t.getMonth()-1, 1)).slice(0,7);
  const sum = f => S.d.income.filter(i => i.currency===cur && f(i)).reduce((s,i)=>s+i.amount,0);
  const others = [...new Set(S.d.income.map(i => i.currency).filter(c => c !== cur))];
  const months = [...Array(12)].map((_,k) => { const d = new Date(t.getFullYear(), t.getMonth()-11+k, 1); const key = ymd(d).slice(0,7); return {key, label:d.toLocaleDateString(undefined,{month:"short"}), v:sum(i => i.date?.startsWith(key))}; });
  const max = Math.max(...months.map(m => m.v), 1);
  const listBox = h("div");
  const search = h("input",{type:"search", placeholder:"Search source, category or notes", "aria-label":"Search income", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  function draw(){
    const q = ui.q.trim().toLowerCase();
    const items = S.d.income.filter(i => !q || [i.source,i.category,i.notes].some(s => (s||"").toLowerCase().includes(q))).sort((a,b) => (b.date||"").localeCompare(a.date||""));
    listBox.replaceChildren(items.length ? h("div",{class:"card"}, h("ul",{class:"list"}, items.map(i => h("li",{class:"li clickable", onclick:() => editIncome(i)},
      h("div",{class:"grow"}, h("div",{class:"name"}, i.source), h("div",{class:"meta"}, fmtDate(i.date)+" · "+i.category+(i.notes?" · "+i.notes.slice(0,50):""))),
      h("strong",{style:"color:var(--ok)"}, money(i.amount, i.currency)))))) : h("div",{class:"empty"}, S.d.income.length ? "Nothing matches." : "No income recorded yet."));
  }
  draw();
  return h("div",null, head("Income", h("button",{class:"btn primary", type:"button", onclick:() => editIncome(null)},"+ Add income")),
    h("div",{class:"grid g4", style:"margin-bottom:1rem"},
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(sum(i => i.date?.startsWith(ym)),cur)), h("div",{class:"l"},"This month")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(sum(i => i.date?.startsWith(lm)),cur)), h("div",{class:"l"},"Last month")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(sum(i => i.date?.startsWith(String(t.getFullYear()))),cur)), h("div",{class:"l"},"This year")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(sum(() => true),cur)), h("div",{class:"l"},"All time"+(others.length ? ` (${cur} only)` : "")))),
    others.length ? h("p",{class:"hint"}, "Other currencies, all time: "+others.map(c => money(S.d.income.filter(i=>i.currency===c).reduce((s,i)=>s+i.amount,0), c)).join(" · ")) : null,
    h("div",{class:"card", style:"margin-bottom:1rem"}, h("h2",null,`Last 12 months (${cur})`),
      h("div",{class:"bars", role:"img", "aria-label":"Income per month for the last 12 months"}, months.map(m => h("div",{class:"bar", title:`${m.label}: ${money(m.v,cur)}`}, h("div",{class:"b", style:`height:${(m.v/max)*100}%`}), h("div",{class:"x"}, m.label))))),
    h("div",{class:"toolbar"}, search), listBox);
}
function editIncome(i){
  const isNew = !i; i = i || {source:"", amount:0, currency:S.d.settings.currency, category:"Freelance", date:todayStr(), notes:""};
  openDialog(close => {
    const source = h("input",{value:i.source, required:true, placeholder:"e.g. Upwork client, Salary"});
    const amount = h("input",{type:"number", step:"0.01", min:"0", inputmode:"decimal", value: isNew ? "" : String(i.amount), required:true});
    const currency = h("select",null, CURRENCIES.map(c => opt(c,c,i.currency===c)));
    const cat = h("select",null, INCOME_CATS.map(c => opt(c,c,i.category===c)));
    const date = h("input",{type:"date", value:i.date, required:true});
    const notes = h("textarea",{style:"min-height:3.5rem"}, i.notes||"");
    return h("form",{onsubmit: async e => {
        e.preventDefault(); const amt = parseFloat(amount.value);
        if (!source.value.trim() || !(amt >= 0) || !date.value) return;
        Object.assign(i, {source:source.value.trim(), amount:Math.round(amt*100)/100, currency:currency.value, category:cat.value, date:date.value, notes:notes.value, updated:now()});
        if (isNew){ i.id = uid(); i.created = now(); S.d.income.push(i); }
        log("Income", isNew ? "created" : "updated", `${i.source} ${money(i.amount,i.currency)}`);
        await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add income" : "Edit income"),
      field("Source", source),
      h("div",{class:"grid", style:"grid-template-columns:2fr 1fr;gap:.75rem"}, field("Amount", amount), field("Currency", currency)),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Category", cat), field("Date", date)),
      field("Notes", notes),
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { if (!confirm(`Delete this income from "${i.source}"?`)) return; S.d.income = S.d.income.filter(x => x !== i); log("Income","deleted",i.source); await save(); close(); render(); toast("Deleted"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= FOLDERS ================= */
function vFolders(){
  const ui = S.ui; ui.kind ??= "login"; ui.layout ??= "grid";
  const fs = S.d.folders.filter(f => f.kind === ui.kind).sort((a,b) => (b.fav-a.fav) || a.name.localeCompare(b.name));
  const count = f => (ui.kind==="login" ? S.d.logins : S.d.notes).filter(x => x.folderId === f.id).length;
  const card = f => h("div",{class:"card item"},
    h("div",{class:"av", style:`background:${f.color}`},"▤"),
    h("div",{class:"grow clickable", onclick:() => go(ui.kind==="login" ? "vault" : "notes", {folder:f.id})}, h("div",{class:"name"}, f.name), h("div",{class:"meta"}, `${count(f)} ${ui.kind==="login" ? "login(s)" : "note(s)"}`)),
    h("div",{class:"acts"}, favBtn(f, render), h("button",{class:"btn sm", type:"button", onclick:() => editFolder(f)},"Edit")));
  return h("div",null, head("Folders", h("button",{class:"btn primary", type:"button", onclick:() => editFolder(null)},"+ New folder")),
    h("div",{class:"toolbar"},
      h("div",{class:"seg", role:"group", "aria-label":"Folder type"}, [["login","Password folders"],["note","Note folders"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String(ui.kind===v), onclick:() => { ui.kind = v; render(); }}, l))),
      h("span",{class:"spacer"}),
      h("div",{class:"seg", role:"group", "aria-label":"Layout"}, ["grid","list"].map(v => h("button",{type:"button", "aria-pressed":String(ui.layout===v), onclick:() => { ui.layout = v; render(); }}, v==="grid"?"Grid":"List")))),
    fs.length ? h("div",{class:"grid "+(ui.layout==="grid"?"g3":""), style:"gap:.5rem"}, fs.map(card)) : h("div",{class:"empty"},"No folders yet. Folders keep logins or notes tidy, like Bank, School or Work."));
}
function editFolder(f){
  const isNew = !f; f = f || {name:"", kind:S.ui.kind||"login", color:FOLDER_COLORS[S.d.folders.length % FOLDER_COLORS.length], fav:false};
  openDialog(close => {
    const name = h("input",{value:f.name, required:true});
    let color = f.color;
    const sw = h("div",{class:"row"}, FOLDER_COLORS.map(c => h("button",{class:"swatch", type:"button", style:`background:${c}`, "aria-label":"Color "+c, "aria-pressed":String(c===color), onclick:e => { color = c; sw.querySelectorAll(".swatch").forEach(b => b.setAttribute("aria-pressed", String(b===e.currentTarget))); }})));
    return h("form",{onsubmit: async e => {
        e.preventDefault(); if (!name.value.trim()) return;
        const old = f.name; Object.assign(f, {name:name.value.trim(), color});
        if (isNew){ f.id = uid(); S.d.folders.push(f); log("Folders","created",f.name); } else log("Folders", old!==f.name ? "renamed" : "updated", f.name);
        await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? `New ${f.kind==="login"?"password":"note"} folder` : "Edit folder"),
      field("Name", name), h("label",null,"Color"), sw,
      h("div",{class:"row", style:"margin-top:1.25rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => {
          if (!confirm(`Delete folder "${f.name}"? Items inside stay, they just won't be in a folder.`)) return;
          for (const x of [...S.d.logins, ...S.d.notes]) if (x.folderId === f.id) x.folderId = "";
          S.d.folders = S.d.folders.filter(x => x !== f); log("Folders","deleted",f.name); await save(); close(); render(); toast("Deleted"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= FAVORITES ================= */
function vFavorites(){
  const ui = S.ui; ui.tab ??= "login";
  const tabs = [["login","Passwords"],["note","Notes"],["folder","Folders"]];
  let items;
  if (ui.tab === "login") items = S.d.logins.filter(l => l.fav).map(l => h("div",{class:"card item"}, avatar(l.name,l.url||l.name), h("div",{class:"grow clickable", onclick:() => editLogin(l)}, h("div",{class:"name"},l.name), h("div",{class:"meta"}, l.user||host(l.url))),
    h("div",{class:"acts"}, favBtn(l, render), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.user,"Username")},"Copy user"), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.pw,"Password")},"Copy password"))));
  else if (ui.tab === "note") items = S.d.notes.filter(n => n.fav).map(n => h("div",{class:"card item"}, h("div",{class:"grow clickable", onclick:() => go("notes",{noteId:n.id})}, h("div",{class:"name"}, n.title||"Untitled"), h("div",{class:"meta"}, n.body.slice(0,80))), favBtn(n, render)));
  else items = S.d.folders.filter(f => f.fav).map(f => h("div",{class:"card item"}, h("div",{class:"av", style:`background:${f.color}`},"▤"), h("div",{class:"grow clickable", onclick:() => go(f.kind==="login"?"vault":"notes",{folder:f.id})}, h("div",{class:"name"}, f.name), h("div",{class:"meta"}, f.kind==="login"?"Password folder":"Note folder")), favBtn(f, render)));
  return h("div",null, head("Favorites"),
    h("div",{class:"toolbar"}, h("div",{class:"seg", role:"group", "aria-label":"Favorite type"}, tabs.map(([v,l]) => h("button",{type:"button", "aria-pressed":String(ui.tab===v), onclick:() => { ui.tab = v; render(); }}, l)))),
    items.length ? h("div",{class:"grid", style:"gap:.5rem"}, items) : h("div",{class:"empty"},"Nothing starred here yet. Tap ☆ on any item to add it."));
}

/* ================= GENERATOR ================= */
function vGenerator(){
  const o = S.ui.gen ??= {length:20, upper:true, lower:true, digits:true, symbols:true};
  const out = h("input",{class:"mono", readonly:true, "aria-label":"Generated password", style:"font-size:1.15rem"});
  const mBox = h("div"), lenLbl = h("strong",null,o.length);
  const regen = () => { out.value = generatePw(o); mBox.replaceChildren(meter(out.value)); };
  const toggle = (k,l) => h("label",{class:"row", style:"font-weight:500;margin:.35rem 0"}, h("input",{type:"checkbox", checked:o[k], onchange:e => { o[k] = e.target.checked; regen(); }}), l);
  regen();
  return h("div",null, head("Password generator"),
    h("div",{class:"card", style:"max-width:620px"},
      h("div",{class:"row"}, h("div",{class:"grow"},out), h("button",{class:"btn", type:"button", onclick:regen},"↻ New"), h("button",{class:"btn primary", type:"button", onclick:() => copy(out.value,"Password")},"Copy")),
      h("div",{style:"margin-top:.75rem"}, mBox),
      h("label",null,"Length: ", lenLbl),
      h("input",{type:"range", min:"8", max:"64", value:String(o.length), "aria-label":"Length", oninput:e => { o.length = +e.target.value; lenLbl.textContent = o.length; regen(); }}),
      toggle("upper","Uppercase (A–Z)"), toggle("lower","Lowercase (a–z)"), toggle("digits","Numbers (2–9)"), toggle("symbols","Symbols (!@#$...)"),
      h("div",{class:"row", style:"margin-top:1rem"}, h("button",{class:"btn", type:"button", onclick:() => editLogin(null, {pw:out.value})},"Use in a new login"))),
    h("div",{class:"card", style:"max-width:620px;margin-top:1rem"}, h("h2",null,"Check a password"),
      (() => { const inp = h("input",{type:"password", placeholder:"Type to check its strength (not saved)", "aria-label":"Password to check"}), b = h("div",null, meter("")); inp.oninput = () => b.replaceChildren(meter(inp.value)); return [inp, h("div",{style:"margin-top:.5rem"}, b)]; })()));
}

/* ================= ACTIVITY ================= */
function vActivity(){
  const icons = {created:"＋", updated:"✎", deleted:"🗑", completed:"✓", moved:"→", renamed:"✎", duplicated:"⧉", imported:"⇩", exported:"⇧", backup:"⇧", restored:"⇩", reset:"↺", changed:"🔑", recovered:"🔑", "new code":"🔑"};
  const items = S.d.log;
  return h("div",null, head("Activity log", items.length ? h("button",{class:"btn danger", type:"button", onclick: async () => { if (!confirm("Clear the whole activity log?")) return; S.d.log = []; await save(); render(); toast("Log cleared"); }},"Clear log") : null),
    items.length ? h("div",{class:"card"}, h("ul",{class:"list"}, items.map(e => h("li",{class:"li"},
      h("div",{class:"av", style:"background:var(--accent-soft);color:var(--ink)"}, icons[e.act]||"•"),
      h("div",{class:"grow"}, h("div",null, h("strong",null, e.mod), " · ", e.act, e.name ? h("span",null," · ", e.name) : null), h("div",{class:"meta"}, fmtTime(e.t))))))) : h("div",{class:"empty"},"No activity yet."));
}

/* ================= SETTINGS & DATA ================= */
async function downloadBackup(){
  const path = await saveFileDialog({defaultPath:`klepsydra-backup-${todayStr()}.json`, filters:[{name:"Klepsydra backup", extensions:["json"]}]});
  if (!path) return;
  S.d.meta.lastBackup = now(); log("Data","backup","Encrypted backup saved");
  await save();
  try { await api("vault_export_backup", {path}); toast("Encrypted backup saved"); }
  catch (err) { toast("Backup failed: " + (errText(err) || "")); }
  if (S.view === "dashboard" || S.view === "settings") render();
}
async function blobDownload(text, filename){
  const ext = filename.split(".").pop();
  const path = await saveFileDialog({defaultPath:filename, filters:[{name:ext.toUpperCase(), extensions:[ext]}]});
  if (!path) return false;
  try { await api("write_text_file", {path, contents:text}); toast("Saved " + filename); return true; }
  catch (err) { toast("Couldn't save: " + (errText(err) || "")); return false; }
}
const csvCell = v => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s; };
function parseCSV(text){
  const rows = []; let row = [], cell = "", q = false;
  for (let i=0;i<text.length;i++){
    const ch = text[i];
    if (q){ if (ch === '"'){ if (text[i+1] === '"'){ cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ","){ row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r"){ if (ch === "\r" && text[i+1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length){ row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function importCSV(){
  pickFile(".csv,text/csv", async file => {
    const rows = parseCSV(await file.text()); if (rows.length < 2) return toast("That CSV has no rows.");
    const hd = rows[0].map(x => x.trim().toLowerCase());
    const col = (...names) => hd.findIndex(x => names.includes(x));
    const iName = col("name","title"), iUrl = col("url","website","login_uri"), iUser = col("username","user","email","login_username"), iPw = col("password","login_password"), iNotes = col("notes","note","extra"), iTags = col("tags","tag");
    if (iPw < 0) return toast("Couldn't find a password column in that CSV.");
    let n = 0;
    for (const r of rows.slice(1)){
      const url = iUrl>=0 ? r[iUrl]||"" : "";
      const name = (iName>=0 && r[iName]) || host(url) || "Imported login";
      S.d.logins.push({id:uid(), name, url, user:iUser>=0 ? r[iUser]||"" : "", pw:r[iPw]||"", notes:iNotes>=0 ? r[iNotes]||"" : "", tags:iTags>=0 ? tagsOf(r[iTags]) : [], folderId:"", fav:false, created:now(), updated:now()});
      n++;
    }
    log("Data","imported",`${n} login(s) from CSV`); await save(); render();
    toast(`Imported ${n} login(s). Now delete that CSV file, it isn't encrypted.`);
  });
}
function importLegacy(){
  pickFile(".json,application/json", async file => {
    let rec; try { rec = JSON.parse(await file.text()); } catch { return toast("That file isn't a backup."); }
    const jed = isJediaelBackup(rec), mv = rec && rec.app === "MyVault";
    if (!jed && !mv) return toast(rec?.app === "Klepsydra" ? "That's a Klepsydra backup. Use Restore instead." : "That file isn't a Jediael or My Vault backup.");
    openDialog(close => {
      const pw = h("input",{type:"password", required:true}), err = h("div",{class:"err", role:"alert"});
      return h("form",{onsubmit: async e => {
          e.preventDefault();
          try {
            let added = 0;
            if (jed){
              const key = await importDek(await unwrapKey(rec.pw, pw.value));
              const old = await decryptData(rec, key);
              for (const col of ["folders","logins","notes","tasks","income"]){
                const have = new Set(S.d[col].map(x => x.id));
                for (const x of old[col] || []) if (!have.has(x.id)) { S.d[col].push(x); added++; }
              }
              log("Data","imported",`${added} item(s) from Jediael`);
            } else {
              const k = await kek(pw.value, unb64(rec.salt), rec.iterations);
              const v = JSON.parse(td.decode(await crypto.subtle.decrypt({name:"AES-GCM", iv:unb64(rec.iv)}, k, unb64(rec.data))));
              for (const x of v.entries||[]) { S.d.logins.push({id:uid(), name:x.name||"Imported", url:x.url||"", user:x.user||"", pw:x.pw||"", notes:x.notes||"", tags:x.group ? [x.group.toLowerCase()] : [], folderId:"", fav:false, created:x.updated||now(), updated:x.updated||now()}); added++; }
              log("Data","imported",`${added} login(s) from My Vault`);
            }
            await save(); close(); render();
            toast(`Imported ${added} item(s).`);
          } catch { err.textContent = "Wrong password for that backup."; }
        }},
        h("h2",null, jed ? "Import from Jediael" : "Import from My Vault"),
        field(jed ? "Jediael master password" : "My Vault master password", pw, "The password you used in the old app. Items already here are skipped."), err,
        h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Import")));
    });
  });
}
function vSettings(){
  const d = S.d, sec = (title, ...kids) => h("div",{class:"card"}, h("h2",null,title), kids);
  const seg = (label, val, opts, onpick) => h("div",null, h("label",null,label), h("div",{class:"seg", role:"group", "aria-label":label}, opts.map(([v,l]) => h("button",{type:"button", "aria-pressed":String(val===v), onclick:() => { onpick(v); render(); }}, l))));
  const name = h("input",{value:d.profile.name, "aria-label":"Display name", onchange: async e => { d.profile.name = e.target.value.trim() || "Jediael"; prefs.name = d.profile.name; savePrefs(); await save(); toast("Saved"); }});
  const lockSel = h("select",{style:"width:auto", "aria-label":"Auto-lock", onchange: async e => { d.settings.autoLock = +e.target.value; await save(); bump(); toast("Saved"); }}, [[1,"1 minute"],[2,"2 minutes"],[5,"5 minutes"],[15,"15 minutes"],[60,"1 hour"],[0,"Never (not safe)"]].map(([v,l]) => opt(String(v), l, d.settings.autoLock===v)));
  const clipSel = h("select",{style:"width:auto", "aria-label":"Clipboard clearing", onchange: async e => { d.settings.clipSecs = +e.target.value; await save(); toast("Saved"); }}, [[15,"15 seconds"],[30,"30 seconds"],[60,"1 minute"],[0,"Never"]].map(([v,l]) => opt(String(v), l, d.settings.clipSecs===v)));
  const curSel = h("select",{style:"width:auto", "aria-label":"Main currency", onchange: async e => { d.settings.currency = e.target.value; await save(); toast("Saved"); }}, CURRENCIES.map(c => opt(c,c,d.settings.currency===c)));
  const lb = d.meta.lastBackup;
  return h("div",null, head("Settings"),
    h("div",{class:"grid g2"},
      sec("Account", h("label",{style:"margin-top:0"},"Display name"), name, h("label",null,"Main currency"), curSel,
        h("p",{class:"hint"}, `Vault created ${new Date(d.profile.created).toLocaleDateString()}. ${d.logins.length} logins · ${d.notes.length} notes · ${d.tasks.length} tasks · ${d.income.length} income records.`)),
      sec("Appearance",
        seg("Theme", prefs.theme, [["system","Auto"],["light","Light"],["dark","Dark"]], v => { prefs.theme = v; savePrefs(); }),
        h("label",null,"Accent color"), h("div",{class:"row"}, Object.entries(ACCENTS).map(([k,[c]]) => h("button",{class:"swatch", type:"button", style:`background:${c}`, "aria-label":k, "aria-pressed":String(prefs.accent===k), onclick:() => { prefs.accent = k; savePrefs(); render(); }}))),
        seg("Text size", prefs.font, [["small","Small"],["normal","Normal"],["large","Large"]], v => { prefs.font = v; savePrefs(); })),
      sec("Security",
        h("div",{class:"row"}, h("span",{class:"grow"},"Lock after no activity"), lockSel),
        h("div",{class:"row", style:"margin-top:.6rem"}, h("span",{class:"grow"},"Clear copied passwords after"), clipSel),
        h("div",{class:"row", style:"margin-top:1rem"},
          h("button",{class:"btn", type:"button", onclick:changeMaster},"Change master password"),
          h("button",{class:"btn", type:"button", onclick:newCode},"Make a new recovery code"))),
      sec("Backup & data",
        h("p",{class:"small", style:"margin-top:0"}, "Your data lives in one encrypted file on this computer. If the computer breaks or is lost, only a backup can bring it back. Backups are encrypted, so Google Drive or a USB stick is fine."),
        h("p",{class:"small "+(lb ? "muted" : ""), style: lb ? "" : "color:var(--danger)"}, lb ? "Last backup: "+fmtTime(lb) : "No backup yet."),
        h("div",{class:"row"}, h("button",{class:"btn primary", type:"button", onclick:downloadBackup},"Save encrypted backup"), h("button",{class:"btn", type:"button", onclick:restoreBackup},"Restore a backup")),
        h("h3",{style:"margin-top:1.25rem"},"Passwords from other apps"),
        h("div",{class:"row"},
          h("button",{class:"btn sm", type:"button", onclick:importCSV},"Import CSV"),
          h("button",{class:"btn sm", type:"button", onclick:() => blobDownload("name,url,username,password,notes,tags\nGmail,https://gmail.com,me@example.com,example-password,,personal\n","klepsydra-import-template.csv","text/csv")},"Get CSV template"),
          h("button",{class:"btn sm", type:"button", onclick:() => { if (!confirm("This saves your passwords in a plain, unencrypted file. Anyone who opens it can read them. Continue?")) return;
            blobDownload(["name,url,username,password,notes,tags", ...S.d.logins.map(l => [l.name,l.url,l.user,l.pw,l.notes,(l.tags||[]).join(";")].map(csvCell).join(","))].join("\n"), `klepsydra-logins-${todayStr()}.csv`, "text/csv");
            log("Data","exported","Logins to CSV (unencrypted)"); save(); }},"Export CSV"),
          h("button",{class:"btn sm", type:"button", onclick:importLegacy},"Import from Jediael or My Vault")),
        h("p",{class:"hint"},"Chrome and Edge can export saved passwords as CSV (Settings → Passwords → Export). Import it here, then delete that file.")),
      sec("Danger zone",
        h("p",{class:"small", style:"margin-top:0"},"Erase everything in Klepsydra on this computer and start over. Backup files you saved are not touched."),
        h("button",{class:"btn danger", type:"button", onclick:resetVault},"Reset vault")),
      sec("About",
        h("div",{class:"brand"}, h("div",{class:"logo"},"K"), h("div",null, h("strong",null,"Klepsydra"), h("div",{class:"small muted"},"Version 0.1.0 · private Life OS"))),
        h("p",{class:"small"}, "Everything is encrypted with AES-256-GCM in one SQLite file on this computer. Your master password and recovery code are stretched with Argon2id (64 MB, 3 passes). The app has no internet access, so nothing you type leaves this computer."))));
}
function changeMaster(){
  openDialog(close => {
    const old = h("input",{type:"password", required:true}), a = h("input",{type:"password", required:true}), b = h("input",{type:"password", required:true}), err = h("div",{class:"err", role:"alert"});
    return h("form",{autocomplete:"off", onsubmit: async e => {
        e.preventDefault();
        if (a.value.length < 12) return err.textContent = "Use at least 12 characters.";
        if (a.value !== b.value) return err.textContent = "The new passwords don't match.";
        try { await api("vault_change_password", {old:old.value, new:a.value}); }
        catch (x) { return err.textContent = errText(x) || "Current master password is wrong."; }
        log("Security","changed","Master password"); await save(); close();
        toast("Master password changed. Save a fresh backup too.");
      }},
      h("h2",null,"Change master password"), field("Current master password", old), field("New master password", a, "At least 12 characters. 4 or 5 random words works well."), field("Type it again", b), err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Change")));
  });
}
function newCode(){
  openDialog(close => {
    const pw = h("input",{type:"password", required:true}), err = h("div",{class:"err", role:"alert"});
    const form = h("form",{onsubmit: async e => {
        e.preventDefault();
        let code;
        try { code = await api("vault_new_recovery_code", {password:pw.value}); }
        catch (x) { return err.textContent = errText(x) || "Master password is wrong."; }
        log("Security","new code","Recovery code replaced"); await save();
        form.replaceChildren(h("h2",null,"Your new recovery code"), h("p",{class:"small"},"Your old code no longer works. Write this one down now. Old backup files still open with the old code."),
          h("div",{class:"code"}, code), h("div",{class:"row", style:"margin-top:1rem"}, h("button",{class:"btn", type:"button", onclick:() => copy(code,"Recovery code")},"Copy"), h("span",{class:"spacer"}), h("button",{class:"btn primary", type:"button", onclick:close},"I wrote it down")));
      }},
      h("h2",null,"Make a new recovery code"), h("p",{class:"small"},"Do this if your old code might have been seen by someone."), field("Master password", pw), err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Make new code")));
    return form;
  });
}
function resetVault(){
  openDialog(close => {
    const inp = h("input",{placeholder:"RESET", "aria-label":"Type RESET to confirm"}), err = h("div",{class:"err", role:"alert"});
    return h("form",{onsubmit: async e => {
        e.preventDefault();
        if (inp.value.trim() !== "RESET") return err.textContent = "Type RESET in capitals to confirm.";
        await saveChain;
        try { await api("vault_reset"); } catch (x) { return err.textContent = errText(x) || "Couldn't reset."; }
        close(); S.key = false; S.d = null; S.view = "dashboard";
        $("main").replaceChildren(); gate("g-create"); toast("Vault erased.");
      }},
      h("h2",null,"Reset vault"), h("p",null,"This permanently erases every login, note, task and income record in Klepsydra on this computer. It can't be undone without a backup file."),
      field("Type RESET to confirm", inp), err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn danger", type:"submit"},"Erase everything")));
  });
}

/* ================= start ================= */
async function start(){
  listen("lock-now", () => { if (S.key) lock(); }).catch(() => {});
  try {
    const st = await api("vault_status");
    if (st.exists) lock(); else gate("g-create");
  } catch (err) {
    gate("g-unsupported");
    $("g-unsupported").querySelector("p").textContent = "Klepsydra couldn't start: " + (errText(err) || "unknown error");
  }
}
start();
})();
