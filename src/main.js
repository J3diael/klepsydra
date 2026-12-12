import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import qrcode from "qrcode-generator";
import { scan, Format, checkPermissions as scanPerms, requestPermissions as scanAsk } from "@tauri-apps/plugin-barcode-scanner";
import { isPermissionGranted, requestPermission, sendNotification, cancel as cancelNotifications, Schedule } from "@tauri-apps/plugin-notification";
import "./style.css";
import { version as APP_VERSION } from "../package.json";
import { biometricCipher, checkStatus as bioStatus } from "@tauri-apps/plugin-biometric";
import { svgIcon } from "./icons.js";
import { BRANDS, TILES } from "./brands.js";
if (/Android/i.test(navigator.userAgent)) document.documentElement.classList.add("android");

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
  ["dashboard","Today"],["tasks","Tasks"],["focus","Focus"],["habits","Habits"],["calendar","Calendar"],
  ["journal","Journal"],["notes","Notes"],["vault","Vault"],["auth","2FA codes"],["income","Income"],["budget","Budget"],
  ["subs","Subscriptions"],["folders","Folders"],["favorites","Favorites"],
  ["generator","Generator"],["activity","Activity"],["settings","Settings"]
];
const NAV_GROUPS = [["Plan",["dashboard","tasks","habits","focus","calendar","journal","notes"]],["Money",["income","budget","subs"]],["Passwords",["vault","auth","generator"]],["More",["favorites","folders","activity","settings"]]];
const pageLabel = id => (VIEWS.find(v => v[0] === id) || [id, id])[1];
const icon = (name, size) => h("span",{class:"ic", "aria-hidden":"true", html:svgIcon(name, size)});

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
  // Clickable rows and cells that aren't buttons still work with the keyboard and screen readers.
  if (props?.onclick && /^(DIV|LI|SPAN|TD|TR)$/.test(el.tagName)){
    if (!el.hasAttribute("role")) el.setAttribute("role","button");
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    el.addEventListener("keydown", e => { if (e.target === el && (e.key === "Enter" || e.key === " ")){ e.preventDefault(); el.click(); } });
  }
  return el;
}
const opt = (value, text, sel) => h("option", {value, selected: sel ? true : null}, text);

let toastT;
/* ================= undo ================= */
// Deleting shows an "Undo" bar for 10 seconds instead of asking first.
let undoT;
function undoBar(msg, restore){
  clearTimeout(undoT);
  let el = $("undo"); if (!el){ el = h("div",{id:"undo", class:"undo", role:"status", "aria-live":"polite"}); document.body.append(el); }
  const done = () => { clearTimeout(undoT); el.remove(); };
  el.replaceChildren(h("span",{class:"grow"}, msg),
    h("button",{class:"btn sm", type:"button", onclick: async () => { done(); if (!S.key) return; await restore(); toast("Restored"); }},"Undo"),
    h("button",{class:"iconbtn", type:"button", "aria-label":"Dismiss", onclick:done, html:svgIcon("close", 16)}));
  undoT = setTimeout(done, 10000);
}
async function removeWithUndo(key, item, label, mod, unlink, note, after){
  const i = S.d[key].findIndex(x => x === item || (item.id && x.id === item.id)); if (i < 0) return;
  S.d[key].splice(i, 1); log(mod, "deleted", label); await save(); bump(); (after || render)();
  undoBar(`Deleted "${label}".${note ? " "+note : ""}`, async () => {
    if (!S.d || (item.id && S.d[key].some(x => x.id === item.id))) return;
    S.d[key].splice(Math.min(i, S.d[key].length), 0, item); if (unlink) unlink();
    log(mod, "restored", label); await save(); bump(); (after || render)();
  });
}
function toast(msg){ const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }

/* ================= prefs (non-secret) ================= */
let prefs = (() => { try { return JSON.parse(lsGet(PREF)) || {}; } catch { return {}; } })();
prefs = Object.assign({theme:"system", accent:"green", font:"normal", name:"", navMini:false}, prefs);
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
const ERR_TEXT = {
  header_tampered: "This vault's lock settings were changed by something other than Klepsydra, so it won't open. Nothing was erased; your latest backup file can bring the vault back.",
  sync_old_header: "Your other device has an older Klepsydra. Update it to the newest version first, then join again.",
};
const errText = e => { const s = String(e?.message ?? e); return s === "wrong_secret" ? null : (ERR_TEXT[s] || s); };

/* ================= state ================= */
const S = { key:false, d:null, view:"dashboard", ui:{} };
function blankData(name){
  return {profile:{name:name||"Jediael", created:now()}, settings:{autoLock:5, clipSecs:30, currency:"PHP", pomo:25, brk:5},
    folders:[], logins:[], notes:[], tasks:[], income:[], log:[], meta:{lastBackup:0, updated:now()},
    habits:[], focus:[], journal:[], expenses:[], budgets:{}, subs:[],
    lists:[{id:uid(), name:"Personal", color:FOLDER_COLORS[0]}, {id:uid(), name:"Work", color:FOLDER_COLORS[1]}]};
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
  if (typeof scheduleSync === "function") scheduleSync();
  scheduleReminders();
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
  // On Windows, copy through Klepsydra itself so it stays out of clipboard history (Win+V) and cloud clipboard.
  let viaApp = false;
  if (!IS_ANDROID){ try { await api("secret_copy", {text}); viaApp = true; } catch {} }
  if (!viaApp){
    try { await navigator.clipboard.writeText(text); }
    catch { const ta = h("textarea",{style:"position:fixed;opacity:0"}); ta.value = text; document.body.append(ta); ta.select(); try{document.execCommand("copy");}catch{} ta.remove(); }
  }
  const secs = S.d?.settings.clipSecs ?? 30;
  toast(secs ? `${what} copied. Clipboard clears in ${secs} seconds.` : `${what} copied.`);
  clearTimeout(clipT);
  if (secs) clipT = setTimeout(async () => {
    if (viaApp){ try { await api("secret_clear", {text}); return; } catch {} }
    try { if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText(""); } catch { try { await navigator.clipboard.writeText(""); } catch {} }
  }, secs*1000);
}

/* ================= auto-lock ================= */
let lockT, hiddenAt = 0;
// Auto-lock waits while a focus timer is running, so a Pomodoro is never lost.
const autoLock = () => (typeof F !== "undefined" && (F.run || now() - F.endedAt < 120000)) ? bump() : lock({auto:true});
function bump(){ if (!S.key) return; clearTimeout(lockT); const m = S.d.settings.autoLock; if (m) lockT = setTimeout(autoLock, m*60000); }
["pointerdown","keydown","scroll","touchstart"].forEach(e => document.addEventListener(e, bump, {passive:true}));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenAt = now();
  else if (!S.key && QK.pending){ QK.pending = false; if (!$("g-unlock").classList.contains("hidden")) quickUnlock(); }
  else if (S.key && hiddenAt && S.d.settings.autoLock && now()-hiddenAt > S.d.settings.autoLock*60000) autoLock();
});

/* ================= gates ================= */
function gate(id){
  for (const g of ["g-unsupported","g-create","g-recovery","g-unlock"]) $(g).classList.toggle("hidden", g !== id);
  $("app").classList.toggle("hidden", id !== "app");
}
function lock(opts){
  clearTimeout(lockT); closeDrawer(); clearInterval(S.ui.clockT);
  if ($("dlg").open) $("dlg").close();
  $("undo")?.remove(); clearTimeout(undoT);
  const pending = saveChain;
  S.key = false; S.d = null; S.ui = {}; clearTimeout(SY.timer); SY.status = "";
  pending.finally(() => api("vault_lock").catch(() => {}));
  $("main").replaceChildren(); $("side").replaceChildren(); $("topbar").replaceChildren();
  $("u-pw").value = ""; $("u-err").textContent = "";
  $("f-recover").classList.add("hidden"); $("f-unlock").classList.remove("hidden");
  $("u-hello").textContent = prefs.name ? `Welcome back, ${prefs.name}. Locked.` : "Locked.";
  gate("g-unlock");
  $("u-quick").classList.add("hidden");
  quickRefresh().then(q => {
    if (!q.on || S.key) return;
    $("u-quick").replaceChildren(icon(q.kind === "windows" ? "hello" : "fingerprint", 22), `Unlock with ${quickName()}`);
    $("u-quick").classList.remove("hidden");
    if (opts?.auto) { if (document.hidden) QK.pending = true; else quickUnlock(); }
  });
  if (!(opts?.auto && QK.on)) setTimeout(() => $("u-pw").focus(), 0);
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
    enterApp(); migrateHello().then(moved => { if (!moved) offerQuick(); });
  } catch (err) { $("u-err").textContent = errText(err) || "That's not the right master password."; }
  finally { $("u-btn").disabled = false; $("u-btn").textContent = "Unlock"; }
});
$("c-join").onclick = () => joinFromDevice();
$("u-quick").onclick = () => quickUnlock();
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

/* ================= quick unlock: fingerprint (phone) / Windows Hello (PC) ================= */
const BIO_LS = "klepsydra.bio";   // the device key, sealed by the phone's fingerprint keystore
const QK = {kind:"none", available:false, on:false, pending:false, busy:false};
async function quickRefresh(){
  try { Object.assign(QK, await api("quick_status")); } catch {}
  if (QK.kind === "android"){
    if (!lsGet(BIO_LS)) QK.on = false;
    try { const st = await bioStatus(); QK.available = !!st.isAvailable; QK.why = st.isAvailable ? "" : (st.errorCode === "biometryNotEnrolled" ? "Add a fingerprint in your phone's Settings → Security first." : (st.error || "This phone's fingerprint sensor isn't available.")); }
    catch (e) { QK.available = true; QK.why = ""; }
  }
  return QK;
}
const quickName = () => QK.kind === "windows" ? "Windows Hello" : "fingerprint";
const isCancel = err => /^(userCancel|appCancel|systemCancel|userFallback|quick_cancelled)$/.test(String(err?.code || err?.message || err || "")) || /^quick_cancelled$|user cancel/i.test(String(err?.message ?? err));
async function quickOff(){ try { await api("quick_disable"); } catch {} lsDel(BIO_LS); QK.on = false; }
async function quickUnlock(){
  if (QK.busy || S.key) return;
  QK.busy = true; $("u-err").textContent = "";
  try {
    let json;
    if (QK.kind === "android"){
      const r = await biometricCipher("Unlock Klepsydra", {dataToDecrypt:lsGet(BIO_LS), title:"Unlock Klepsydra", subtitle:"Touch the fingerprint sensor", cancelTitle:"Use password"});
      json = await api("quick_unlock_key", {key:r.data});
    } else json = await api("hello_unlock");
    S.d = migrate(JSON.parse(json)); S.key = true;
    $("u-pw").value = ""; $("u-err").textContent = "";
    enterApp();
  } catch (err) {
    if (isCancel(err)) { setTimeout(() => $("u-pw").focus(), 0); return; }
    const m = String(err?.message ?? err);
    if (m === "quick_failed" || /invalidat/i.test(m)){
      await quickOff(); $("u-quick").classList.add("hidden");
      $("u-err").textContent = `${quickName() === "fingerprint" ? "Fingerprint" : "Windows Hello"} unlock was reset, maybe because a fingerprint was added or changed. Unlock with your password, then turn it on again in Settings.`;
    } else $("u-err").textContent = `Couldn't unlock with ${quickName()}. Use your master password.`;
  } finally { QK.busy = false; }
}
async function quickEnable(){
  try {
    if (QK.kind === "android"){
      const key = await api("quick_enable_key");
      const r = await biometricCipher("Turn on fingerprint unlock", {dataToEncrypt:key, title:"Turn on fingerprint unlock", subtitle:"Touch the fingerprint sensor", cancelTitle:"Cancel"});
      if (!r?.data || !lsSet(BIO_LS, r.data)) throw new Error("Couldn't save the fingerprint key on this phone.");
    } else await api("hello_enable");
    QK.on = true; log("Security","turned on", (QK.kind === "windows" ? "Windows Hello" : "Fingerprint")+" unlock"); await save();
    toast(`${QK.kind === "windows" ? "Windows Hello" : "Fingerprint"} unlock is on.`);
  } catch (err) {
    await quickOff();
    if (!isCancel(err)) quickErr(err);
  }
  if (S.key) render();
}
function quickErr(err){
  const m = String(err?.message ?? err ?? "unknown error");
  openDialog(close => h("div",null, h("h2",null, `${QK.kind === "windows" ? "Windows Hello" : "Fingerprint"} didn't turn on`),
    h("p",null, "Your phone or PC said: ", h("span",{class:"mono small"}, m + (err?.code ? ` (${err.code})` : ""))),
    h("p",{class:"small muted"}, QK.kind === "windows" ? "Check that Windows Hello is set up in Windows Settings → Accounts → Sign-in options, then try again." : "Check that a fingerprint is added in your phone's Settings → Security, then try again. If it keeps failing, send me a screenshot of this message."),
    h("div",{class:"row", style:"justify-content:flex-end"}, h("button",{class:"btn primary", type:"button", onclick:close},"OK"))));
}
// Right after a password unlock, offer fingerprint once (until they say not now).
// Windows Hello set up before 0.10.2 kept the device key with DPAPI. After a password unlock, swap it for a
// Windows Hello key (one Hello prompt). If that doesn't work, it's turned off and can be turned on again.
async function migrateHello(){
  await quickRefresh();
  if (QK.kind !== "windows" || !QK.legacy) return false;
  try {
    if (!QK.available) throw new Error("unavailable");
    toast("Confirm with Windows Hello once to upgrade quick unlock.");
    await api("hello_enable"); QK.on = true; QK.legacy = false;
    log("Security","upgraded","Windows Hello unlock"); await save(); toast("Windows Hello unlock upgraded.");
  } catch (err) {
    await quickOff(); QK.legacy = false;
    toast(isCancel(err) ? "Windows Hello unlock is off for now. Turn it on again in Settings → Security." : "Windows Hello unlock was turned off during an upgrade. Turn it on again in Settings → Security.");
  }
  return true;
}
function offerQuick(){
  quickRefresh().then(q => {
    if (!S.key || q.kind === "none" || !q.available || q.on || prefs.quickNo || $("dlg").open) return;
    const win = q.kind === "windows";
    openDialog(close => h("div",null,
      h("div",{class:"row", style:"gap:.75rem;margin-bottom:.5rem"}, icon(win ? "hello" : "fingerprint", 32), h("h2",{style:"margin:0"}, win ? "Unlock with Windows Hello?" : "Unlock with your fingerprint?")),
      h("p",null, win ? "Next time, use your fingerprint, face or Windows PIN instead of typing your master password." : "Next time, just touch the fingerprint sensor instead of typing your master password."),
      h("p",{class:"small muted"}, "Your master password still works, and you can change this in Settings → Security."),
      h("div",{class:"row", style:"justify-content:flex-end;margin-top:.75rem"},
        h("button",{class:"btn ghost", type:"button", onclick:() => { prefs.quickNo = true; savePrefs(); close(); }},"Not now"),
        h("button",{class:"btn primary", type:"button", onclick:() => { close(); quickEnable(); }},"Turn on"))));
  });
}
async function quickDisable(){
  await quickOff(); log("Security","turned off", (QK.kind === "windows" ? "Windows Hello" : "Fingerprint")+" unlock"); await save();
  toast("Turned off. Use your master password to unlock."); render();
}
function quickRow(){
  if (QK.kind === "none") return null;
  const win = QK.kind === "windows", name = win ? "Windows Hello" : "fingerprint";
  const hint = !win && !QK.available ? (QK.why || "This phone's fingerprint sensor isn't available.") : win
    ? (QK.available ? "Use your fingerprint, face or Windows PIN instead of typing the master password." : "Set up Windows Hello first: Windows Settings → Accounts → Sign-in options. Then come back here.")
    : "Use your fingerprint instead of typing the master password. If you add or change a fingerprint on your phone, turn this on again.";
  return h("div",{style:"margin-top:.9rem"},
    h("div",{class:"row"}, icon(win ? "hello" : "fingerprint"), h("span",{class:"grow", style:"font-weight:600"}, `Unlock with ${name}`),
      QK.on ? h("button",{class:"btn sm", type:"button", onclick:quickDisable},"Turn off")
            : h("button",{class:"btn sm primary", type:"button", disabled: !QK.available ? true : null, onclick:quickEnable},"Turn on")),
    h("div",{class:"hint"}, QK.on ? `On. ${hint}` : hint));
}

/* ================= CLAUDE CONNECTOR (PC) ================= */
// Claude Desktop talks to Klepsydra through a small local bridge. Every call lands here and
// runs against the open vault. There are no tools for logins, passwords or 2FA codes.
const MC = {available:false, exe:""};
const mcpOn = () => !!prefs.mcp;
async function mcpSync(){ try { Object.assign(MC, await api("mcp_set", {on: mcpOn()})); } catch { MC.available = false; } }
const lc = v => String(v ?? "").trim().toLowerCase();
const dayOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v||""));
const listName = id => S.d.lists.find(l => l.id === id)?.name || "";
const listId = (name, create) => { if (!name) return ""; const n = lc(name); let L = S.d.lists.find(l => lc(l.name) === n);
  if (!L){
    if (!create) throw `There's no list called "${String(name).trim()}". Existing lists: ${S.d.lists.map(l => l.name).join(", ") || "(none)"}. Pass create_list: true to make a new one.`;
    L = {id:uid(), name:String(name).trim(), color:FOLDER_COLORS[S.d.lists.length % FOLDER_COLORS.length]}; S.d.lists.push(L); }
  return L.id; };
const taskOut = x => ({id:x.id, title:x.title, due:x.due||null, time:x.time||null, priority:x.priority||null, list:listName(x.list)||null, tags:x.tags||[], repeats:x.rep||null, done:x.status==="done", notes:x.desc||undefined});
// Strict matching for Claude: an id, else one exact name (any case), else one unique substring. Anything else is an error listing the candidates.
function findOne(arr, id, name, key, what){
  if (id){ const x = arr.find(y => y.id === id); if (x) return x; }
  const q = lc(name ?? id); if (!q) throw `Say which ${what} (a name or an id).`;
  const exact = arr.filter(y => lc(y[key]) === q); if (exact.length === 1) return exact[0];
  const hits = exact.length ? exact : arr.filter(y => lc(y[key]).includes(q)); if (hits.length === 1) return hits[0];
  if (!hits.length) throw `No ${what} matches "${name ?? id}".`;
  throw `"${name ?? id}" matches ${hits.length} ${what}s. Call again with one id: ` + hits.slice(0,20).map(y => `${y[key]} (id ${y.id})`).join("; ");
}
function habitOut(x){ const t = todayStr(), mon = mondayOf(new Date());
  return {id:x.id, name:x.name, times_per_day:hGoal(x), today:hCount(x,t), done_today:hDone(x,t), streak:streak(x), best_streak:bestStreak(x),
    this_week: Object.fromEntries([...Array(habitWeek())].map((_,i) => { const d = ymd(addDays(mon,i)); return [d, hCount(x,d)]; }))}; }
function monthMoney(m){
  const d = S.d, cur = d.settings.currency, inM = x => (x.date||"").startsWith(m) && (x.currency||cur) === cur;
  const exp = d.expenses.filter(inM), inc = d.income.filter(inM), byCat = {};
  for (const e of exp) byCat[e.category] = Math.round(((byCat[e.category]||0) + e.amount)*100)/100;
  const sum = a => Math.round(a.reduce((t,x) => t + (+x.amount||0), 0)*100)/100;
  return {month:m, currency:cur, income:sum(inc), spent:sum(exp), left:Math.round((sum(inc)-sum(exp))*100)/100,
    by_category:Object.entries(byCat).map(([c,v]) => ({category:c, spent:v, budget:+d.budgets[c]||null})), budgets:d.budgets};
}
const MCP_TOOLS = {
  get_today(){
    const d = S.d, t = todayStr();
    return {date:t, weekday:new Date().toLocaleDateString(undefined,{weekday:"long"}), name:d.profile.name,
      tasks_due:d.tasks.filter(x => x.status!=="done" && x.due && x.due <= t).sort(byDue).map(taskOut),
      habits:isRest(t) ? "Rest day (Sunday)" : d.habits.map(habitOut).map(h => ({name:h.name, today:h.today, times_per_day:h.times_per_day, done:h.done_today, streak:h.streak})),
      renewing_soon:d.subs.filter(x => x.active!==false && x.next && x.next <= ymd(addDays(new Date(),7))).map(x => ({name:x.name, amount:x.amount, currency:x.currency, next:x.next})),
      this_month:monthMoney(t.slice(0,7))};
  },
  list_tasks(a){
    const v = a.view || "today", t = todayStr();
    let xs = S.d.tasks.filter(x => v === "overdue" ? (x.status!=="done" && x.due && x.due < t) : inView(x, v));
    if (a.list){ const n = lc(a.list); xs = xs.filter(x => lc(listName(x.list)) === n); }
    if (a.search){ const q = lc(a.search); xs = xs.filter(x => lc(x.title+" "+(x.desc||"")+" "+(x.tags||[]).join(" ")).includes(q)); }
    return {view:v, count:xs.length, tasks:xs.sort(byDue).slice(0,200).map(taskOut)};
  },
  async add_task(a){
    const o = parseQuick(String(a.text||"")); if (!o.title) throw "The task needs a title.";
    const mk = a.create_list === true;
    if (a.list) o.list = listId(a.list, mk); else if (o.newList) o.list = listId(o.newList, mk);
    if (dayOk(a.due)) o.due = a.due;
    if (/^\d{1,2}:\d{2}$/.test(a.time||"")) o.time = a.time.padStart(5,"0");
    if (a.priority != null) o.priority = {high:"high",med:"med",medium:"med",low:"low"}[lc(a.priority)] || "";
    const x = {id:uid(), title:o.title, desc:String(a.notes||""), status:"todo", due:o.due, time:o.time, priority:o.priority, tags:o.tags, list:o.list, rep:o.rep, subs:[], created:now(), updated:now()};
    S.d.tasks.push(x); log("Claude","added task",x.title); await save();
    return {added:taskOut(x)};
  },
  async complete_task(a){
    const x = findOne(S.d.tasks.filter(t => t.status!=="done"), a.id, a.title, "title", "open task");
    setStatus(x, "done"); await save(); return {completed:x.title, next_due: x.status==="todo" ? x.due : null};
  },
  async update_task(a){
    const x = S.d.tasks.find(t => t.id === a.id); if (!x) throw "No task with that id.";
    if (a.title) x.title = String(a.title);
    if (a.due !== undefined) x.due = dayOk(a.due) ? a.due : "";
    if (a.time !== undefined) x.time = /^\d{1,2}:\d{2}$/.test(a.time||"") ? a.time.padStart(5,"0") : "";
    if (a.priority !== undefined) x.priority = {high:"high",med:"med",medium:"med",low:"low"}[lc(a.priority)] || "";
    if (a.list !== undefined) x.list = listId(a.list, a.create_list === true);
    if (a.notes !== undefined) x.desc = String(a.notes);
    x.updated = now(); log("Claude","updated task",x.title); await save(); return {updated:taskOut(x)};
  },
  list_habits(){ return {week: habitWeek()===6 ? "Monday to Saturday" : "Monday to Sunday", rest_day_today:isRest(todayStr()), habits:S.d.habits.map(habitOut)}; },
  async check_habit(a){
    const x = findOne(S.d.habits, a.habit, a.habit, "name", "habit");
    const day = dayOk(a.date) ? a.date : todayStr(); if (day > todayStr()) throw "Can't check in a future day.";
    await setHabit(x, day, Number.isInteger(a.count) ? a.count : hCount(x, day) + 1);
    log("Claude","checked habit",x.name); return habitOut(x);
  },
  async add_habit(a){
    const name = String(a.name||"").trim(); if (!name) throw "The habit needs a name.";
    const x = {id:uid(), name, goal:Math.max(1, Math.min(12, +a.times_per_day || 1)), log:{}, created:now(), updated:now()};
    S.d.habits.push(x); log("Claude","added habit",name); await save(); return habitOut(x);
  },
  search_notes(a){
    const q = lc(a.query);
    return {notes:S.d.notes.filter(n => !q || lc(n.title+" "+n.body).includes(q)).sort((x,y) => y.updated-x.updated).slice(0,30)
      .map(n => ({id:n.id, title:n.title, updated:new Date(n.updated).toISOString(), preview:String(n.body||"").slice(0,200)}))};
  },
  read_note(a){ const n = S.d.notes.find(x => x.id === a.id); if (!n) throw "No note with that id."; return {id:n.id, title:n.title, body:n.body, updated:new Date(n.updated).toISOString()}; },
  async add_note(a){
    const n = {id:uid(), title:String(a.title||"Untitled"), body:String(a.body||""), folderId:"", fav:false, created:now(), updated:now()};
    S.d.notes.push(n); log("Claude","added note",n.title); await save(); return {added:{id:n.id, title:n.title}};
  },
  list_journal(a){
    const from = ymd(addDays(new Date(), -(+a.days || 14)));
    return {entries:S.d.journal.filter(j => j.date >= from).sort((x,y) => y.date.localeCompare(x.date)).map(j => ({date:j.date, mood:j.mood ? +j.mood : null, title:j.title||null, text:j.body, tags:j.tags||[]}))};
  },
  async add_journal(a){
    const j = {id:uid(), date:dayOk(a.date) ? a.date : todayStr(), mood:a.mood ? String(Math.max(1,Math.min(5,+a.mood))) : "", title:String(a.title||""), body:String(a.text||""), tags:[], created:now(), updated:now()};
    if (!j.body.trim()) throw "The entry is empty.";
    S.d.journal.push(j); log("Claude","wrote journal",fmtDate(j.date)); await save(); return {added:{date:j.date}};
  },
  async add_expense(a){
    const amt = Math.round(parseFloat(a.amount)*100)/100; if (!(amt >= 0) || !String(a.item||"").trim()) throw "Give an item and an amount.";
    const x = {id:uid(), item:String(a.item).trim(), amount:amt, currency:S.d.settings.currency, category:EXP_CATS.includes(a.category) ? a.category : "Other", date:dayOk(a.date) ? a.date : todayStr(), notes:String(a.notes||""), created:now(), updated:now()};
    S.d.expenses.push(x); log("Claude","added expense",`${x.item} ${money(x.amount,x.currency)}`); await save();
    return {added:{item:x.item, amount:x.amount, currency:x.currency, category:x.category, date:x.date}, month:monthMoney(x.date.slice(0,7))};
  },
  async add_income(a){
    const amt = Math.round(parseFloat(a.amount)*100)/100; if (!(amt >= 0) || !String(a.source||"").trim()) throw "Give a source and an amount.";
    const i = {id:uid(), source:String(a.source).trim(), amount:amt, currency:S.d.settings.currency, category:INCOME_CATS.includes(a.category) ? a.category : "Other", date:dayOk(a.date) ? a.date : todayStr(), notes:String(a.notes||""), created:now(), updated:now()};
    S.d.income.push(i); log("Claude","added income",`${i.source} ${money(i.amount,i.currency)}`); await save();
    return {added:{source:i.source, amount:i.amount, currency:i.currency, date:i.date}};
  },
  money_summary(a){ return monthMoney(/^\d{4}-\d{2}$/.test(a.month||"") ? a.month : todayStr().slice(0,7)); },
  list_subscriptions(){
    const subs = S.d.subs.map(x => ({name:x.name, amount:x.amount, currency:x.currency, cycle:x.cycle, next:x.next, active:x.active!==false}));
    const cur = S.d.settings.currency;
    return {subscriptions:subs, per_month:Math.round(S.d.subs.filter(x => x.active!==false && (x.currency||cur)===cur).reduce((t,x) => t+perMonth(x),0)*100)/100, currency:cur};
  }
};
async function onMcpCall(ev){
  const {id, name, arguments: args} = ev.payload || {};
  let result;
  try {
    if (!mcpOn()) throw "The Claude connector is turned off in Klepsydra Settings.";
    if (!S.key) throw "Klepsydra is locked. Unlock it on your PC, then ask again.";
    const fn = MCP_TOOLS[name]; if (!fn) throw `Unknown tool ${name}.`;
    const r = await fn(args || {});
    result = {result:r};
    if (!/^(get_|list_|search_|read_|money_)/.test(name)){ bump(); if (document.visibilityState === "visible") toast("Claude updated Klepsydra"); if (!$("dlg").open && !uiBusy()) render(); }
  } catch (e) { result = {error: typeof e === "string" ? e : (errText(e) || "Something went wrong.")}; }
  api("mcp_reply", {id, result}).catch(() => {});
}
function claudeSection(sec){
  if (!MC.available) return null;
  const on = mcpOn();
  return sec("Claude connector",
    h("p",{class:"small", style:"margin-top:0"},"Let Claude Desktop on this PC read and add tasks, habits, notes, journal entries and money records. Passwords and 2FA codes are never shared. It only works while Klepsydra is open and unlocked."),
    h("div",{class:"row"}, icon("sync"), h("span",{class:"grow", style:"font-weight:600"}, on ? "On" : "Off"),
      h("button",{class:"btn sm"+(on ? "" : " primary"), type:"button", onclick: async () => { prefs.mcp = !on; savePrefs(); await mcpSync(); log("Security", prefs.mcp ? "turned on" : "turned off", "Claude connector"); await save(); render(); }}, on ? "Turn off" : "Turn on")),
    on ? h("div",{style:"margin-top:.75rem"},
      h("p",{class:"small", style:"margin:0 0 .5rem"}, h("b",null,"Easiest: "), "make the Klepsydra extension, then drag it into Claude Desktop → Settings → Desktop app → Extensions."),
      h("div",{class:"row"},
        h("button",{class:"btn primary", type:"button", onclick: async e => {
          const b = e.currentTarget; b.disabled = true; b.textContent = "Making…";
          try { const path = await api("mcp_extension"); revealItemInDir(path).catch(() => {});
            openDialog(close => h("div",null, h("h2",null,"Klepsydra extension saved"),
              h("p",{class:"small"}, "Saved as ", h("span",{class:"mono"}, path), ". A folder window opened with it selected."),
              h("ol",null, h("li",null,"In Claude Desktop, open Settings → Desktop app → Extensions."), h("li",null,"Drag Klepsydra.mcpb from the folder window onto the box that says \"Drag .MCPB or .DXT files here\"."), h("li",null,"Click Install, then make sure it's switched on."), h("li",null,"Start a new chat (not inside a project) and ask: \"What's on my Klepsydra today?\"")),
              h("div",{class:"row", style:"justify-content:flex-end"}, h("button",{class:"btn primary", type:"button", onclick:close},"OK"))));
          } catch (err) { toast("Couldn't make the extension: " + (errText(err) || "unknown error")); }
          finally { b.disabled = false; b.textContent = "Make Claude extension"; }
        }}, "Make Claude extension"),
        h("button",{class:"btn", type:"button", onclick: async () => {
          try { const files = await api("mcp_setup"); openDialog(close => h("div",null, h("h2",null,"Added to Claude Desktop's settings"),
              h("ol",null, h("li",null,"Quit Claude Desktop completely (right-click its icon near the clock → Quit), then open it again."), h("li",null,"Start a new chat (not inside a project) and ask: \"What's on my Klepsydra today?\""), h("li",null,"If Klepsydra still isn't under Settings → Desktop app → Local MCP servers, use Make Claude extension instead.")),
              h("p",{class:"hint", style:"overflow-wrap:anywhere"},"Saved to: "+files.join(", ")),
              h("div",{class:"row", style:"justify-content:flex-end"}, h("button",{class:"btn primary", type:"button", onclick:close},"OK"))));
          } catch (e) { toast("Couldn't set up Claude Desktop: " + (errText(e) || "unknown error")); }
        }}, "Add to Claude settings instead")),
      h("p",{class:"hint"},"Don't have it yet? Get Claude Desktop from claude.ai/download and sign in first.")) : null);
}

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
    const contents = await readTextFile(path);
    await api("vault_restore_text", {contents});
    lock(); toast("Backup restored. Unlock it with that backup's master password.");
  } catch (err) { toast((errText(err) || "") + " Old Jediael backups go in through Settings → Import instead."); }
}
$("c-restore").onclick = restoreBackup;

/* ================= app shell ================= */
function enterApp(){
  gate("app");
  prefs.name = S.d.profile.name; savePrefs();
  renderSide(); go(S.view || "dashboard"); bump();
  quickRefresh().then(() => { if (S.key && S.view === "settings") render(); });
  if (syncCfg()) setTimeout(() => syncNow(), 300);
  remLast = ""; scheduleReminders(); showMissed();
}
const isPhone = () => matchMedia("(max-width: 760px)").matches;
function openDrawer(){ $("app").classList.add("drawer-open"); $("side").querySelector(".nav[aria-current=page], .nav")?.focus(); }
function closeDrawer(){ $("app")?.classList.remove("drawer-open"); }
function toggleMini(){ prefs.navMini = !prefs.navMini; savePrefs(); renderSide(); }
function renderSide(){
  const mini = prefs.navMini && !isPhone();
  $("app").classList.toggle("mini", mini);
  const navBtn = id => h("button",{class:"nav", type:"button", title: mini ? pageLabel(id) : null, "aria-label": mini ? pageLabel(id) : null, "aria-current": S.view===id ? "page" : null, onclick:() => go(id)}, icon(id), h("span",{class:"lbl"}, pageLabel(id)));
  $("side").replaceChildren(...[
    h("div",{class:"side-head"},
      h("div",{class:"brand"}, h("div",{class:"logo"},"K"), h("strong",{class:"lbl"},"Klepsydra")),
      h("button",{class:"iconbtn only-desk", type:"button", title: mini ? "Expand menu" : "Collapse menu", "aria-label": mini ? "Expand menu" : "Collapse menu", "aria-expanded":String(!mini), onclick:toggleMini, html:svgIcon(mini ? "expand" : "collapse")}),
      h("button",{class:"iconbtn only-phone", type:"button", title:"Close menu", "aria-label":"Close menu", onclick:closeDrawer, html:svgIcon("close")})),
    NAV_GROUPS.map(([g, ids]) => h("div",{class:"nav-group"}, h("div",{class:"nav-h lbl"}, g), ids.map(navBtn))),
    h("div",{class:"foot"}, syncCfg() ? h("div",{id:"sync-st", class:"small muted lbl", style:"padding:0 .75rem .4rem"}, SY.status) : null,
      h("button",{class:"nav", type:"button", title: mini ? "Lock" : null, "aria-label": mini ? "Lock" : null, onclick:() => lock()}, icon("lock"), h("span",{class:"lbl"},"Lock")))
  ].flat());
  $("topbar").replaceChildren(
    h("button",{class:"iconbtn", type:"button", title:"Menu", "aria-label":"Open menu", onclick:openDrawer, html:svgIcon("menu", 22)}),
    h("div",{class:"tb-title"}, icon(S.view, 18), h("span",null, pageLabel(S.view))),
    h("button",{class:"iconbtn", type:"button", title:"Lock", "aria-label":"Lock", onclick:() => lock(), html:svgIcon("lock", 20)}));
  renderTabs();
}
// Phone: bottom tabs for the four most-used pages; "More" opens the full menu.
const TABS = ["dashboard","tasks","habits","vault"];
function renderTabs(){
  const more = !TABS.includes(S.view);
  $("tabbar").replaceChildren(...TABS.map(id => h("button",{class:"tab", type:"button", "aria-current": S.view===id ? "page" : null, onclick:() => go(id)}, icon(id, 22), h("span",null, pageLabel(id)))),
    h("button",{class:"tab", type:"button", "aria-current": more ? "page" : null, "aria-haspopup":"true", onclick:openDrawer}, icon("more", 22), h("span",null, more ? pageLabel(S.view) : "More")));
}
$("scrim").onclick = closeDrawer;
document.addEventListener("keydown", e => { if (e.key === "Escape" && $("app").classList.contains("drawer-open")) closeDrawer(); });
matchMedia("(max-width: 760px)").addEventListener?.("change", () => { closeDrawer(); if (S.key) renderSide(); });
function go(view, ui){
  clearInterval(S.ui.clockT);
  S.view = view; S.ui = Object.assign({}, ui||{});
  closeDrawer(); renderSide(); render(); window.scrollTo(0,0);
}
function render(){
  const fn = {dashboard:vDashboard, vault:vVault, notes:vNotes, tasks:vTasks, calendar:vCalendar, income:vIncome, folders:vFolders, favorites:vFavorites, generator:vGenerator, activity:vActivity, settings:vSettings, focus:vFocus, auth:vAuth, habits:vHabits, journal:vJournal, budget:vBudget, subs:vSubs}[S.view] || vDashboard;
  $("main").replaceChildren(fn());
  const h1 = $("main").querySelector(".head > h1");
  if (h1 && h1.textContent.trim() === pageLabel(S.view)) h1.classList.add("dup");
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
const brandKey = s => String(s||"").toLowerCase().replace(/\+/g,"plus").replace(/[^a-z0-9]/g,"");
const BRAND_IDX = new Map();
for (const b of BRANDS) for (const n of b[3]) if (!BRAND_IDX.has(n)) BRAND_IDX.set(n, {icon:b});
for (const t of TILES) for (const n of t[4]) if (!BRAND_IDX.has(n)) BRAND_IDX.set(n, {tile:t});
const HOST_BRAND = {"mail.google.com":"gmail","drive.google.com":"googledrive","photos.google.com":"googlephotos","calendar.google.com":"googlecalendar","meet.google.com":"googlemeet",
  "music.youtube.com":"youtubemusic","claude.ai":"claude","chatgpt.com":"chatgpt","chat.openai.com":"chatgpt","openai.com":"chatgpt","twitter.com":"x","outlook.com":"outlook","outlook.live.com":"outlook","live.com":"microsoft",
  "primevideo.com":"primevideo","disneyplus.com":"disneyplus","linkedin.com":"linkedin","canva.com":"canva"};
// Words too common to trust when they aren't the first word of a name.
const BRAND_STOP = new Set(["line","max","signal","wise","target","render","linear","loom","ghost","smart","globe","mega","visa","grab","threads","proton","notion","drive","photos","office","prime","live","origin","copilot","gemini","disney","booking","google","apple","meta"]);
function findBrand(...texts){
  const cands = [];
  for (const t of texts){
    const raw = String(t||"").trim(); if (!raw) continue;
    if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+/i.test(raw) && !/\s/.test(raw)){
      const hn = host(raw).toLowerCase();
      if (HOST_BRAND[hn]) cands.push(HOST_BRAND[hn]);
      const labels = hn.split(".");
      for (let i = labels.length-2; i >= 0; i--) cands.push(brandKey(labels[i]));
      continue;
    }
    const ws = raw.toLowerCase().replace(/\+/g," plus").split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = ws.length; i >= 1; i--) cands.push(ws.slice(0,i).join(""));
    for (const w of ws.slice(1)) if (w.length >= 4 && !BRAND_STOP.has(w)) cands.push(w);
  }
  for (const c of cands) if (c && BRAND_IDX.has(c)) return BRAND_IDX.get(c);
  return null;
}
function lightColor(hex){ const n = parseInt(hex.slice(1),16), r = n>>16, g = n>>8&255, b = n&255; return (0.299*r + 0.587*g + 0.114*b) > 170; }
function avatar(text, seed){
  const br = findBrand(seed, text);
  if (br?.icon){
    const [, title, color, , path] = br.icon, light = lightColor(color);
    return h("div",{class:"av brand", style:`background:${color}`, title, "aria-hidden":"true", html:`<svg viewBox="0 0 24 24" width="60%" height="60%" fill="${light ? "#111" : "#fff"}"><path d="${path}"/></svg>`});
  }
  if (br?.tile){
    const [, title, color, letters] = br.tile;
    return h("div",{class:"av brand", style:`background:${color};color:${lightColor(color) ? "#111" : "#fff"};font-size:${letters.length > 2 ? ".72rem" : letters.length > 1 ? ".85rem" : "1rem"};text-transform:none`, title, "aria-hidden":"true"}, letters);
  }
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

/* ================= TODAY (home) ================= */
function backupState(){
  const d = S.d, lb = d.meta.lastBackup, days = lb ? Math.floor((now()-lb)/86400000) : null;
  return {lb, days, ok: !!lb && (days < 7 || d.meta.updated <= lb)};
}
function vDashboard(){
  const d = S.d, t = todayStr(), hr = new Date().getHours();
  const greet = hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  const cur = d.settings.currency, ym = t.slice(0,7);
  const due = d.tasks.filter(x => x.status !== "done" && x.due && x.due <= t).sort((a,b) => a.due.localeCompare(b.due) || (a.time||"99").localeCompare(b.time||"99"));
  const doneToday = d.tasks.filter(x => x.status === "done" && x.doneAt && ymd(new Date(x.doneAt)) === t);
  const in7 = ymd(addDays(new Date(),7));
  const next = d.tasks.filter(x => x.status !== "done" && x.due > t && x.due <= in7).sort((a,b) => a.due.localeCompare(b.due)).slice(0,5);
  const monthInc = d.income.filter(i => i.currency===cur && i.date?.startsWith(ym)).reduce((a,i)=>a+i.amount,0);
  const monthSpent = d.expenses.filter(x => x.currency===cur && x.date?.startsWith(ym)).reduce((a,x)=>a+x.amount,0);
  const focusToday = d.focus.filter(f => ymd(new Date(f.at)) === t).reduce((a,f)=>a+f.mins,0);
  const renewals = d.subs.filter(s => s.active !== false && daysUntil(s.next) <= 7).sort((a,b) => a.next.localeCompare(b.next));
  const bk = backupState();

  const row = x => {
    const done = x.status === "done";
    return h("li",{class:"trow"+(done ? " done" : "")},
      h("input",{type:"checkbox", checked:done, "aria-label":(done ? "Mark not done: " : "Mark done: ")+x.title,
        onchange: async e => { setStatus(x, e.target.checked ? "done" : "todo"); await save(); bump(); render(); }}),
      h("button",{class:"tt", type:"button", onclick:() => editTask(x, render)},
        h("div",{class:"name"}, x.title),
        h("div",{class:"due"+(!done && x.due < t ? " over" : "")}, done ? "Done" : x.due < t ? "Overdue · "+fmtDate(x.due) : (x.time ? dueText(x.due, x.time) : "Today"))),
      prioDot(x.priority));
  };
  const card = (title, ...kids) => h("section",{class:"card", "aria-label":title}, h("h2",null,title), kids);
  return h("div",null,
    head(`${greet}, ${d.profile.name}`, h("span",{class:"muted small"}, new Date().toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"}))),
    bk.ok ? null : h("div",{class:"banner", role:"note"}, h("span",{class:"grow"}, bk.lb ? `Your last backup was ${bk.days} day(s) ago and you've made changes since.` : "You don't have a backup yet. If this device breaks, a backup is the only way back."),
      h("button",{class:"btn sm primary", type:"button", onclick:downloadBackup},"Save backup now")),
    h("div",{class:"grid g2"},
      card(due.length ? `Today · ${due.length} to do` : "Today",
        due.length || doneToday.length ? h("ul",{class:"tlist"}, [...due, ...doneToday].map(row)) : h("p",{class:"muted"},"Nothing due today. Nice."),
        next.length ? h("div",null, h("div",{class:"small muted", style:"margin:.75rem 0 .25rem;font-weight:600"},"Coming up"), h("ul",{class:"tlist"}, next.map(x => h("li",{class:"trow"},
          h("button",{class:"tt", type:"button", onclick:() => editTask(x, render)}, h("div",{class:"name"}, x.title), h("div",{class:"due"}, dueText(x.due, x.time))), prioDot(x.priority))))) : null,
        h("div",{class:"row", style:"margin-top:.5rem"}, h("button",{class:"btn sm", type:"button", onclick:() => editTask(null, render, {due:todayStr()})},"+ Task for today"), h("button",{class:"btn sm ghost", type:"button", onclick:() => go("tasks")},"All tasks"))),
      card("Habits today",
        isRest(t) ? h("p",{class:"muted"},"Sunday is your rest day.") : d.habits.length ? h("ul",{class:"list"}, d.habits.map(x => h("li",{class:"li"},
          h("button",{class:"hbig sm", type:"button", "aria-label":`${x.name}: ${hCount(x,t)} of ${hGoal(x)} today. Tap to add one.`, onclick: async () => { await tapHabit(x,t); render(); }}, ring(x, t, 30)),
          h("div",{class:"grow"}, h("div",{class:"name"}, x.name), h("div",{class:"meta"}, `🔥 ${streak(x)} day streak`, hGoal(x) > 1 ? ` · ${hCount(x,t)}/${hGoal(x)} today` : ""))))) : h("p",{class:"muted"},"No habits yet."),
        h("button",{class:"btn sm", type:"button", onclick:() => go("habits")}, d.habits.length ? "Open habits" : "+ Habit")),
      card("Focus",
        h("div",{class:"row"}, h("div",{class:"grow"}, h("div",{style:"font-size:1.4rem;font-weight:700"}, focusToday >= 60 ? `${Math.floor(focusToday/60)}h ${focusToday%60}m` : `${focusToday}m`), h("div",{class:"small muted"},"focused today")),
          h("button",{class:"btn primary", type:"button", onclick:() => go("focus")},"Start focus"))),
      card("Renewals this week",
        renewals.length ? h("ul",{class:"list"}, renewals.map(s => h("li",{class:"li"}, avatar(s.name, s.url||s.name), h("div",{class:"grow"}, h("div",{class:"name"}, s.name), h("div",{class:"meta", style: daysUntil(s.next) <= 1 ? "color:var(--danger)" : ""}, dueLabel(s.next))),
          h("strong",null, money(s.amount,s.currency))))) : h("p",{class:"muted"},"Nothing renews in the next 7 days."),
        h("div",{class:"row small muted", style:"margin-top:.5rem"}, h("span",{class:"grow"}, `This month: ${money(monthInc,cur)} in · ${money(monthSpent,cur)} spent`), h("button",{class:"btn sm ghost", type:"button", onclick:() => go("budget")},"Budget"))),
      worldClocks())
  );
}
const clockList = () => Array.isArray(S.d.settings.clocks) ? S.d.settings.clocks : CLOCKS;
function worldClocks(){
  const list = clockList(); if (!list.length) return null;
  const clocks = h("div",{class:"grid", style:"grid-template-columns:repeat(2,1fr);gap:.5rem"});
  const tick = () => clocks.replaceChildren(...list.map(([n,z]) => { try { return h("div",null,
    h("div",{class:"small muted"},n),
    h("div",{style:"font-weight:650;font-size:1.05rem"}, new Date().toLocaleTimeString(undefined,{timeZone:z,hour:"numeric",minute:"2-digit"})),
    h("div",{class:"small muted"}, new Date().toLocaleDateString(undefined,{timeZone:z,weekday:"short",month:"short",day:"numeric"}))); } catch { return null; } }));
  tick(); S.ui.clockT = setInterval(tick, 20000);
  return h("section",{class:"card"}, h("div",{class:"row"}, h("h2",{class:"grow", style:"margin:0"},"World clocks"),
    h("button",{class:"btn sm ghost", type:"button", onclick:editClocks},"Edit")), h("div",{style:"margin-top:.6rem"}, clocks));
}
// Pick the cities shown on Today (any number, or none to hide the card).
function editClocks(){
  let list = clockList().map(c => [...c]);
  const zones = (Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : CLOCKS.map(c => c[1]));
  openDialog(close => {
    const box = h("div");
    const name = h("input",{placeholder:"e.g. Dubai", "aria-label":"City name"});
    const zone = h("input",{list:"tz-list", placeholder:"Type to search, e.g. Asia/Dubai", "aria-label":"Time zone"});
    const dl = h("datalist",{id:"tz-list"}, zones.map(z => h("option",{value:z})));
    const err = h("div",{class:"err", role:"alert"});
    zone.oninput = () => { if (!name.value.trim() || name.dataset.auto){ name.value = zone.value.split("/").pop().replace(/_/g," "); name.dataset.auto = "1"; } };
    name.oninput = () => { delete name.dataset.auto; };
    const draw = () => box.replaceChildren(list.length ? h("ul",{class:"list"}, list.map((c,i) => h("li",{class:"li"}, h("div",{class:"grow"}, h("div",{class:"name"}, c[0]), h("div",{class:"meta"}, c[1])),
      h("button",{class:"btn sm ghost", type:"button", "aria-label":"Remove "+c[0], onclick:() => { list.splice(i,1); draw(); }},"Remove")))) : h("p",{class:"muted"},"No clocks. The card is hidden on Today."));
    draw();
    return h("form",{onsubmit: async e => { e.preventDefault(); S.d.settings.clocks = list; await save(); close(); render(); toast(list.length ? "Clocks saved" : "World clocks hidden"); }},
      h("h2",null,"World clocks"), box,
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.5rem;margin-top:.75rem"}, field("Time zone", zone), field("Name", name)), dl, err,
      h("div",{class:"row", style:"margin-top:.5rem"}, h("button",{class:"btn sm", type:"button", onclick:() => {
        const z = zone.value.trim(); err.textContent = "";
        if (!zones.includes(z)) return err.textContent = "Pick a time zone from the list.";
        if (list.length >= 8) return err.textContent = "Up to 8 clocks.";
        list.push([name.value.trim() || z.split("/").pop().replace(/_/g," "), z]); zone.value = ""; name.value = ""; draw(); }},"+ Add clock"),
        list.length ? h("button",{class:"btn sm ghost", type:"button", onclick:() => { list = []; draw(); }},"Remove all") : null),
      h("div",{class:"row", style:"margin-top:1rem"}, h("button",{class:"btn ghost", type:"button", onclick:() => { list = CLOCKS.map(c => [...c]); draw(); }},"Reset"), h("span",{class:"spacer"}),
        h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}
// Vault page: how well the passwords and the vault itself are protected.
function vaultHealth(){
  const d = S.d, bk = backupState();
  const weak = d.logins.filter(l => l.pw && strength(l.pw).score <= 1).length;
  const leakedN = d.logins.filter(l => l.breach?.count > 0).length, checkedN = d.logins.filter(l => l.breach).length;
  const reused = reusedSet(), reusedN = d.logins.filter(l => reused.has(l.pw)).length;
  const items = [
    [bk.ok, bk.ok ? `Backup ${bk.days===0 ? "made today" : bk.days+" day(s) ago"}` : bk.lb ? `Last backup ${bk.days} day(s) ago, changes since` : "No backup yet"],
    [d.settings.autoLock > 0, d.settings.autoLock ? `Auto-lock after ${d.settings.autoLock} min` : "Auto-lock is off"],
    [weak === 0, weak ? `${weak} weak password(s)` : "No weak passwords"],
    [reusedN === 0, reusedN ? `${reusedN} login(s) share a password` : "No reused passwords"],
    [leakedN === 0 && checkedN > 0, leakedN ? `${leakedN} password(s) found in data leaks` : checkedN ? "No leaked passwords found" : "Passwords not checked for leaks yet"]
  ];
  const bad = items.filter(([ok]) => !ok).length;
  const open = S.ui.healthOpen ?? bad > 0;
  return h("details",{class:"card", style:"margin-bottom:1rem", open: open || null, ontoggle:e => { S.ui.healthOpen = e.target.open; }},
    h("summary",{style:"cursor:pointer;font-weight:650"}, bad ? `Vault health · ${bad} thing(s) to fix` : "Vault health · all good"),
    h("ul",{class:"list", style:"margin-top:.5rem"}, items.map(([ok,txt]) => h("li",{class:"li"}, h("span",{style:`color:${ok?"var(--ok)":"var(--danger)"};font-weight:700`, "aria-label": ok ? "Good" : "Needs attention"}, ok?"✓":"!"), txt))),
    h("div",{class:"row"}, !bk.ok ? h("button",{class:"btn sm primary", type:"button", onclick:downloadBackup},"Save backup now") : null,
      d.logins.length ? h("button",{class:"btn sm", type:"button", onclick:runBreachCheck},"Check for leaks") : null));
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
      const flags = [l.breach?.count > 0 ? h("span",{class:"chip", style:"color:var(--danger);font-weight:700"},"leaked") : null, s && s.score <= 1 ? h("span",{class:"chip", style:"color:var(--danger)"},"weak") : null, reused.has(l.pw) ? h("span",{class:"chip", style:"color:var(--p-med)"},"reused") : null, l.totp ? h("span",{class:"chip"},"2FA") : null];
      return h("div",{class:"card item"}, avatar(l.name, l.url||l.name),
        h("div",{class:"grow clickable", onclick:() => editLogin(l)}, h("div",{class:"name"}, l.name, " ", flags), h("div",{class:"meta"}, [l.user, host(l.url)].filter(Boolean).join(" · ")), h("div",null, l.folderId ? h("span",{class:"chip"},"▤ "+(folderName(l.folderId)||"")) : null, tagChips(l.tags))),
        h("div",{class:"acts"}, favBtn(l, draw), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.user,"Username")},"Copy user"), h("button",{class:"btn sm", type:"button", onclick:() => copy(l.pw,"Password")},"Copy password"), h("button",{class:"btn sm", type:"button", onclick:() => editLogin(l)},"Open")));
    };
    listBox.replaceChildren(h("div",{class:"grid "+(ui.layout==="grid"?"g3":""), style: ui.layout==="list" ? "gap:.5rem" : ""}, items.map(card)));
  }
  draw();
  return h("div",null, head("Vault", h("button",{class:"btn", type:"button", onclick:runBreachCheck},"Check for leaks"), h("button",{class:"btn primary", type:"button", onclick:() => editLogin(null)},"+ Add login")),
    vaultHealth(), h("div",{class:"toolbar"}, search, fsel, favT, lay), listBox);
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
    const totp = h("input",{class:"mono", value:l.totp||"", placeholder:"Setup key or otpauth:// link (optional)", autocomplete:"off"});
    const totpBox = h("div",null, totpWidget(l.totp||""));
    totp.oninput = () => totpBox.replaceChildren(totpWidget(totp.value) || (totp.value.trim() ? h("div",{class:"hint", style:"color:var(--danger)"},"Not a valid setup key yet.") : ""));
    const err = h("div",{class:"err", role:"alert"});
    return h("form",{autocomplete:"off", onsubmit: async e => {
        e.preventDefault();
        if (!name.value.trim()) { err.textContent = "Give it a name."; return name.focus(); }
        Object.assign(l, {name:name.value.trim(), url:url.value.trim(), user:user.value.trim(), pw:pw.value, folderId:folder.value, tags:tagsOf(tags.value), fav:fav.checked, notes:notes.value, totp:totp.value.trim(), updated:now()});
        if (l.breach && l.breach.pwAt !== l.pw) delete l.breach;
        if (isNew){ l.id = uid(); l.created = now(); S.d.logins.push(l); }
        log("Vault", isNew ? "created" : "updated", l.name);
        await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add login" : "Edit login"),
      field("Name", name), field("Website", url), h("label",null,"Username or email"), h("div",{class:"row"}, h("div",{class:"grow"},user), h("button",{class:"btn sm", type:"button", onclick:() => copy(user.value,"Username")},"Copy")),
      h("label",null,"Password"), h("div",{class:"row"}, h("div",{class:"grow"},pw), showB, h("button",{class:"btn sm", type:"button", onclick:() => copy(pw.value,"Password")},"Copy"), gen), mBox,
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Folder", folder), field("Tags", tags, "Separate with commas")),
      h("label",{class:"row", style:"font-weight:500"}, fav, "Favorite"),
      field("2FA setup key", totp), totpBox,
      l.breach?.count > 0 ? h("div",{class:"warn", style:"margin-top:.75rem"}, `This password appeared in ${l.breach.count.toLocaleString()} known data leak(s). Change it on the website, then update it here.`) : null,
      field("Notes", notes),
      !isNew ? h("div",{class:"hint"}, "Created "+fmtTime(l.created||l.updated)+" · Last changed "+fmtTime(l.updated)) : null,
      err,
      h("div",{class:"row", style:"margin-top:.75rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("logins", l, l.name, "Vault"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= NOTES ================= */
function esc(s){ return s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function inline(s){
  return s.replace(/`([^`]+)`/g,"<code>$1</code>").replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>").replace(/(^|[^*])\*([^*]+)\*/g,"$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g,"<del>$1</del>").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text, url) => /^(https?:\/\/|mailto:)/i.test(url.replace(/&amp;/g,"&"))
      ? `<a class="lnk" href="#" data-href="${url}" title="${url}">${text}</a>` : `<span class="lnk" title="${url}">${text}</span>`);
}
// Links in notes open in the browser, after asking (a note could hold a link that isn't what its text says).
function linkClick(e){
  const a = e.target.closest?.("a.lnk[data-href]"); if (!a) return;
  e.preventDefault(); e.stopPropagation();
  const url = a.getAttribute("data-href");
  openDialog(close => h("div",null, h("h2",null,"Open this link?"),
    h("p",{class:"small mono", style:"word-break:break-all"}, url),
    h("p",{class:"small muted"},"It opens in your web browser."),
    h("div",{class:"row", style:"justify-content:flex-end"},
      h("button",{class:"btn", type:"button", onclick:close},"Cancel"),
      h("button",{class:"btn primary", type:"button", onclick: async () => { close(); try { await openUrl(url); } catch { toast("Couldn't open that link."); } }},"Open link"))));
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
    const prev = h("div",{class:"md card", html: markdown(note.body)}); prev.addEventListener("click", linkClick);
    const mv = folderSelect("note", note.folderId, false); mv.style.width = "auto";
    mv.onchange = async () => { note.folderId = mv.value; log("Notes","moved",note.title); await save(); toast("Moved"); };
    editor = h("div",{class:"editor"},
      h("div",{class:"toolbar"},
        h("button",{class:"btn sm backbtn", type:"button", onclick:() => { ui.noteId = null; render(); }},"‹ Notes"),
        h("div",{class:"seg", role:"group", "aria-label":"Mode"}, ["write","preview"].map(m => h("button",{type:"button", "aria-pressed":String(ui.mode===m), onclick:() => { ui.mode = m; render(); }}, m==="write"?"Write":"Preview"))),
        favBtn(note, () => { render(); }), mv,
        h("span",{class:"spacer"}),
        h("button",{class:"btn sm", type:"button", onclick: async () => { const c = Object.assign({}, note, {id:uid(), title:note.title+" (copy)", fav:false, created:now(), updated:now()}); S.d.notes.push(c); log("Notes","duplicated",c.title); await save(); ui.noteId = c.id; render(); toast("Duplicated"); }},"Duplicate"),
        h("button",{class:"btn sm danger", type:"button", onclick: async () => { ui.noteId = null; await removeWithUndo("notes", note, note.title || "Untitled note", "Notes"); }},"Delete")),
      title, h("div",{class:"hint", style:"margin:0 0 .5rem"}, "Saves automatically · "+fmtTime(note.updated)),
      ui.mode === "write" ? body : prev);
  } else editor = h("div",{class:"editor card empty"}, "Pick a note or make a new one.");
  wrap.append(side, editor);
  return h("div",null, head("Notes", h("button",{class:"btn primary", type:"button", onclick:newNote},"+ New note")), wrap);
}

/* ================= TASKS (merged with the Klepsydra to-do app) ================= */
const prioDot = p => p ? h("span",{class:"pdot", style:`background:var(--p-${p})`, title:`${({high:"High",med:"Medium",low:"Low"})[p]} priority`}) : null;
const REP = {"":"Never", daily:"Every day", weekdays:"Every weekday", weekly:"Every week", monthly:"Every month", yearly:"Every year"};
const WD = ["sun","mon","tue","wed","thu","fri","sat"], MON = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
const WDRE = "(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thu|friday|fri|saturday|sat|sunday|sun)";
function nextWd(i){ const d = new Date(); return ymd(addDays(d, (i - d.getDay() + 7) % 7)); }
function mkDate(mo, day, yr){ const n = new Date(); const y = yr ? (+yr < 100 ? 2000 + +yr : +yr) : n.getFullYear(); let d = new Date(y, mo, day); if (!yr && ymd(d) < todayStr()) d = new Date(y+1, mo, day); return ymd(d); }
const listById = id => S.d.lists.find(l => l.id === id);
// "Pay rent tomorrow 3pm !high #home ^Bills every month" → structured task
// Short date words (tom, sun, sat, mon…) are also ordinary words or names, so they only count at
// the very end of the text or right after on/next/by/this. Full words (tomorrow, saturday) count anywhere.
// `skip` holds parts the person tapped to keep as plain text: date, time, rep, prio, tags, list.
const WD_FULL = "(monday|tuesday|wednesday|thursday|friday|saturday|sunday)", WD_SHORT = "(mon|tues|tue|wed|thurs|thu|fri|sat|sun)";
const shortRe = tok => new RegExp(`\\s(?:(?:on|next|by|this)\\s+${tok}(?=\\s)|${tok}(?=\\s*$))`, "i");
function parseQuick(raw, skip){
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
  if (!skip.has("list") && (m = cut(/\s\^([^\s]+)(?=\s)/))){ const L = S.d.lists.find(l => l.name.toLowerCase().replace(/\s+/g,"") === m[1].toLowerCase()); if (L) o.list = L.id; else o.newList = m[1]; o.found.push("list"); }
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
function nextDue(d, rep){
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
function dueText(due, time){
  if (!due) return time || "";
  const t = todayStr(), tm = ymd(addDays(new Date(),1)), yd = ymd(addDays(new Date(),-1));
  const day = due === t ? "Today" : due === tm ? "Tomorrow" : due === yd ? "Yesterday" : fmtDate(due);
  return time ? `${day} ${new Date("2000-01-01T"+time).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})}` : day;
}
function setStatus(x, st){
  if (x.status === st) return;
  if (st === "done" && x.rep && x.due){
    // Keep a completed copy for history, then roll the repeating task forward.
    S.d.tasks.push(Object.assign(JSON.parse(JSON.stringify(x)), {id:uid(), status:"done", doneAt:now(), rep:"", updated:now()}));
    x.due = nextDue(x.due, x.rep); x.status = "todo"; x.doneAt = null; (x.subs||[]).forEach(s => s.done = false); x.updated = now();
    log("Tasks","completed",x.title); toast(`Done. Next one: ${dueText(x.due, x.time)}`);
    return;
  }
  x.status = st; x.doneAt = st==="done" ? now() : null; x.updated = now();
  log("Tasks", st==="done" ? "completed" : "moved", x.title);
}
function inView(x, v){
  const t = todayStr();
  if (v === "done") return x.status === "done";
  if (x.status === "done") return false;
  if (v === "today") return !!x.due && x.due <= t;
  if (v === "tomorrow") return x.due === ymd(addDays(new Date(),1));
  if (v === "week") return !!x.due && x.due <= ymd(addDays(new Date(),7));
  if (v === "inbox") return !x.list;
  if (v.startsWith("list:")) return x.list === v.slice(5);
  if (v.startsWith("tag:")) return (x.tags||[]).includes(v.slice(4));
  return true; // all
}
const PRANK = {high:0, med:1, low:2, "":3};
const byDue = (a,b) => ((a.due||"9999")+(a.time||"99")).localeCompare((b.due||"9999")+(b.time||"99")) || PRANK[a.priority||""]-PRANK[b.priority||""] || (a.created||0)-(b.created||0);
function viewLabel(v){
  return ({today:"Today", tomorrow:"Tomorrow", week:"Next 7 days", inbox:"Inbox", all:"All", done:"Completed"})[v]
    || (v.startsWith("list:") ? (listById(v.slice(5))?.name || "List") : v.startsWith("tag:") ? "#"+v.slice(4) : "Tasks");
}
function taskRow(x, after){
  const t = todayStr(), done = x.status === "done", list = listById(x.list), subs = x.subs || [];
  return h("div",{class:"task"+(done ? " done" : ""), onclick:() => editTask(x, after)},
    h("div",{class:"row", style:"flex-wrap:nowrap;align-items:flex-start"},
      h("input",{type:"checkbox", checked:done, "aria-label":"Mark complete", style:"margin-top:.2rem", onclick:e => e.stopPropagation(), onchange: async e => { setStatus(x, e.target.checked ? "done" : "todo"); await save(); after(); }}),
      h("div",{class:"grow"}, h("div",{class:"t"}, prioDot(x.priority), x.title),
        x.desc ? h("div",{class:"meta", style:"white-space:nowrap;overflow:hidden;text-overflow:ellipsis"}, x.desc) : null,
        h("div",{class:"row", style:"gap:.35rem;margin-top:.15rem"},
          x.due || x.time ? h("span",{class:"due"+(!done && x.due && x.due < t ? " over" : "")}, dueText(x.due, x.time)) : null,
          x.rep ? h("span",{class:"due", title:REP[x.rep]}, "↻ "+REP[x.rep]) : null,
          subs.length ? h("span",{class:"due"}, `☑ ${subs.filter(s=>s.done).length}/${subs.length}`) : null,
          list ? h("span",{class:"chip"}, h("span",{class:"pdot", style:`background:${list.color}`}), list.name) : null,
          tagChips(x.tags))),
      !done && x.status === "todo" && S.ui.layout === "board" ? h("button",{class:"btn sm ghost", type:"button", title:"Start", "aria-label":"Move to In Progress", onclick: async e => { e.stopPropagation(); setStatus(x,"doing"); await save(); after(); }},"→") : null));
}
function vTasks(){
  const ui = S.ui; ui.q ??= ""; ui.view ??= "today"; ui.layout ??= (lsGet("klepsydra.taskLayout") || "list");
  const d = S.d, body = h("div");
  const count = v => d.tasks.filter(x => inView(x, v)).length;
  const viewBtn = (v, label, dot) => h("button",{type:"button", class:"btn sm", "aria-pressed":String(ui.view===v), onclick:() => { ui.view = v; render(); }},
    dot ? h("span",{class:"pdot", style:`background:${dot}`}) : null, label, (() => { const n = v==="done" ? 0 : count(v); return n ? h("span",{class:"muted small"}, n) : null; })());
  const tags = [...new Set(d.tasks.filter(x => x.status !== "done").flatMap(x => x.tags||[]))].sort();
  // quick add
  const qa = h("input",{placeholder:`Add a task to ${viewLabel(ui.view)}: e.g. "Pay rent tomorrow 3pm !high #home"`, "aria-label":"Quick add task"});
  const chipsRow = h("div",{class:"row", style:"gap:.35rem;min-height:1.4rem;margin-top:.35rem"});
  const skip = new Set();   // parts tapped to keep as plain text
  const preview = () => {
    if (!qa.value.trim()) skip.clear();
    const o = parseQuick(qa.value, skip), c = [];
    const chip = (key, text) => c.push(h("button",{type:"button", class:"chip qchip", title:"Tap to keep this as text", "aria-label":`${text}. Tap to keep it as text instead`, onclick:() => { skip.add(key); preview(); qa.focus(); }}, text, " ×"));
    if (qa.value.trim()){
      if (o.found.includes("date") || o.found.includes("time")) chip(o.found.includes("date") ? "date" : "time", dueText(o.due, o.time));
      if (o.found.includes("date") && o.found.includes("time")) chip("time", "⏰ " + new Date("2000-01-01T"+o.time).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"}));
      if (o.rep) chip("rep", "↻ "+REP[o.rep]);
      if (o.priority) chip("prio", "⚑ "+({high:"High",med:"Medium",low:"Low"})[o.priority]);
      if (o.tags.length) chip("tags", o.tags.map(g => "#"+g).join(" "));
      if (o.list) chip("list", "▤ "+listById(o.list).name); if (o.newList) chip("list", "New list: "+o.newList);
      for (const k of skip) c.push(h("button",{type:"button", class:"chip qchip off", title:"Tap to read it as a date/tag again", onclick:() => { skip.delete(k); preview(); qa.focus(); }}, "kept as text: "+({date:"date",time:"time",rep:"repeat",prio:"priority",tags:"tags",list:"list"})[k]));
    }
    chipsRow.replaceChildren(...c, c.length ? "" : h("span",{class:"hint", style:"margin:0"},"Understands dates, times, !high, #tag, ^List and \"every day\". Tap a chip to keep that part as text."));
  };
  qa.oninput = preview; preview();
  const addQuick = async e => {
    e.preventDefault(); const o = parseQuick(qa.value, skip); if (!o.title) return;
    if (o.newList){ const L = {id:uid(), name:o.newList, color:FOLDER_COLORS[d.lists.length % FOLDER_COLORS.length]}; d.lists.push(L); o.list = L.id; }
    if (!o.list && ui.view.startsWith("list:")) o.list = ui.view.slice(5);
    if (!o.due && ui.view === "today") o.due = todayStr();
    if (!o.due && ui.view === "tomorrow") o.due = ymd(addDays(new Date(),1));
    if (ui.view.startsWith("tag:") && !o.tags.includes(ui.view.slice(4))) o.tags.push(ui.view.slice(4));
    d.tasks.push({id:uid(), title:o.title, desc:"", status:"todo", due:o.due, time:o.time, priority:o.priority, tags:o.tags, list:o.list, rep:o.rep, subs:[], created:now(), updated:now()});
    log("Tasks","created",o.title); await save(); qa.value = ""; skip.clear(); preview(); draw(); renderNavCounts(); toast("Added");
  };
  const search = h("input",{type:"search", placeholder:"Search tasks or #tag", "aria-label":"Search tasks", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  const navBox = h("div",{class:"row", style:"gap:.35rem;margin-bottom:.75rem"});
  function renderNavCounts(){
    navBox.replaceChildren(...[viewBtn("today","Today"), viewBtn("tomorrow","Tomorrow"), viewBtn("week","Next 7 days"), viewBtn("inbox","Inbox"),
      d.lists.map(l => viewBtn("list:"+l.id, l.name, l.color)),
      h("button",{class:"btn sm ghost", type:"button", onclick:() => editList(null)},"+ List"),
      tags.map(g => viewBtn("tag:"+g, "#"+g)), viewBtn("all","All"), viewBtn("done","Completed")].flat());
  }
  renderNavCounts();
  const matches = x => { const q = ui.q.trim().toLowerCase(); return !q || [x.title, x.desc, ...(x.tags||[]).map(s => "#"+s), ...(x.subs||[]).map(s => s.text)].some(s => (s||"").toLowerCase().includes(q)); };
  function draw(){
    const after = () => { draw(); renderNavCounts(); };
    if (ui.layout === "board"){
      const vis = x => matches(x) && (inView(x, ui.view) || (x.status === "done" && inView(Object.assign({}, x, {status:"todo"}), ui.view)));
      body.replaceChildren(h("div",{class:"board"}, STATUSES.map(([st, label]) => {
        const items = d.tasks.filter(x => x.status === st && vis(x)).sort(st==="done" ? (a,b) => (b.doneAt||0)-(a.doneAt||0) : byDue).slice(0, st==="done" ? 30 : 500);
        return h("section",{class:"col", "aria-label":label}, h("h3",null, h("span",null,label), h("span",{class:"muted"}, items.length)), items.map(x => taskRow(x, after)));
      })));
    } else if (ui.layout === "matrix"){
      const soon = ymd(addDays(new Date(),1));
      const items = d.tasks.filter(x => x.status !== "done" && inView(x, ui.view === "done" ? "all" : ui.view) && matches(x));
      const quad = (title, hint, f, color) => h("section",{class:"col", "aria-label":title}, h("h3",{style:`color:${color}`}, h("span",null,title), h("span",{class:"muted"}, items.filter(f).length)), h("div",{class:"hint", style:"margin:-.4rem 0 .5rem"}, hint), items.filter(f).sort(byDue).map(x => taskRow(x, after)));
      const urg = x => !!x.due && x.due <= soon, imp = x => x.priority === "high" || x.priority === "med";
      body.replaceChildren(h("div",{class:"grid g2"},
        quad("Do first","Important and due soon", x => imp(x) && urg(x), "var(--p-high)"),
        quad("Schedule","Important, not urgent", x => imp(x) && !urg(x), "var(--p-low)"),
        quad("Quick wins","Urgent, less important", x => !imp(x) && urg(x), "var(--p-med)"),
        quad("Later","Neither", x => !imp(x) && !urg(x), "var(--muted)")));
    } else {
      const items = d.tasks.filter(x => inView(x, ui.view) && matches(x));
      if (ui.view === "done"){
        items.sort((a,b) => (b.doneAt||0)-(a.doneAt||0));
        return body.replaceChildren(items.length ? h("div",null, items.slice(0,300).map(x => taskRow(x, after))) : h("div",{class:"empty"},"Nothing completed yet."));
      }
      const t = todayStr(), tm = ymd(addDays(new Date(),1)), wk = ymd(addDays(new Date(),7));
      const groups = [["Overdue", x => x.due && x.due < t], ["Today", x => x.due === t], ["Tomorrow", x => x.due === tm], ["Next 7 days", x => x.due > tm && x.due <= wk], ["Later", x => x.due > wk], ["No date", x => !x.due]];
      const out = groups.map(([g, f]) => { const xs = items.filter(f).sort(byDue); return xs.length ? h("div",{style:"margin-bottom:1rem"}, h("h3",{class:g==="Overdue" ? "" : "muted", style: g==="Overdue" ? "color:var(--danger)" : ""}, `${g} · ${xs.length}`), xs.map(x => taskRow(x, after))) : null; }).filter(Boolean);
      const doneToday = d.tasks.filter(x => x.status === "done" && x.doneAt && ymd(new Date(x.doneAt)) === t && inView(Object.assign({}, x, {status:"todo"}), ui.view) && matches(x));
      body.replaceChildren(out.length ? h("div",null, out) : h("div",{class:"empty"}, ui.view === "today" ? "Nothing due today. Add something above, or enjoy the free time." : "No tasks here."),
        doneToday.length ? h("details",{style:"margin-top:.5rem"}, h("summary",{class:"muted small", style:"cursor:pointer"}, `Completed today · ${doneToday.length}`), doneToday.map(x => taskRow(x, after))) : null);
    }
  }
  draw();
  const curList = ui.view.startsWith("list:") ? listById(ui.view.slice(5)) : null;
  return h("div",null,
    head(viewLabel(ui.view),
      curList ? h("button",{class:"btn sm", type:"button", onclick:() => editList(curList)},"Edit list") : null,
      h("div",{class:"seg", role:"group", "aria-label":"Layout"}, [["list","List"],["board","Board"],["matrix","Matrix"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String(ui.layout===v), onclick:() => { ui.layout = v; lsSet("klepsydra.taskLayout", v); render(); }}, l))),
      h("button",{class:"btn primary", type:"button", onclick:() => editTask(null, () => render(), ui.view.startsWith("list:") ? {list:ui.view.slice(5)} : ui.view === "today" ? {due:todayStr()} : null)},"+ Task")),
    navBox,
    h("form",{class:"card", style:"margin-bottom:1rem;padding:.75rem", onsubmit:addQuick}, h("div",{class:"row", style:"flex-wrap:nowrap"}, h("div",{class:"grow"}, qa), h("button",{class:"btn primary", type:"submit"},"Add")), chipsRow),
    h("div",{class:"toolbar"}, search), body);
}
function editList(L){
  const isNew = !L; L = L || {name:"", color:FOLDER_COLORS[S.d.lists.length % FOLDER_COLORS.length]};
  openDialog(close => {
    const name = h("input",{value:L.name, required:true, placeholder:"e.g. School, Freelance, Groceries"});
    let color = L.color;
    const sw = h("div",{class:"row"}, FOLDER_COLORS.map(c => h("button",{class:"swatch", type:"button", style:`background:${c}`, "aria-label":"Color "+c, "aria-pressed":String(c===color), onclick:e => { color = c; sw.querySelectorAll(".swatch").forEach(b => b.setAttribute("aria-pressed", String(b===e.currentTarget))); }})));
    return h("form",{onsubmit: async e => {
        e.preventDefault(); if (!name.value.trim()) return;
        Object.assign(L, {name:name.value.trim(), color});
        if (isNew){ L.id = uid(); S.d.lists.push(L); log("Tasks","created","List "+L.name); S.ui.view = "list:"+L.id; } else log("Tasks","updated","List "+L.name);
        await save(); close(); render();
      }},
      h("h2",null, isNew ? "New list" : "Edit list"), field("Name", name), h("label",null,"Color"), sw,
      h("div",{class:"row", style:"margin-top:1.25rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => {
          const moved = S.d.tasks.filter(x => x.list === L.id).map(x => x.id);
          for (const x of S.d.tasks) if (x.list === L.id) x.list = "";
          S.ui.view = "inbox"; close();
          await removeWithUndo("lists", L, "List "+L.name, "Tasks", () => { for (const x of S.d.tasks) if (moved.includes(x.id)) x.list = L.id; }, moved.length ? `Its ${moved.length} task(s) moved to the Inbox.` : ""); }},"Delete list") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}
function editTask(x, after, preset){
  const isNew = !x; x = x || Object.assign({title:"", desc:"", status:"todo", due:"", time:"", priority:"", tags:[], list:"", rep:"", subs:[]}, preset||{});
  const subs = JSON.parse(JSON.stringify(x.subs || []));
  openDialog(close => {
    const title = h("input",{value:x.title, required:true, placeholder:"What needs doing?"});
    const desc = h("textarea",null, x.desc||"");
    const status = h("select",null, STATUSES.map(([v,l]) => opt(v,l,x.status===v)));
    const due = h("input",{type:"date", value:x.due||""});
    const time = h("input",{type:"time", value:x.time||""});
    const rep = h("select",null, Object.entries(REP).map(([v,l]) => opt(v,l,(x.rep||"")===v)));
    const prio = h("select",null, PRIOS.map(([v,l]) => opt(v,l,(x.priority||"")===v)));
    const list = h("select",null, opt("", "Inbox (no list)", !x.list), S.d.lists.map(l => opt(l.id, l.name, x.list===l.id)));
    const tags = h("input",{value:(x.tags||[]).join(", "), placeholder:"e.g. school, client"});
    const subBox = h("div");
    const drawSubs = () => subBox.replaceChildren(...subs.map(s => h("div",{class:"row", style:"flex-wrap:nowrap;margin:.25rem 0"},
      h("input",{type:"checkbox", checked:s.done, "aria-label":"Done", onchange:e => s.done = e.target.checked}),
      h("input",{value:s.text, "aria-label":"Checklist item", oninput:e => s.text = e.target.value, style:s.done ? "text-decoration:line-through" : ""}),
      h("button",{class:"btn sm ghost", type:"button", "aria-label":"Remove item", onclick:() => { subs.splice(subs.indexOf(s),1); drawSubs(); }},"✕"))));
    drawSubs();
    const newSub = h("input",{placeholder:"Add a step and press Enter", "aria-label":"New checklist item", onkeydown:e => { if (e.key === "Enter"){ e.preventDefault(); const v = newSub.value.trim(); if (v){ subs.push({id:uid(), text:v, done:false}); newSub.value = ""; drawSubs(); } } }});
    return h("form",{onsubmit: async e => {
        e.preventDefault(); if (!title.value.trim()) return title.focus();
        const st = status.value;
        Object.assign(x, {title:title.value.trim(), desc:desc.value, due:due.value, time:time.value, rep:rep.value, priority:prio.value, list:list.value, tags:tagsOf(tags.value), subs:subs.filter(s => s.text.trim()), updated:now()});
        if (x.rep && !x.due) x.due = todayStr();
        if (isNew){ x.id = uid(); x.created = now(); x.status = st; if (st==="done") x.doneAt = now(); S.d.tasks.push(x); log("Tasks","created",x.title); }
        else { setStatus(x, st); log("Tasks","updated",x.title); }
        await save(); close(); (after||render)(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add task" : "Edit task"),
      field("Task", title), field("Notes", desc),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:0 .75rem"}, field("Due date", due), field("Time (reminds you)", time), field("Repeat", rep), field("Priority", prio), field("List", list), field("Status", status)),
      field("Tags", tags, "Separate with commas"),
      h("label",null,"Checklist"), subBox, newSub,
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("tasks", x, x.title, "Tasks", null, "", after); }},"Delete") : null,
        !isNew && x.status !== "done" ? h("button",{class:"btn", type:"button", onclick:() => { close(); F.task = x.id; go("focus"); }},"⏳ Focus on this") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= REMINDERS ================= */
// Tasks with a due date and a time get a reminder from the operating system.
// Android: scheduled with Android itself, so it arrives even when the app is closed.
// Windows: the Rust side keeps {id, fire_at, label} in reminders.json (outside the vault) and pops it up
// while Klepsydra is running, including when it's closed to the tray.
// The reminder text is generic unless the person chooses to show task names (they'd sit unencrypted in that file / the OS).
const REM_SEEN = "klepsydra.remSeen", REM_IDS = "klepsydra.remIds", REM_MAX = 60;
const reminded = new Set();
const remTitles = () => S.d?.settings.remText === "title";
const fireAt = x => (x.status !== "done" && x.due && x.time) ? new Date(x.due + "T" + x.time).getTime() : 0;
const remLabel = x => remTitles() ? x.title : "You have a task due now. Open Klepsydra to see it.";
async function notifyOk(){
  try { let ok = await isPermissionGranted(); if (!ok) ok = (await requestPermission()) === "granted"; return ok; } catch { return false; }
}
// 32-bit id for Android from the task id and time, so the same reminder keeps the same id.
function remNum(str){ let h = 0x811c9dc5; for (let i = 0; i < str.length; i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 1) || 1; }
function upcomingReminders(){
  const t = Date.now();
  return (S.d?.tasks || []).map(x => ({x, at:fireAt(x)})).filter(r => r.at > t).sort((a,b) => a.at - b.at).slice(0, REM_MAX)
    .map(({x, at}) => ({id:x.id, fire_at:at, label:remLabel(x)}));
}
let remT, remLast = "";
function scheduleReminders(){ clearTimeout(remT); remT = setTimeout(syncReminders, 400); }
async function syncReminders(){
  if (!S.d) return;
  const items = upcomingReminders(), sig = JSON.stringify(items);
  if (sig === remLast) return; remLast = sig;
  try {
    if (IS_ANDROID){
      let old = []; try { old = JSON.parse(lsGet(REM_IDS)) || []; } catch {}
      if (old.length) await cancelNotifications(old).catch(() => {});
      if (items.length && !(await notifyOk())) return;
      const ids = [];
      for (const r of items){ const id = remNum(r.id + r.fire_at); ids.push(id);
        sendNotification({id, title:"Klepsydra reminder", body:r.label, schedule:Schedule.at(new Date(r.fire_at), false, true)}); }
      lsSet(REM_IDS, JSON.stringify(ids));
    } else {
      if (items.length) await notifyOk();
      await api("reminders_set", {items});
    }
  } catch (e) { remLast = ""; console.warn("reminders", e); }
}
// In-app ping while unlocked (the OS notification is handled above). Also notes the last time this device
// was awake to show reminders, so unlocking can list the ones that went by while it wasn't.
function remindCheck(){
  lsSet(REM_SEEN, String(Date.now()));
  if (!S.d) return;
  const n = new Date(), k = todayStr(), hm = pad(n.getHours())+":"+pad(n.getMinutes());
  for (const x of S.d.tasks){
    if (x.status !== "done" && x.due === k && x.time === hm && !reminded.has(x.id+k+hm)){
      reminded.add(x.id+k+hm); beep(); toast("⏰ "+x.title);
    }
  }
}
setInterval(remindCheck, 20000);
function missedReminders(){
  const t = Date.now(), since = Math.max(+lsGet(REM_SEEN) || 0, t - 864e5);
  return S.d.tasks.map(x => ({x, at:fireAt(x)})).filter(r => r.at > since && r.at <= t).sort((a,b) => a.at - b.at).map(r => r.x);
}
function showMissed(){
  const xs = missedReminders(); lsSet(REM_SEEN, String(Date.now()));
  if (!xs.length || $("dlg").open) return;
  openDialog(close => h("div",null,
    h("h2",null, xs.length === 1 ? "A reminder went by" : `${xs.length} reminders went by`),
    h("p",{class:"small muted"},"These were due while Klepsydra was closed or locked, and aren't done yet."),
    h("div",null, xs.slice(0,12).map(x => h("div",{class:"row", style:"padding:.35rem 0;border-bottom:1px solid var(--line)"},
      h("span",{class:"grow"}, x.title), h("span",{class:"small muted"}, dueText(x.due, x.time)),
      h("button",{class:"btn sm", type:"button", onclick: async e => { setStatus(x, "done"); await save(); e.currentTarget.replaceWith(h("span",{class:"small muted"},"Done ✓")); bump(); }},"Done")))),
    h("div",{class:"row", style:"justify-content:flex-end;margin-top:.75rem"},
      h("button",{class:"btn", type:"button", onclick:() => { close(); go("tasks"); }},"Open Tasks"),
      h("button",{class:"btn primary", type:"button", onclick:() => { close(); render(); }},"OK"))));
}
async function setTrayClose(){ if (!IS_ANDROID) try { await api("set_close_to_tray", {on: prefs.trayClose !== false}); } catch {} }
function remindersSection(sec){
  const d = S.d;
  const seg = h("div",{class:"seg", role:"group", "aria-label":"Reminder text"},
    [["generic","Just \"a task is due\""],["title","The task's name"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String((d.settings.remText||"generic")===v),
      onclick: async () => { d.settings.remText = v; await save(); remLast = ""; scheduleReminders(); render(); }}, l)));
  const tray = prefs.trayClose !== false;
  return sec("Reminders",
    h("p",{class:"small", style:"margin-top:0"}, "Tasks with a date and a time remind you then. ",
      IS_ANDROID ? "Android delivers them even when the app is closed." : "On this PC they pop up while Klepsydra is running: open, minimised or in the tray (next to the clock)."),
    h("label",null,"What the reminder shows"), seg,
    h("p",{class:"hint"}, (d.settings.remText||"generic") === "generic"
      ? "Others glancing at your screen only see that something is due."
      : "Task names will show on your lock screen and are kept unencrypted with the upcoming reminders on this device."),
    IS_ANDROID ? null : h("div",{class:"row", style:"margin-top:.75rem"}, h("span",{class:"grow"},"Keep running in the tray when I close the window"),
      h("button",{class:"btn sm"+(tray ? "" : " primary"), type:"button", onclick: async () => { prefs.trayClose = !tray; savePrefs(); await setTrayClose(); render(); }}, tray ? "Turn off" : "Turn on")),
    IS_ANDROID || tray ? null : h("p",{class:"hint", style:"color:var(--danger)"},"With this off, closing the window quits Klepsydra and reminders won't pop up."),
    h("div",{class:"row", style:"margin-top:.75rem"}, h("button",{class:"btn sm", type:"button", onclick: testReminder},"Send a test reminder")));
}
async function testReminder(){
  if (!(await notifyOk())) return toast("Notifications are turned off for Klepsydra in your system settings.");
  const at = Date.now() + 10000, body = "This is a test reminder from Klepsydra.";
  try {
    if (IS_ANDROID) sendNotification({id:remNum("test"+at), title:"Klepsydra reminder", body, schedule:Schedule.at(new Date(at), false, true)});
    else await api("reminders_test", {item:{id:"test", fire_at:at, label:body}});
    toast("A test reminder will pop up in about 10 seconds.");
  } catch (e) { toast("Couldn't schedule it: " + (errText(e) || "")); }
}

/* ================= IMPORT FROM THE KLEPSYDRA WEB APP ================= */
function importKlepsydraWeb(){
  pickFile(".json,application/json", async file => {
    let k; try { k = JSON.parse(await file.text()); } catch { return toast("That file isn't Klepsydra to-do data."); }
    if (k && k.klepsydra && typeof k.klepsydra === "object") k = k.klepsydra;
    if (!k || !Array.isArray(k.tasks)) return toast("That file isn't Klepsydra to-do data.");
    const d = S.d, have = col => new Set(d[col].map(x => x.id)); let n = 0;
    const lists = have("lists");
    for (const l of k.lists||[]) if (!lists.has(l.id)){ d.lists.push({id:l.id, name:l.name, color:l.color || FOLDER_COLORS[0]}); n++; }
    const tasks = have("tasks"), validList = id => d.lists.some(l => l.id === id) ? id : "";
    for (const t of k.tasks) if (!t.deleted && !tasks.has(t.id)){
      d.tasks.push({id:t.id, title:t.title||"Untitled", desc:t.notes||"", status:t.done ? "done" : "todo", doneAt:t.doneAt||null, due:t.due||"", time:t.time||"",
        priority:({3:"high",2:"med",1:"low"})[t.pri]||"", tags:t.tags||[], list:validList(t.list), rep:t.rep||"",
        subs:(t.subs||[]).map(s => ({id:s.id||uid(), text:s.t ?? s.text ?? "", done:!!(s.d ?? s.done)})), created:t.created||now(), updated:now()}); n++;
    }
    const habits = have("habits");
    for (const x of k.habits||[]) if (!habits.has(x.id)){ d.habits.push({id:x.id, name:x.name, log:x.log||{}, created:now()}); n++; }
    for (const f of k.focus||[]) { d.focus.push({id:uid(), at:f.at, mins:f.mins, task:f.task||""}); n++; }
    log("Data","imported",`${n} item(s) from the Klepsydra web app`); await save(); render();
    toast(`Imported ${n} item(s) from Klepsydra.`);
  });
}

/* ================= CALENDAR ================= */
function vCalendar(){
  const ui = S.ui; ui.mode ??= "month"; ui.cursor ??= todayStr();
  const c = parseYmd(ui.cursor), t = todayStr();
  const byDay = {};
  for (const x of S.d.tasks) if (x.due) (byDay[x.due] ??= []).push({type:"task", x});
  for (const i of S.d.income) if (i.date) (byDay[i.date] ??= []).push({type:"inc", i});
  for (const sb of S.d.subs) if (sb.active !== false && sb.next) (byDay[sb.next] ??= []).push({type:"sub", sb});
  const evs = ds => (byDay[ds]||[]).map(e => e.type==="sub"
    ? h("div",{class:"ev", style:"background:transparent;color:var(--p-med);font-weight:600", title:e.sb.name+" renews", onclick:ev => { ev.stopPropagation(); editSub(e.sb); }}, "↻ "+e.sb.name)
    : e.type==="task"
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
    body, h("p",{class:"hint"},"Tap a day to add a task due that day. Income shows in green, subscription renewals in orange."));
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
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("income", i, "Income from "+i.source, "Income"); }},"Delete") : null,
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
          const moved = [...S.d.logins, ...S.d.notes].filter(x => x.folderId === f.id).map(x => x.id);
          for (const x of [...S.d.logins, ...S.d.notes]) if (x.folderId === f.id) x.folderId = "";
          close();
          await removeWithUndo("folders", f, "Folder "+f.name, "Folders", () => { for (const x of [...S.d.logins, ...S.d.notes]) if (moved.includes(x.id)) x.folderId = f.id; }, moved.length ? "Items inside stay, just without a folder." : ""); }},"Delete") : null,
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
  return h("div",null, head("Activity log", items.length ? h("button",{class:"btn danger", type:"button", onclick: async () => { const old = S.d.log; S.d.log = []; await save(); render(); undoBar("Activity log cleared", async () => { S.d.log = [...S.d.log, ...old].slice(0,400); await save(); render(); }); }},"Clear log") : null),
    items.length ? h("div",{class:"card"}, h("ul",{class:"list"}, items.map(e => h("li",{class:"li"},
      h("div",{class:"av", style:"background:var(--accent-soft);color:var(--ink)"}, icons[e.act]||"•"),
      h("div",{class:"grow"}, h("div",null, h("strong",null, e.mod), " · ", e.act, e.name ? h("span",null," · ", e.name) : null), h("div",{class:"meta"}, fmtTime(e.t))))))) : h("div",{class:"empty"},"No activity yet."));
}

/* ================= FOCUS (Pomodoro + stopwatch) ================= */
// Timer state lives outside the vault so it keeps running while you switch screens.
const F = {mode:"pomo", phase:"work", run:false, end:0, rem:null, start:0, acc:0, task:"", endedAt:0};
let actx = null;
function beep(){
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    [0,.35,.7].forEach(t => { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(.2, actx.currentTime+t); g.gain.exponentialRampToValueAtTime(.001, actx.currentTime+t+.3); o.start(actx.currentTime+t); o.stop(actx.currentTime+t+.3); });
  } catch {}
}
const pomoMins = () => (F.phase === "work" ? S.d.settings.pomo : S.d.settings.brk);
const fLeft = () => F.run ? Math.max(0, F.end - now()) : (F.rem ?? pomoMins()*60000);
const fElapsed = () => F.acc + (F.run ? now() - F.start : 0);
function recordFocus(mins){
  if (!S.d || mins < 1) return;
  S.d.focus.push({id:uid(), at:now(), mins, task:F.task||""});
  if (S.d.focus.length > 3000) S.d.focus.splice(0, S.d.focus.length - 3000);
  const t = S.d.tasks.find(x => x.id === F.task);
  log("Focus","completed", `${mins} min${t ? " · "+t.title : ""}`);
  save();
}
function tickFocus(){
  if (!S.d) return;
  if (F.run && F.mode === "pomo" && now() >= F.end){
    if (F.phase === "work"){ recordFocus(S.d.settings.pomo); F.phase = "break"; toast(`Focus done. Take a ${S.d.settings.brk} minute break.`); }
    else { F.phase = "work"; toast("Break over. Ready when you are."); }
    F.run = false; F.rem = null; F.endedAt = now(); beep(); bump();
    if (S.view === "focus") render();
  }
  const el = document.getElementById("fTime"); if (!el) return;
  let ms, frac;
  if (F.mode === "pomo"){ ms = fLeft(); frac = 1 - ms/(pomoMins()*60000); $("fPh").textContent = F.phase==="work" ? (F.run ? "Focusing" : "Ready to focus") : (F.run ? "On a break" : "Break time"); }
  else { ms = fElapsed(); frac = (ms % 3600000)/3600000; $("fPh").textContent = F.run ? "Counting up" : "Stopwatch"; }
  const s = Math.round(ms/1000);
  el.textContent = (s >= 3600 ? Math.floor(s/3600)+":" : "") + pad(Math.floor(s/60)%60) + ":" + pad(s%60);
  $("fArc").setAttribute("stroke-dashoffset", String(565.5*(1-Math.max(0,Math.min(1,frac)))));
  $("fGo").textContent = F.run ? "Pause" : "Start";
}
setInterval(tickFocus, 500);
function vFocus(){
  const d = S.d, t = todayStr();
  const today = d.focus.filter(f => ymd(new Date(f.at)) === t), mins = today.reduce((a,f)=>a+f.mins,0);
  const wkStart = ymd(addDays(new Date(), -6)), week = d.focus.filter(f => ymd(new Date(f.at)) >= wkStart).reduce((a,f)=>a+f.mins,0);
  const all = d.focus.reduce((a,f)=>a+f.mins,0);
  const hm = m => m >= 60 ? `${Math.floor(m/60)}h ${m%60}m` : `${m}m`;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns,"svg"); svg.setAttribute("viewBox","0 0 200 200"); svg.setAttribute("aria-hidden","true");
  for (const [id,stroke] of [["","var(--line)"],["fArc","var(--accent)"]]){
    const c = document.createElementNS(ns,"circle");
    Object.entries({cx:100, cy:100, r:90, fill:"none", stroke, "stroke-width":10}).forEach(([k,v]) => c.setAttribute(k,v));
    if (id){ c.id = id; c.setAttribute("stroke-linecap","round"); c.setAttribute("stroke-dasharray","565.5"); c.setAttribute("stroke-dashoffset","565.5"); c.setAttribute("transform","rotate(-90 100 100)"); }
    svg.append(c);
  }
  const taskSel = h("select",{"aria-label":"Focus on task", style:"width:auto;max-width:100%", onchange:e => F.task = e.target.value},
    opt("", "Focus on… (optional)", !F.task), d.tasks.filter(x => x.status !== "done").map(x => opt(x.id, x.title, F.task===x.id)));
  const go = () => {
    if (F.mode === "pomo"){
      if (F.run){ F.rem = F.end - now(); F.run = false; }
      else { F.end = now() + (F.rem ?? pomoMins()*60000); F.rem = null; F.run = true; }
    } else {
      if (F.run){ F.acc += now() - F.start; F.run = false; } else { F.start = now(); F.run = true; }
    }
    tickFocus();
  };
  const stop = () => {
    if (F.mode === "pomo"){ F.run = false; F.rem = null; F.phase = "work"; }
    else { const m = Math.floor(fElapsed()/60000); F.run = false; F.acc = 0; if (m >= 1){ recordFocus(m); toast(`Saved ${m} min of focus.`); } else toast("Less than a minute, not saved."); }
    render();
  };
  const skip = () => { F.run = false; F.rem = null; F.phase = F.phase === "work" ? "break" : "work"; render(); };
  const sel = (vals, cur, onch) => h("select",{style:"width:auto", onchange:e => { onch(+e.target.value); }}, vals.map(v => opt(String(v), v+" min", v===cur)));
  const node = h("div",null, head("Focus"),
    h("div",{class:"card", style:"max-width:560px;margin:0 auto;display:flex;flex-direction:column;align-items:center;gap:1rem"},
      h("div",{class:"seg", role:"group", "aria-label":"Timer mode"}, [["pomo","Pomodoro"],["watch","Stopwatch"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String(F.mode===v), onclick:() => { if (F.run) return toast("Pause or stop the timer first."); F.mode = v; render(); }}, l))),
      h("div",{style:"position:relative;width:min(240px,70vw);aspect-ratio:1"}, svg,
        h("div",{style:"position:absolute;inset:0;display:grid;place-items:center;text-align:center"}, h("div",null, h("div",{id:"fTime", style:"font-size:2.6rem;font-weight:700;font-variant-numeric:tabular-nums"},"25:00"), h("div",{id:"fPh", class:"muted small"})))),
      taskSel,
      h("div",{class:"row", style:"justify-content:center"},
        h("button",{class:"btn primary", id:"fGo", type:"button", onclick:go},"Start"),
        h("button",{class:"btn", type:"button", onclick:stop}, F.mode==="pomo" ? "Reset" : "Stop & save"),
        F.mode==="pomo" ? h("button",{class:"btn", type:"button", onclick:skip}, F.phase==="work" ? "Skip to break" : "Skip break") : null),
      F.mode==="pomo" ? h("div",{class:"row small muted", style:"justify-content:center"}, "Focus", sel([15,20,25,30,45,50,60,90], d.settings.pomo, async v => { d.settings.pomo = v; F.rem = null; await save(); render(); }),
        "Break", sel([3,5,10,15,20], d.settings.brk, async v => { d.settings.brk = v; F.rem = null; await save(); render(); })) : null),
    h("div",{class:"grid g4", style:"margin:1rem 0"},
      h("div",{class:"card stat"}, h("div",{class:"n"}, today.length), h("div",{class:"l"},"Sessions today")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, hm(mins)), h("div",{class:"l"},"Focus today")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, hm(week)), h("div",{class:"l"},"Last 7 days")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, hm(all)), h("div",{class:"l"},"All time"))),
    today.length ? h("div",{class:"card"}, h("h2",null,"Today's sessions"), h("ul",{class:"list"}, today.slice().reverse().map(f => { const tk = d.tasks.find(x => x.id === f.task);
      return h("li",{class:"li"}, h("span",{"aria-hidden":"true"},"⏳"), h("div",{class:"grow"}, h("div",{class:"name"}, tk ? tk.title : "Focus"), h("div",{class:"meta"}, new Date(f.at).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})+" · "+f.mins+" min"))); }))) : null);
  setTimeout(tickFocus, 0);
  return node;
}

/* ================= HABITS ================= */
// Week runs Monday to Saturday by default (Sunday is a rest day that never breaks a streak).
const habitWeek = () => S.d.settings.habitWeek === 7 ? 7 : 6;
const isRest = day => habitWeek() === 6 && parseYmd(day).getDay() === 0;
const hGoal = x => Math.max(1, +x.goal || 1);
const hCount = (x, day) => +x.log[day] || 0;           // older entries store 1
const hDone = (x, day) => hCount(x, day) >= hGoal(x);
const mondayOf = d => { const x = new Date(d); x.setHours(0,0,0,0); x.setDate(x.getDate() - (x.getDay()+6)%7); return x; };
function streak(x){
  let d = new Date(); const t = ymd(d);
  if (isRest(t) || !hDone(x, t)) d = addDays(d, -1);
  let n = 0;
  for (let i = 0; i < 4000; i++, d = addDays(d, -1)){ const s = ymd(d); if (isRest(s)) continue; if (!hDone(x, s)) break; n++; }
  return n;
}
function bestStreak(x){
  const ds = Object.keys(x.log).filter(s => hDone(x, s)).sort(); if (!ds.length) return 0;
  let best = 0, cur = 0; const t = todayStr();
  for (let d = parseYmd(ds[0]); ymd(d) <= t; d = addDays(d, 1)){ const s = ymd(d); if (isRest(s)) continue; if (hDone(x, s)){ cur++; best = Math.max(best, cur); } else if (s !== t) cur = 0; }
  return best;
}
async function setHabit(x, day, n){
  const was = hDone(x, day);
  n = Math.max(0, Math.min(hGoal(x), n)); x.updated = now();
  if (n) x.log[day] = n; else delete x.log[day];
  if (!was && hDone(x, day) && day === todayStr()) log("Habits","completed",x.name);
  await save();
}
// One tap: add one until the goal, tap again when it's done to take one back (undo).
const tapHabit = (x, day) => setHabit(x, day, hDone(x, day) ? hCount(x, day) - 1 : hCount(x, day) + 1);
const toggleHabit = tapHabit;
function ring(x, day, size){
  const g = hGoal(x), c = hCount(x, day), done = c >= g, r = 15.5, len = 2*Math.PI*r, frac = Math.min(1, c/g);
  return h("span",{class:"ring"+(done ? " done" : ""), "aria-hidden":"true", style:`width:${size}px;height:${size}px`, html:
    `<svg viewBox="0 0 36 36" width="${size}" height="${size}"><circle cx="18" cy="18" r="${r}" fill="none" stroke="var(--line)" stroke-width="3"/>`+
    (frac ? `<circle cx="18" cy="18" r="${r}" fill="${done ? "var(--accent)" : "none"}" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${len*frac} ${len}" transform="rotate(-90 18 18)"/>` : "")+
    (done ? `<path d="M11.5 18.5l4.5 4.5 8.5-9" fill="none" stroke="var(--accent-ink)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` : "")+`</svg>`});
}
function vHabits(){
  const d = S.d, ui = S.ui, t = todayStr();
  ui.wk ??= 0;
  const mon = addDays(mondayOf(new Date()), ui.wk*7);
  const days = [...Array(habitWeek())].map((_,i) => ymd(addDays(mon, i)));
  const range = `${parseYmd(days[0]).toLocaleDateString(undefined,{month:"short",day:"numeric"})} – ${parseYmd(days.at(-1)).toLocaleDateString(undefined,{month:"short",day:"numeric"})}`;
  const rest = isRest(t), doneToday = d.habits.filter(x => hDone(x, t)).length, total = d.habits.length;
  const weekLbl = ui.wk === 0 ? "This week" : ui.wk === -1 ? "Last week" : ui.wk === 1 ? "Next week" : range;
  const dayHead = h("div",{class:"hweek"}, days.map(day => { const dt = parseYmd(day);
    return h("div",{class:"hday"+(day===t ? " today" : "")}, h("span",null, dt.toLocaleDateString(undefined,{weekday:"short"})), h("b",null, dt.getDate())); }));
  const summary = h("div",{class:"card hsum"},
    h("div",{class:"row"},
      h("button",{class:"iconbtn", type:"button", "aria-label":"Previous week", onclick:() => { ui.wk--; render(); }}, "‹"),
      h("div",{class:"grow", style:"text-align:center"}, h("div",{style:"font-weight:650"}, weekLbl), h("div",{class:"small muted"}, range)),
      h("button",{class:"iconbtn", type:"button", "aria-label":"Next week", onclick:() => { ui.wk++; render(); }}, "›")),
    total ? h("div",{style:"margin-top:.6rem"},
      h("div",{class:"row small"}, h("span",{class:"grow"}, rest ? "Sunday is a rest day. Your streaks are safe today." : `Today: ${doneToday} of ${total} done`), rest ? null : h("b",null, Math.round(doneToday/total*100)+"%")),
      rest ? null : h("div",{class:"meter", style:"margin-top:.35rem"}, h("i",{style:`width:${doneToday/total*100}%;background:var(--accent)`}))) : null,
    ui.wk !== 0 ? h("div",{style:"text-align:center;margin-top:.5rem"}, h("button",{class:"btn sm ghost", type:"button", onclick:() => { ui.wk = 0; render(); }},"Back to this week")) : null);
  const row = x => {
    const g = hGoal(x), c = hCount(x, t), canToday = !rest;
    return h("div",{class:"card habit"},
      h("div",{class:"row", style:"flex-wrap:nowrap"},
        h("button",{class:"hbig", type:"button", disabled: canToday ? null : true, "aria-label": `${x.name}: ${g > 1 ? `${c} of ${g}` : hDone(x,t) ? "done" : "not done"} today`, title: canToday ? (hDone(x,t) ? "Tap to undo" : g > 1 ? "Tap to add one" : "Tap when done") : "Rest day",
          onclick: async () => { await tapHabit(x, t); render(); }}, ring(x, t, 46), g > 1 ? h("span",{class:"hcount"}, `${c}/${g}`) : null),
        h("div",{class:"grow"}, h("div",{class:"name"}, x.name),
          h("div",{class:"meta"}, `🔥 ${streak(x)} day streak · best ${bestStreak(x)}`, g > 1 ? ` · ${g}× a day` : "")),
        g > 1 && c > 0 && !hDone(x,t) ? h("button",{class:"btn sm ghost", type:"button", "aria-label":"Take one back", onclick: async () => { await setHabit(x, t, c-1); render(); }},"−1") : null,
        h("button",{class:"iconbtn", type:"button", "aria-label":`Edit ${x.name}`, title:"Edit", onclick:() => editHabit(x), html:svgIcon("settings", 18)})),
      h("div",{class:"hweek cells"}, days.map(day => {
        const future = day > t, off = isRest(day);
        return h("button",{type:"button", class:"hcell"+(day===t ? " today" : ""), disabled: future || off ? true : null,
          "aria-label": `${x.name}, ${parseYmd(day).toLocaleDateString(undefined,{weekday:"long", month:"short", day:"numeric"})}: ${hCount(x,day)} of ${g}`,
          onclick: async () => { await tapHabit(x, day); render(); }}, future ? h("span",{class:"hdot"}) : ring(x, day, 26));
      })));
  };
  const weekSeg = h("div",{class:"row small muted", style:"justify-content:center;margin-top:1rem"}, "Week:",
    h("div",{class:"seg", role:"group", "aria-label":"Habit week"}, [[6,"Mon–Sat"],[7,"Mon–Sun"]].map(([v,l]) => h("button",{type:"button", "aria-pressed":String(habitWeek()===v), onclick: async () => { d.settings.habitWeek = v; await save(); render(); }}, l))));
  return h("div",{class:"habits", style:`--hd:${habitWeek()}`}, head("Habits", h("button",{class:"btn primary", type:"button", onclick:() => editHabit(null)},"+ New habit")),
    summary,
    total ? h("div",null, h("div",{class:"hweek-head"}, dayHead), d.habits.map(row)) :
      h("div",{class:"empty"}, h("p",null,"No habits yet. Add small things you want to do every day, like drinking water or brushing your teeth."),
        h("button",{class:"btn primary", type:"button", onclick:() => editHabit(null)},"+ New habit")),
    weekSeg);
}
function editHabit(x){
  const isNew = !x; x = x || {name:"", goal:1};
  openDialog(close => {
    const name = h("input",{value:x.name, required:true, placeholder:"e.g. Drink water"});
    const goal = h("select",null, [...Array(12)].map((_,i) => opt(String(i+1), i ? `${i+1} times a day` : "Once a day", hGoal(x)===i+1)));
    return h("form",{onsubmit: async e => { e.preventDefault(); const n = name.value.trim(); if (!n) return;
        if (isNew){ S.d.habits.push({id:uid(), name:n, goal:+goal.value, log:{}, created:now(), updated:now()}); log("Habits","created",n); }
        else { x.name = n; x.goal = +goal.value; x.updated = now(); log("Habits","updated",n); }
        await save(); close(); render(); }},
      h("h2",null, isNew ? "New habit" : "Edit habit"), field("Name", name), field("How often", goal, "For things like 8 glasses of water, pick 8 times a day and tap once per glass."),
      h("div",{class:"row", style:"margin-top:1rem"},
        isNew ? null : h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("habits", x, x.name, "Habits"); }},"Delete"),
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"}, isNew ? "Add habit" : "Save")));
  });
}

/* ================= JOURNAL ================= */
const MOODS = [["1","😞","Awful"],["2","🙁","Bad"],["3","😐","Okay"],["4","🙂","Good"],["5","😄","Great"]];
const moodIcon = m => (MOODS.find(x => x[0] === String(m)) || [])[1] || "";
function vJournal(){
  const ui = S.ui; ui.q ??= "";
  const listBox = h("div");
  const search = h("input",{type:"search", placeholder:"Search entries or #tag", "aria-label":"Search journal", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  function draw(){
    const q = ui.q.trim().toLowerCase();
    const items = S.d.journal.filter(j => !q || [j.title, j.body, ...(j.tags||[]).map(t=>"#"+t)].some(s => (s||"").toLowerCase().includes(q))).sort((a,b) => b.date.localeCompare(a.date) || b.created-a.created);
    listBox.replaceChildren(items.length ? h("div",{class:"grid", style:"gap:.5rem"}, items.map(j => h("button",{class:"card clickable", type:"button", style:"text-align:left", onclick:() => editJournal(j)},
      h("div",{class:"row"}, h("span",{style:"font-size:1.3rem"}, moodIcon(j.mood)), h("div",{class:"grow"}, h("div",{class:"name"}, j.title || parseYmd(j.date).toLocaleDateString(undefined,{weekday:"long", month:"long", day:"numeric"})), h("div",{class:"meta"}, fmtDate(j.date)))),
      h("div",{class:"meta", style:"margin-top:.3rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden"}, j.body), h("div",null, tagChips(j.tags)))))
      : h("div",{class:"empty"}, S.d.journal.length ? "Nothing matches." : "No entries yet. Write a few lines about today."));
  }
  draw();
  const wroteToday = S.d.journal.some(j => j.date === todayStr());
  return h("div",null, head("Journal", h("button",{class:"btn primary", type:"button", onclick:() => editJournal(null)}, wroteToday ? "+ New entry" : "+ Write today's entry")),
    h("div",{class:"toolbar"}, search), listBox);
}
function editJournal(j){
  const isNew = !j; j = j || {date:todayStr(), mood:"", title:"", body:"", tags:[]};
  openDialog(close => {
    const date = h("input",{type:"date", value:j.date, required:true});
    let mood = String(j.mood||"");
    const moods = h("div",{class:"row", role:"group", "aria-label":"Mood"}, MOODS.map(([v,ic,l]) => h("button",{type:"button", class:"btn sm", title:l, "aria-label":l, "aria-pressed":String(mood===v), style:"font-size:1.2rem",
      onclick:e => { mood = mood===v ? "" : v; moods.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b===e.currentTarget && mood===v))); }}, ic)));
    const title = h("input",{value:j.title, placeholder:"Optional"});
    const body = h("textarea",{style:"min-height:12rem", placeholder:"How was today? What's on your mind?"}, j.body);
    const tags = h("input",{value:(j.tags||[]).join(", "), placeholder:"e.g. work, family"});
    return h("form",{onsubmit: async e => {
        e.preventDefault(); if (!body.value.trim() && !title.value.trim()) return body.focus();
        Object.assign(j, {date:date.value, mood, title:title.value.trim(), body:body.value, tags:tagsOf(tags.value), updated:now()});
        if (isNew){ j.id = uid(); j.created = now(); S.d.journal.push(j); }
        log("Journal", isNew ? "created" : "updated", fmtDate(j.date)); await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "New journal entry" : "Journal entry"),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Date", date), field("Title", title)),
      h("label",null,"Mood"), moods, field("Entry", body), field("Tags", tags, "Separate with commas"),
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("journal", j, "Journal entry, "+fmtDate(j.date), "Journal"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= BUDGET & EXPENSES ================= */
const EXP_CATS = ["Food","Transport","Bills","Rent","Shopping","Health","School","Family","Fun","Subscriptions","Other"];
function monthKey(d){ return ymd(d).slice(0,7); }
function vBudget(){
  const ui = S.ui; ui.q ??= ""; ui.month ??= monthKey(new Date());
  const d = S.d, cur = d.settings.currency, mk = ui.month, md = parseYmd(mk+"-01");
  const exps = d.expenses.filter(x => x.currency===cur && x.date?.startsWith(mk));
  const spent = exps.reduce((a,x)=>a+x.amount,0);
  const inc = d.income.filter(i => i.currency===cur && i.date?.startsWith(mk)).reduce((a,i)=>a+i.amount,0);
  const byCat = {}; for (const x of exps) byCat[x.category] = (byCat[x.category]||0) + x.amount;
  const totalBudget = Object.values(d.budgets).reduce((a,v)=>a+(+v||0),0);
  const cats = [...new Set([...Object.keys(d.budgets).filter(k => d.budgets[k] > 0), ...Object.keys(byCat)])].sort((a,b) => (byCat[b]||0)-(byCat[a]||0));
  const shiftM = n => { const x = new Date(md); x.setMonth(x.getMonth()+n); ui.month = monthKey(x); render(); };
  const bar = (used, cap) => { const pct = cap ? Math.min(100, used/cap*100) : 0, over = cap && used > cap;
    return h("div",{class:"meter", style:"margin-top:.3rem"}, h("i",{style:`width:${cap ? pct : 0}%;background:${over ? "var(--danger)" : pct > 85 ? "var(--p-med)" : "var(--accent)"}`})); };
  const listBox = h("div");
  const search = h("input",{type:"search", placeholder:"Search item, category or notes", "aria-label":"Search expenses", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  function draw(){
    const q = ui.q.trim().toLowerCase();
    const items = d.expenses.filter(x => x.date?.startsWith(mk) && (!q || [x.item,x.category,x.notes].some(s => (s||"").toLowerCase().includes(q)))).sort((a,b) => (b.date||"").localeCompare(a.date||"") || b.created-a.created);
    listBox.replaceChildren(items.length ? h("div",{class:"card"}, h("ul",{class:"list"}, items.map(x => h("li",{class:"li clickable", onclick:() => editExpense(x)},
      h("div",{class:"grow"}, h("div",{class:"name"}, x.item), h("div",{class:"meta"}, fmtDate(x.date)+" · "+x.category+(x.notes ? " · "+x.notes.slice(0,50) : ""))),
      h("strong",{style:"color:var(--danger)"}, "−"+money(x.amount, x.currency)))))) : h("div",{class:"empty"}, "No expenses this month."));
  }
  draw();
  return h("div",null, head("Budget", h("button",{class:"btn", type:"button", onclick:editBudgets},"Set budgets"), h("button",{class:"btn primary", type:"button", onclick:() => editExpense(null)},"+ Add expense")),
    h("div",{class:"toolbar"},
      h("button",{class:"btn sm", type:"button", "aria-label":"Previous month", onclick:() => shiftM(-1)},"‹"), h("button",{class:"btn sm", type:"button", "aria-label":"Next month", onclick:() => shiftM(1)},"›"),
      h("strong",null, md.toLocaleDateString(undefined,{month:"long", year:"numeric"}))),
    h("div",{class:"grid g4", style:"margin-bottom:1rem"},
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(spent,cur)), h("div",{class:"l"}, totalBudget ? `Spent of ${money(totalBudget,cur)} budget` : "Spent"), totalBudget ? bar(spent,totalBudget) : null),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(inc,cur)), h("div",{class:"l"},"Income")),
      h("div",{class:"card stat"}, h("div",{class:"n", style:`color:${inc-spent >= 0 ? "var(--ok)" : "var(--danger)"}`}, money(inc-spent,cur)), h("div",{class:"l"},"Left over (income − spent)")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(totalBudget ? Math.max(0,totalBudget-spent) : 0,cur)), h("div",{class:"l"},"Budget left"))),
    h("div",{class:"card", style:"margin-bottom:1rem"}, h("h2",null,`By category (${cur})`),
      cats.length ? h("div",{class:"grid", style:"gap:.75rem"}, cats.map(c => { const used = byCat[c]||0, cap = +d.budgets[c]||0;
        return h("div",null, h("div",{class:"row"}, h("span",{class:"grow"}, c), h("span",{class:"small", style: cap && used > cap ? "color:var(--danger);font-weight:600" : ""}, money(used,cur) + (cap ? " / "+money(cap,cur) : ""))), cap ? bar(used,cap) : null); }))
      : h("p",{class:"muted"},"Add an expense or set budgets to see this.")),
    h("div",{class:"toolbar"}, search), listBox);
}
function editExpense(x, preset){
  const isNew = !x; x = x || Object.assign({item:"", amount:0, currency:S.d.settings.currency, category:"Food", date:todayStr(), notes:""}, preset||{});
  openDialog(close => {
    const item = h("input",{value:x.item, required:true, placeholder:"e.g. Groceries, Grab, Meralco"});
    const amount = h("input",{type:"number", step:"0.01", min:"0", inputmode:"decimal", value: isNew && !x.amount ? "" : String(x.amount), required:true});
    const currency = h("select",null, CURRENCIES.map(c => opt(c,c,x.currency===c)));
    const cat = h("select",null, EXP_CATS.map(c => opt(c,c,x.category===c)));
    const date = h("input",{type:"date", value:x.date, required:true});
    const notes = h("textarea",{style:"min-height:3.5rem"}, x.notes||"");
    return h("form",{onsubmit: async e => {
        e.preventDefault(); const amt = parseFloat(amount.value);
        if (!item.value.trim() || !(amt >= 0) || !date.value) return;
        Object.assign(x, {item:item.value.trim(), amount:Math.round(amt*100)/100, currency:currency.value, category:cat.value, date:date.value, notes:notes.value, updated:now()});
        if (isNew){ x.id = uid(); x.created = now(); S.d.expenses.push(x); }
        log("Budget", isNew ? "created" : "updated", `${x.item} ${money(x.amount,x.currency)}`);
        await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add expense" : "Edit expense"),
      field("What for", item),
      h("div",{class:"grid", style:"grid-template-columns:2fr 1fr;gap:.75rem"}, field("Amount", amount), field("Currency", currency)),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("Category", cat), field("Date", date)),
      field("Notes", notes),
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("expenses", x, x.item, "Budget"); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}
function editBudgets(){
  openDialog(close => {
    const cur = S.d.settings.currency;
    const inputs = EXP_CATS.map(c => [c, h("input",{type:"number", min:"0", step:"1", inputmode:"decimal", value: S.d.budgets[c] ? String(S.d.budgets[c]) : "", placeholder:"No limit", "aria-label":c+" budget"})]);
    return h("form",{onsubmit: async e => {
        e.preventDefault();
        for (const [c,inp] of inputs){ const v = parseFloat(inp.value); if (v > 0) S.d.budgets[c] = Math.round(v*100)/100; else delete S.d.budgets[c]; }
        log("Budget","updated","Monthly budgets"); await save(); close(); render(); toast("Budgets saved");
      }},
      h("h2",null,`Monthly budgets (${cur})`), h("p",{class:"small muted", style:"margin-top:0"},"How much you want to spend per month in each category. Leave empty for no limit."),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:0 .75rem"}, inputs.map(([c,inp]) => field(c, inp))),
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= SUBSCRIPTIONS ================= */
const CYCLES = [["weekly","Weekly"],["monthly","Monthly"],["quarterly","Every 3 months"],["yearly","Yearly"]];
const perMonth = s => s.amount * ({weekly:52/12, monthly:1, quarterly:1/3, yearly:1/12}[s.cycle] || 1);
function nextDate(s){ const d = parseYmd(s.next); if (s.cycle==="weekly") d.setDate(d.getDate()+7); else if (s.cycle==="quarterly") d.setMonth(d.getMonth()+3); else if (s.cycle==="yearly") d.setFullYear(d.getFullYear()+1); else d.setMonth(d.getMonth()+1); return ymd(d); }
function daysUntil(ds){ return Math.round((parseYmd(ds) - parseYmd(todayStr()))/86400000); }
function dueLabel(ds){ const n = daysUntil(ds); return n < 0 ? `${-n} day(s) overdue` : n === 0 ? "Renews today" : n === 1 ? "Renews tomorrow" : `Renews in ${n} days · ${fmtDate(ds)}`; }
async function markPaid(s){
  S.d.expenses.push({id:uid(), item:s.name, amount:s.amount, currency:s.currency, category:"Subscriptions", date:todayStr(), notes:"Subscription payment", subId:s.id, created:now(), updated:now()});
  s.next = nextDate(s); while (daysUntil(s.next) < 0) s.next = nextDate(s);
  log("Subscriptions","completed",`${s.name} paid`); await save(); render(); toast(`Logged as an expense. Next: ${fmtDate(s.next)}`);
}
function vSubs(){
  const d = S.d, cur = d.settings.currency;
  const active = d.subs.filter(s => s.active !== false).sort((a,b) => a.next.localeCompare(b.next));
  const paused = d.subs.filter(s => s.active === false);
  const monthly = active.filter(s => s.currency===cur).reduce((a,s)=>a+perMonth(s),0);
  const soon = active.filter(s => daysUntil(s.next) <= 7).length;
  const row = s => { const n = daysUntil(s.next);
    return h("div",{class:"card item"}, avatar(s.name, s.name),
      h("div",{class:"grow clickable", onclick:() => editSub(s)}, h("div",{class:"name"}, s.name, s.active===false ? h("span",{class:"chip"},"paused") : null),
        h("div",{class:"meta", style: s.active!==false && n <= 3 ? "color:var(--danger);font-weight:600" : ""}, s.active===false ? "Paused" : dueLabel(s.next)),
        h("div",{class:"meta"}, `${money(s.amount,s.currency)} · ${(CYCLES.find(c => c[0]===s.cycle)||[])[1]}`)),
      s.active!==false ? h("button",{class:"btn sm", type:"button", onclick:() => markPaid(s)},"Mark paid") : null,
      h("button",{class:"btn sm", type:"button", onclick:() => editSub(s)},"Edit")); };
  return h("div",null, head("Subscriptions", h("button",{class:"btn primary", type:"button", onclick:() => editSub(null)},"+ Add subscription")),
    h("div",{class:"grid g4", style:"margin-bottom:1rem"},
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(monthly,cur)), h("div",{class:"l"},"Per month")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, money(monthly*12,cur)), h("div",{class:"l"},"Per year")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, active.length), h("div",{class:"l"},"Active")),
      h("div",{class:"card stat"}, h("div",{class:"n"}, soon), h("div",{class:"l"},"Renewing within 7 days"))),
    active.length || paused.length ? h("div",{class:"grid", style:"gap:.5rem"}, active.map(row), paused.map(row))
      : h("div",{class:"empty"},"No subscriptions yet. Add Netflix, Spotify, your phone plan, cloud storage…"),
    h("p",{class:"hint"},"Mark paid logs the payment as an expense in Budget and moves the renewal date forward."));
}
function editSub(s){
  const isNew = !s; s = s || {name:"", amount:0, currency:S.d.settings.currency, cycle:"monthly", next:todayStr(), notes:"", active:true};
  openDialog(close => {
    const name = h("input",{value:s.name, required:true, placeholder:"e.g. Netflix, Spotify, Globe plan"});
    const amount = h("input",{type:"number", step:"0.01", min:"0", inputmode:"decimal", value: isNew ? "" : String(s.amount), required:true});
    const currency = h("select",null, CURRENCIES.map(c => opt(c,c,s.currency===c)));
    const cycle = h("select",null, CYCLES.map(([v,l]) => opt(v,l,s.cycle===v)));
    const next = h("input",{type:"date", value:s.next, required:true});
    const active = h("input",{type:"checkbox", checked:s.active !== false});
    const notes = h("textarea",{style:"min-height:3.5rem", placeholder:"Account, how to cancel…"}, s.notes||"");
    return h("form",{onsubmit: async e => {
        e.preventDefault(); const amt = parseFloat(amount.value);
        if (!name.value.trim() || !(amt >= 0) || !next.value) return;
        Object.assign(s, {name:name.value.trim(), amount:Math.round(amt*100)/100, currency:currency.value, cycle:cycle.value, next:next.value, active:active.checked, notes:notes.value, updated:now()});
        if (isNew){ s.id = uid(); s.created = now(); S.d.subs.push(s); }
        log("Subscriptions", isNew ? "created" : "updated", s.name); await save(); close(); render(); toast("Saved");
      }},
      h("h2",null, isNew ? "Add subscription" : "Edit subscription"),
      field("Name", name),
      h("div",{class:"grid", style:"grid-template-columns:2fr 1fr;gap:.75rem"}, field("Amount", amount), field("Currency", currency)),
      h("div",{class:"grid", style:"grid-template-columns:1fr 1fr;gap:.75rem"}, field("How often", cycle), field("Next renewal", next)),
      h("label",{class:"row", style:"font-weight:500"}, active, "Active (uncheck to pause)"),
      field("Notes", notes),
      h("div",{class:"row", style:"margin-top:1rem"},
        !isNew ? h("button",{class:"btn danger", type:"button", onclick: async () => { close(); await removeWithUndo("subs", s, s.name, "Subscriptions", null, "Past payments stay in Budget."); }},"Delete") : null,
        h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Save")));
  });
}

/* ================= 2FA CODES (TOTP, RFC 6238) ================= */
// Accepts a setup key ("JBSW Y3DP EHPK 3PXP") or an otpauth:// link.
function parseTotp(raw){
  if (!raw) return null;
  let secret = raw.trim(), digits = 6, period = 30, algo = "SHA-1", issuer = "", account = "";
  if (/^otpauth:\/\//i.test(secret)){
    try {
      const u = new URL(secret);
      const label = decodeURIComponent(u.pathname.replace(/^\/+/,""));
      [issuer, account] = label.includes(":") ? label.split(":") : ["", label];
      secret = u.searchParams.get("secret") || "";
      digits = parseInt(u.searchParams.get("digits")||"6",10) || 6;
      period = parseInt(u.searchParams.get("period")||"30",10) || 30;
      algo = ({SHA1:"SHA-1", SHA256:"SHA-256", SHA512:"SHA-512"})[(u.searchParams.get("algorithm")||"SHA1").toUpperCase()] || "SHA-1";
      issuer = u.searchParams.get("issuer") || issuer;
    } catch { return null; }
  }
  secret = secret.toUpperCase().replace(/[\s-]/g,"").replace(/=+$/,"");
  if (!/^[A-Z2-7]{16,}$/.test(secret) || ![6,7,8].includes(digits) || period < 10 || period > 120) return null;
  return {secret, digits, period, algo, issuer:issuer.trim(), account:account.trim()};
}
function base32(s){
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
  for (const c of s){ val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8){ out.push((val >>> (bits-8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
async function totpCode(cfg, t = now()){
  const counter = Math.floor(t/1000/cfg.period), msg = new Uint8Array(8);
  let c = counter; for (let i = 7; i >= 0; i--){ msg[i] = c & 255; c = Math.floor(c/256); }
  const key = await crypto.subtle.importKey("raw", base32(cfg.secret), {name:"HMAC", hash:cfg.algo}, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = mac[mac.length-1] & 15;
  const bin = ((mac[o] & 127) << 24) | (mac[o+1] << 16) | (mac[o+2] << 8) | mac[o+3];
  return String(bin % 10 ** cfg.digits).padStart(cfg.digits, "0");
}
const secsLeft = cfg => cfg.period - Math.floor(now()/1000) % cfg.period;
const fmtCode = c => c.length === 6 ? c.slice(0,3)+" "+c.slice(3) : c;
// Live code widget: refreshes itself every second while it is on screen.
function totpWidget(raw, compact){
  const cfg = parseTotp(raw); if (!cfg) return null;
  const code = h("span",{class:"mono", style:`font-weight:700;font-size:${compact ? "1rem" : "1.5rem"};letter-spacing:.05em`}, "··· ···");
  const left = h("span",{class:"small muted", style:"font-variant-numeric:tabular-nums"});
  let current = "";
  const el = h("div",{class:"row", style:"gap:.5rem;flex-wrap:nowrap"}, code, left,
    h("button",{class:"btn sm", type:"button", onclick: ev => { ev.stopPropagation(); copy(current, "2FA code"); }},"Copy code"));
  const upd = async () => {
    if (!el.isConnected && el.dataset.started) return clearInterval(timer);
    el.dataset.started = "1";
    current = await totpCode(cfg); code.textContent = fmtCode(current);
    const s = secsLeft(cfg); left.textContent = s+"s"; left.style.color = s <= 5 ? "var(--danger)" : "";
  };
  const timer = setInterval(upd, 1000); upd();
  return el;
}
function vAuth(){
  const ui = S.ui; ui.q ??= "";
  const listBox = h("div");
  const search = h("input",{type:"search", placeholder:"Search accounts", "aria-label":"Search 2FA accounts", value:ui.q, oninput:e => { ui.q = e.target.value; draw(); }});
  function draw(){
    const q = ui.q.trim().toLowerCase();
    const items = S.d.logins.filter(l => l.totp && (!q || [l.name,l.user,l.url].some(s => (s||"").toLowerCase().includes(q)))).sort((a,b) => a.name.localeCompare(b.name));
    listBox.replaceChildren(items.length ? h("div",{class:"grid g2"}, items.map(l => h("div",{class:"card"},
      h("div",{class:"row"}, avatar(l.name, l.url||l.name), h("div",{class:"grow clickable", onclick:() => editLogin(l)}, h("div",{class:"name"}, l.name), h("div",{class:"meta"}, l.user || host(l.url)))),
      h("div",{style:"margin-top:.6rem"}, totpWidget(l.totp) || h("span",{class:"err"},"This setup key isn't valid. Open the login to fix it.")))))
      : h("div",{class:"empty"}, S.d.logins.some(l => l.totp) ? "Nothing matches." : "No 2FA accounts yet."));
  }
  draw();
  return h("div",null, head("2FA codes", h("button",{class:"btn primary", type:"button", onclick:addAuth},"+ Add account")),
    h("p",{class:"hint", style:"margin-top:-.5rem"},"These are the 6-digit login codes, like Google Authenticator. They're stored inside your logins, so they're encrypted and included in backups."),
    h("div",{class:"toolbar"}, search), listBox);
}
function addAuth(){
  openDialog(close => {
    const pick = h("select",null, opt("", "New account (not in the vault yet)", true), S.d.logins.filter(l => !l.totp).sort((a,b)=>a.name.localeCompare(b.name)).map(l => opt(l.id, l.name+(l.user ? " · "+l.user : ""), false)));
    const name = h("input",{placeholder:"e.g. Google, Facebook, GCash"});
    const key = h("input",{class:"mono", required:true, placeholder:"Setup key or otpauth:// link", autocomplete:"off"});
    const err = h("div",{class:"err", role:"alert"}), preview = h("div");
    key.oninput = () => { err.textContent = ""; preview.replaceChildren(totpWidget(key.value) || ""); const c = parseTotp(key.value); if (c?.issuer && !name.value) name.value = c.issuer; };
    pick.onchange = () => name.parentElement.classList.toggle("hidden", !!pick.value);
    return h("form",{onsubmit: async e => {
        e.preventDefault();
        if (!parseTotp(key.value)) return err.textContent = "That doesn't look like a setup key. It's usually 16 or 32 letters and numbers.";
        let l = S.d.logins.find(x => x.id === pick.value);
        if (!l){
          if (!name.value.trim()) return err.textContent = "Give the account a name.";
          const c = parseTotp(key.value);
          l = {id:uid(), name:name.value.trim(), url:"", user:c.account||"", pw:"", tags:[], folderId:"", fav:false, notes:"", created:now(), updated:now()};
          S.d.logins.push(l);
        }
        l.totp = key.value.trim(); l.updated = now();
        log("2FA","created",l.name); await save(); close(); render(); toast("2FA account added");
      }},
      h("h2",null,"Add 2FA account"),
      h("p",{class:"small muted", style:"margin-top:0"},"When a site shows a QR code for two-factor setup, tap \"Can't scan it?\" or \"Enter key manually\" to see the setup key, and paste it here."),
      field("Attach to", pick), h("div",null, field("Account name", name)), field("Setup key", key), preview, err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn primary", type:"submit"},"Add")));
  });
}

/* ================= BREACH CHECK (Have I Been Pwned, k-anonymity) ================= */
// Only the first 5 characters of each password's SHA-1 fingerprint leave this device.
async function sha1Hex(s){ return [...new Uint8Array(await crypto.subtle.digest("SHA-1", te.encode(s)))].map(b => b.toString(16).padStart(2,"0")).join("").toUpperCase(); }
async function breachCount(pw){
  const hx = await sha1Hex(pw), prefix = hx.slice(0,5), suffix = hx.slice(5);
  const body = await api("breach_range", {prefix});
  for (const line of body.split(/\r?\n/)){ const [suf, n] = line.trim().split(":"); if (suf === suffix) return parseInt(n,10) || 0; }
  return 0;
}
async function runBreachCheck(){
  const items = S.d.logins.filter(l => l.pw);
  if (!items.length) return toast("No saved passwords to check.");
  if (!confirm(`Check ${items.length} password(s) against known data leaks?\n\nOnly a 5-character piece of each password's fingerprint is sent to haveibeenpwned.com. Your passwords never leave this device.`)) return;
  const byPw = new Map(); let done = 0, failed = false;
  toast("Checking for leaks…");
  for (const l of items){
    try {
      if (!byPw.has(l.pw)) byPw.set(l.pw, await breachCount(l.pw));
      l.breach = {count:byPw.get(l.pw), at:now()}; done++;
    } catch (e) { failed = errText(e) || "Couldn't reach the leak checker."; break; }
  }
  const leaked = items.filter(l => l.breach?.count > 0).length;
  log("Vault","checked",`Leak check: ${leaked} of ${done} leaked`);
  await save(); render();
  if (failed) toast(`Stopped after ${done}: ${failed}`);
  else toast(leaked ? `${leaked} password(s) found in leaks. Change those first.` : "Good news: none of your passwords appear in known leaks.");
}

/* ================= SYNC (offline first, end-to-end encrypted) ================= */
// Each device keeps its full copy and works offline. When online, it downloads the
// locked copy from your sync relay, merges item by item, and uploads the result.
// The relay never sees your key: everything is sealed with the vault key first.
const SYNC_DEFAULT = "https://klepsydra-sync-server.vercel.app";
const SY = {busy:false, timer:null, again:false, last:0, status:"", applying:false};
const syncCfg = () => (S.d && S.d.sync && S.d.sync.id) ? S.d.sync : null;
const randHex = n => [...rand(n)].map(b => b.toString(16).padStart(2,"0")).join("");
const b64url = u => b64(u).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const syncCodeOf = c => `${c.server}#${c.id}.${c.token}`;
function parseSyncCode(s){
  const m = String(s||"").replace(/\s+/g,"").match(/^(https:\/\/[^#]+)#([0-9a-f]{32})\.([A-Za-z0-9_-]{32,})$/);
  return m ? {server:m[1].replace(/\/+$/,""), id:m[2], token:m[3]} : null;
}
const syncErr = e => ({sync_offline:"Offline. Will sync when you're back online.", sync_unauthorized:"The sync server didn't accept this device's sync code.",
  sync_other_vault:"That sync code belongs to a different vault.", sync_not_found:"Nothing has been synced with that code yet. Turn on sync on your other device first.",
  wrong_secret:"That's not the master password for the synced vault."})[errText(e) || e] || errText(e) || "Sync failed.";

// ---- merging ----
const jsonEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const normData = d => d ? JSON.stringify(Object.assign({}, d, {meta:Object.assign({}, d.meta, {updated:0})})) : "";
const stamp = x => (x && (x.updated || x.doneAt || x.created || x.at || x.t)) || 0;
function newer(y, z){
  const w = stamp(z) > stamp(y) ? z : y, o = w === z ? y : z;
  if (w.log && o.log && typeof w.log === "object" && !Array.isArray(w.log)) return Object.assign({}, w, {log:Object.assign({}, o.log, w.log)});
  return w;
}
function mergeList(B, L, R){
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
function mergeObj(B, L, R){
  const out = {};
  for (const k of new Set([...Object.keys(L||{}), ...Object.keys(R||{})])){
    const b = B?.[k], l = L?.[k], r = R?.[k];
    const v = jsonEq(l, b) ? r : l;
    if (v !== undefined) out[k] = v;
  }
  return out;
}
function mergeLog(L, R){
  const key = e => `${e.t}|${e.mod}|${e.act}|${e.name}`, m = new Map();
  for (const e of [...(L||[]), ...(R||[])]) if (e) m.set(key(e), e);
  return [...m.values()].sort((a,b) => b.t - a.t).slice(0, 400);
}
function mergeData(B, L, R){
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

// ---- the sync loop ----
function setSyncStatus(s){ SY.status = s; const el = $("sync-st"); if (el) el.textContent = s; }
const uiBusy = () => $("dlg").open || (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.closest("#main") && document.activeElement.value);
function scheduleSync(ms){ if (!syncCfg() || SY.applying) return; clearTimeout(SY.timer); SY.timer = setTimeout(() => syncNow(), ms ?? 4000); }
async function syncNow(manual){
  const c = syncCfg(); if (!c || !S.key) return;
  if (SY.busy){ SY.again = true; return; }
  SY.busy = true; setSyncStatus("Syncing…");
  try {
    await saveChain;
    for (let tries = 0; tries < 4; tries++){
      if (!S.key) return;
      const st = JSON.parse((await api("local_get", {key:"sync"})) || "null") || {};
      const pulled = await api("sync_pull", {server:c.server, id:c.id, token:c.token});
      let next = S.d;
      if (pulled && pulled.etag !== st.etag){
        const remote = migrate(JSON.parse(pulled.data));
        next = migrate(mergeData(st.base ? JSON.parse(st.base) : null, S.d, remote));
        if (normData(next) !== normData(S.d)){
          if (uiBusy()){ setSyncStatus("Changes from your other device are waiting…"); SY.again = true; return; }
          next.sync = S.d.sync; S.d = next;
          SY.applying = true;
          try { await api("vault_save", {data:JSON.stringify(S.d)}); } finally { SY.applying = false; }
          render(); renderSide(); scheduleReminders();
        }
        if (normData(next) === normData(remote)){
          await api("local_set", {key:"sync", value:JSON.stringify({etag:pulled.etag, base:JSON.stringify(remote)})});
          SY.last = now(); setSyncStatus("Synced " + new Date().toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})); return;
        }
      } else if (pulled && st.base && normData(JSON.parse(st.base)) === normData(S.d)){
        SY.last = now(); setSyncStatus("Synced " + new Date().toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})); return;
      }
      const snapshot = JSON.stringify(S.d);
      const r = await api("sync_push", {server:c.server, id:c.id, token:c.token, data:snapshot, etag:pulled ? pulled.etag : null});
      if (r.conflict) continue; // the other device synced first: pull, merge, try again
      await api("local_set", {key:"sync", value:JSON.stringify({etag:r.etag, base:snapshot})});
      SY.last = now(); setSyncStatus("Synced " + new Date().toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})); return;
    }
    setSyncStatus("Sync is busy. Trying again soon.");
  } catch (e) {
    setSyncStatus(syncErr(e));
    if (manual) toast(syncErr(e));
  } finally {
    SY.busy = false;
    if (SY.again){ SY.again = false; scheduleSync(8000); }
  }
}
setInterval(() => { if (S.key && !document.hidden) syncNow(); }, 60000);
window.addEventListener("online", () => syncNow());
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleSync(500); });

// ---- setup ----
function qrSvg(text){
  const q = qrcode(0, "M"); q.addData(text); q.make();
  return q.createSvgTag({cellSize:4, margin:4, scalable:true});
}
async function scanSyncCode(into){
  try {
    let perm = await scanPerms(); if (perm !== "granted") perm = await scanAsk();
    if (perm !== "granted") return toast("Klepsydra needs the camera to scan. Allow it in your phone's Settings → Apps → Klepsydra.");
    const r = await scan({windowed:false, formats:[Format.QRCode]});
    if (r?.content){ into.value = r.content; into.dispatchEvent(new Event("input")); toast(parseSyncCode(r.content) ? "Sync code scanned. Now type your master password." : "That QR code isn't a Klepsydra sync code."); }
  } catch (e) { if (!/cancel/i.test(String(e?.message ?? e))) toast("Couldn't scan: " + (errText(e) || "")); }
}
function showSyncCode(){
  const c = syncCfg(); if (!c) return;
  openDialog(close => h("div",null,
    h("h2",null,"Your sync code"),
    h("p",{class:"small"},"On your other device, open Klepsydra and choose \"Join from another device\". Scan this QR code (or paste the code), then type your master password."),
    h("div",{class:"qr", "aria-label":"Sync code as a QR code", role:"img", html:qrSvg(syncCodeOf(c))}),
    h("p",{class:"small muted", style:"text-align:center;margin:.25rem 0 .75rem"}, "On your phone: Join from another device → Scan QR code."),
    h("details",null, h("summary",{class:"small", style:"cursor:pointer"},"Show the code as text"),
      h("div",{class:"card mono", style:"word-break:break-all;user-select:all;font-size:.85rem;margin-top:.5rem"}, syncCodeOf(c))),
    h("p",{class:"hint"},"Send it to yourself any way you like (for example in a chat with yourself). The code alone can't open your data: it still needs your master password. Don't post it publicly."),
    h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}),
      h("button",{class:"btn", type:"button", onclick:() => copy(syncCodeOf(c), "Sync code")},"Copy code"),
      h("button",{class:"btn primary", type:"button", onclick:close},"Done"))));
}
function turnOnSync(){
  openDialog(close => {
    const server = h("input",{value:SYNC_DEFAULT, required:true, inputmode:"url"}), err = h("div",{class:"err", role:"alert"});
    const btn = h("button",{class:"btn primary", type:"submit"},"Turn on sync");
    return h("form",{onsubmit: async e => {
        e.preventDefault();
        const s = server.value.trim().replace(/\/+$/,"");
        if (!/^https:\/\/[^\s/]+/.test(s)) return err.textContent = "The server address must start with https://";
        btn.disabled = true; btn.textContent = "Uploading…";
        const before = S.d.sync;
        S.d.sync = {server:s, id:randHex(16), token:b64url(rand(32)), since:now()};
        try {
          await api("local_set", {key:"sync", value:null});
          const r = await api("sync_push", {server:s, id:S.d.sync.id, token:S.d.sync.token, data:JSON.stringify(S.d), etag:null});
          if (r.conflict) throw "Sync couldn't start. Try again.";
          log("Sync","enabled","Sync between devices"); await save();
          await api("local_set", {key:"sync", value:JSON.stringify({etag:"", base:""})});
          close(); render(); showSyncCode(); syncNow();
        } catch (x) { S.d.sync = before; err.textContent = syncErr(x); btn.disabled = false; btn.textContent = "Turn on sync"; }
      }},
      h("h2",null,"Sync between devices"),
      h("p",{class:"small"},"Klepsydra will keep working offline. When you're online it uploads a locked copy of your data to your own sync server and merges changes from your other devices. The server only ever holds locked data."),
      field("Sync server", server, "Your Vercel sync relay. Leave as is unless you named it differently."), err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), btn));
  });
}
async function stopSync(){
  if (!confirm("Stop syncing on this device? Your data stays here. Your other devices keep their own copies.")) return;
  delete S.d.sync; log("Sync","disabled","Sync on this device");
  await api("local_set", {key:"sync", value:null}).catch(() => {});
  await save(); setSyncStatus(""); render(); renderSide();
}
function syncSection(sec){
  const c = syncCfg();
  if (!c) return sec("Sync between devices",
    h("p",{class:"small", style:"margin-top:0"},"Use Klepsydra on your PC and phone with the same data. It still works offline and catches up when you're back online. Everything is locked before it leaves this device."),
    h("div",{class:"row"},
      h("button",{class:"btn primary", type:"button", onclick:turnOnSync},"Turn on sync"),
      h("button",{class:"btn", type:"button", onclick:joinFromDevice},"Join another device")),
    h("p",{class:"hint"},"Turn on sync on your main device first. On the others, use Join another device: what's already here is merged in, nothing is lost."));
  return sec("Sync between devices",
    h("p",{class:"small", style:"margin-top:0"}, h("span",{id:"sync-st"}, SY.status || "Sync is on."), " ", h("span",{class:"muted"},"Server: "+c.server.replace(/^https:\/\//,""))),
    h("div",{class:"row"},
      h("button",{class:"btn primary", type:"button", onclick:() => syncNow(true)},"Sync now"),
      h("button",{class:"btn", type:"button", onclick:showSyncCode},"Show sync code"),
      h("button",{class:"btn ghost", type:"button", onclick:stopSync},"Stop syncing here")));
}
function joinFromDevice(){
  openDialog(close => {
    const code = h("textarea",{rows:3, required:true, placeholder:"https://…#…", "aria-label":"Sync code", style:"font-family:var(--mono, monospace);font-size:.85rem"});
    const pw = h("input",{type:"password", required:true, autocomplete:"current-password"}), err = h("div",{class:"err", role:"alert"});
    const btn = h("button",{class:"btn primary", type:"submit"},"Join");
    return h("form",{autocomplete:"off", onsubmit: async e => {
        e.preventDefault();
        const c = parseSyncCode(code.value);
        if (!c) return err.textContent = "That doesn't look like a sync code. Copy it again from Settings → Sync on your other device.";
        btn.disabled = true; btn.textContent = "Downloading…"; err.textContent = "";
        try {
          const mine = S.key && S.d ? JSON.parse(JSON.stringify(S.d)) : null;
          await saveChain;
          S.d = migrate(JSON.parse(await api("sync_join", {server:c.server, id:c.id, token:c.token, password:pw.value})));
          S.key = true; pw.value = "";
          if (mine){ delete mine.sync; S.d = migrate(mergeData(null, S.d, mine)); log("Sync","joined","Merged this device into the synced vault"); }
          S.d.sync = Object.assign({}, S.d.sync, c);
          await api("vault_save", {data:JSON.stringify(S.d)});
          close(); enterApp(); toast(mine ? "Joined. Your data from both devices is now together." : "Joined. This device now syncs with your other one."); syncNow();
        } catch (x) { if (!S.key) S.d = null; err.textContent = syncErr(x); btn.disabled = false; btn.textContent = "Join"; }
      }},
      h("h2",null,"Join from another device"),
      h("p",{class:"small"},"On the device that already has your data, open Settings → Sync between devices → Show sync code. "+(IS_ANDROID ? "Scan the QR code it shows, or paste the code." : "Paste it here.")),
      IS_ANDROID ? h("button",{class:"btn primary", type:"button", style:"width:100%;margin-bottom:.5rem", onclick:() => scanSyncCode(code)}, "Scan QR code") : null,
      field(IS_ANDROID ? "Or paste the sync code" : "Sync code", code), field("Master password", pw, "The master password you use on that device."), err,
      h("p",{class:"hint"}, S.key ? "Anything already on this device is merged in. From now on, this device uses the master password of the synced vault." : "This device will use the synced vault and its master password."),
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), btn));
  });
}

/* ================= UPDATES ================= */
// Each release publishes latest.json next to the installers. The app checks it on
// start and every few hours, and offers a one-click update when there's a newer version.
const UPDATE_URL = "https://github.com/J3diael/klepsydra/releases/latest/download/latest.json";
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const vnum = v => String(v||"").replace(/^v/,"").split(".").map(n => parseInt(n,10) || 0);
function newerThan(a, b){ const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++){ if ((x[i]||0) !== (y[i]||0)) return (x[i]||0) > (y[i]||0); } return false; }
const UP = {info:null, hidden:false, checking:false, busy:false};
async function checkUpdates(manual){
  if (UP.checking) return; UP.checking = true;
  try {
    const m = JSON.parse(await api("update_check", {url:UPDATE_URL}));
    if (m && newerThan(m.version, APP_VERSION) && (IS_ANDROID ? m.android?.url : m.windows?.url)){
      UP.info = m; if (manual) UP.hidden = false; showUpdateBanner();
    } else if (manual) toast(`You're on the latest version (${APP_VERSION}).`);
  } catch (e) { if (manual) toast(errText(e) || "Couldn't check for updates."); }
  finally { UP.checking = false; }
}
function showUpdateBanner(){
  let el = $("upd"); const m = UP.info;
  if (!m || UP.hidden){ if (el) el.remove(); return; }
  if (!el){ el = h("div",{id:"upd", class:"upd", role:"status"}); document.body.append(el); }
  const btn = h("button",{class:"btn primary sm", type:"button", disabled:UP.busy, onclick:installUpdate}, UP.busy ? "Downloading…" : "Update now");
  el.replaceChildren(
    h("div",{class:"grow"}, h("strong",null,`Klepsydra ${m.version} is available`), m.notes ? h("div",{class:"small muted"}, m.notes) : null),
    btn, UP.busy ? null : h("button",{class:"btn ghost sm", type:"button", onclick:() => { UP.hidden = true; showUpdateBanner(); }},"Later"));
}
async function installUpdate(){
  const m = UP.info; if (!m || UP.busy) return;
  if (IS_ANDROID){
    try { await openUrl(m.android.url); toast("Downloading the new version. Open it when it finishes and tap Install."); }
    catch { toast("Couldn't open the download. Try again from Settings → About."); }
    return;
  }
  if (!confirm(`Install Klepsydra ${m.version} now? Klepsydra will close, update, and open again. Your data stays as it is.`)) return;
  UP.busy = true; showUpdateBanner();
  try { await saveChain; await api("update_install"); }
  catch (e) { UP.busy = false; showUpdateBanner(); toast(errText(e) || "The update didn't install."); }
}
// Automatic checks can be turned off in Settings → About.
const autoCheck = () => { if (prefs.autoUpdate !== false) checkUpdates(false); };
setTimeout(autoCheck, 5000);
setInterval(autoCheck, 6 * 3600 * 1000);

/* ================= SETTINGS & DATA ================= */
async function downloadBackup(){
  const path = await saveFileDialog({defaultPath:`klepsydra-backup-${todayStr()}.json`, filters:[{name:"Klepsydra backup", extensions:["json"]}]});
  if (!path) return;
  try { await writeTextFile(path, await api("vault_backup_text")); }
  catch (err) { toast("Backup failed: " + (errText(err) || "")); return; }
  // Only count it once the file is really on disk.
  S.d.meta.lastBackup = now(); log("Data","backup","Encrypted backup saved");
  await save(); toast("Encrypted backup saved");
  if (S.view === "dashboard" || S.view === "settings") render();
}
async function blobDownload(text, filename){
  const ext = filename.split(".").pop();
  const path = await saveFileDialog({defaultPath:filename, filters:[{name:ext.toUpperCase(), extensions:[ext]}]});
  if (!path) return false;
  try { await writeTextFile(path, text); toast("Saved " + filename); return true; }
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
              for (const col of ["folders","logins","notes","tasks","income","habits","journal","expenses","subs","focus","lists"]){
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
        seg("Text size", prefs.font, [["small","Small"],["normal","Normal"],["large","Large"]], v => { prefs.font = v; savePrefs(); }),
        h("div",{class:"row", style:"margin-top:.75rem"}, h("span",{class:"grow"}, "World clocks on Today: ", h("span",{class:"muted"}, clockList().length ? clockList().map(c => c[0]).join(", ") : "hidden")),
          h("button",{class:"btn sm", type:"button", onclick:editClocks},"Edit"))),
      sec("Security",
        h("div",{class:"row"}, h("span",{class:"grow"},"Lock after no activity"), lockSel),
        h("div",{class:"row", style:"margin-top:.6rem"}, h("span",{class:"grow"},"Clear copied passwords after"), clipSel),
        quickRow(),
        h("div",{class:"row", style:"margin-top:1rem"},
          h("button",{class:"btn", type:"button", onclick:changeMaster},"Change master password"),
          h("button",{class:"btn", type:"button", onclick:newCode},"Make a new recovery code"))),
      syncSection(sec),
      remindersSection(sec),
      claudeSection(sec),
      sec("Backup & data",
        h("p",{class:"small", style:"margin-top:0"}, "Your data lives in one encrypted file on this device. If the device breaks or is lost, only a backup can bring it back. Backups are encrypted, so Google Drive or a USB stick is fine."),
        h("p",{class:"small "+(lb ? "muted" : ""), style: lb ? "" : "color:var(--danger)"}, lb ? "Last backup: "+fmtTime(lb) : "No backup yet."),
        h("div",{class:"row"}, h("button",{class:"btn primary", type:"button", onclick:downloadBackup},"Save encrypted backup"), h("button",{class:"btn", type:"button", onclick:restoreBackup},"Restore a backup")),
        h("h3",{style:"margin-top:1.25rem"},"Passwords from other apps"),
        h("div",{class:"row"},
          h("button",{class:"btn sm", type:"button", onclick:importCSV},"Import CSV"),
          h("button",{class:"btn sm", type:"button", onclick:() => blobDownload("name,url,username,password,notes,tags\nGmail,https://gmail.com,me@example.com,example-password,,personal\n","klepsydra-import-template.csv","text/csv")},"Get CSV template"),
          h("button",{class:"btn sm", type:"button", onclick:() => { if (!confirm("This saves your passwords in a plain, unencrypted file. Anyone who opens it can read them. Continue?")) return;
            blobDownload(["name,url,username,password,notes,tags", ...S.d.logins.map(l => [l.name,l.url,l.user,l.pw,l.notes,(l.tags||[]).join(";")].map(csvCell).join(","))].join("\n"), `klepsydra-logins-${todayStr()}.csv`, "text/csv");
            log("Data","exported","Logins to CSV (unencrypted)"); save(); }},"Export CSV"),
          h("button",{class:"btn sm", type:"button", onclick:importLegacy},"Import from Jediael or My Vault"),
          h("button",{class:"btn sm", type:"button", onclick:importKlepsydraWeb},"Import from Klepsydra web app")),
        h("p",{class:"hint"},"Chrome and Edge can export saved passwords as CSV (Settings → Passwords → Export). Import it here, then delete that file.")),
      sec("Danger zone",
        h("p",{class:"small", style:"margin-top:0"},"Erase everything in Klepsydra on this device and start over. Backup files you saved are not touched."),
        h("button",{class:"btn danger", type:"button", onclick:resetVault},"Reset vault")),
      sec("About",
        h("div",{class:"brand"}, h("div",{class:"logo"},"K"), h("div",null, h("strong",null,"Klepsydra"), h("div",{class:"small muted"},"Version "+APP_VERSION+" · private Life OS"))),
        h("button",{class:"btn sm", type:"button", onclick:() => checkUpdates(true)},"Check for updates"),
        h("div",{class:"row", style:"margin-top:.6rem"}, h("span",{class:"grow"},"Check for updates automatically"),
          h("button",{class:"btn sm", type:"button", "aria-pressed":String(prefs.autoUpdate !== false), onclick:() => { prefs.autoUpdate = prefs.autoUpdate === false; savePrefs(); render(); }}, prefs.autoUpdate !== false ? "On" : "Off")),
        privacyNote())));
}
// One place that says exactly what ever leaves this device.
function privacyNote(){
  return h("div",{class:"small", style:"margin-top:.75rem"},
    h("p",{style:"margin:0 0 .4rem"}, "Everything is encrypted (AES-256-GCM) in one file on this device. Your master password and recovery code are stretched with Argon2id (64 MB, 3 passes)."),
    h("p",{style:"margin:0 0 .25rem;font-weight:600"},"What leaves this device, and only then:"),
    h("ul",{style:"margin:0;padding-left:1.1rem"},
      h("li",null, "Update checks: asks GitHub for the newest version number. Nothing about you is sent. ", prefs.autoUpdate !== false ? "Automatic (every 6 hours), or turn that off above." : "Only when you tap Check for updates."),
      h("li",null, "Leak check, only when you start it: a 5-character piece of each password's fingerprint goes to haveibeenpwned.com. Never a password."),
      h("li",null, "Sync, only if you turn it on: a locked copy goes to your own sync server. Only your devices can open it.")),
    h("p",{style:"margin:.4rem 0 0"}, "No ads, no tracking, no analytics.", IS_ANDROID ? "" : " The Claude connector, if on, only talks to Claude Desktop on this PC."));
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
      h("h2",null,"Reset vault"), h("p",null,"This permanently erases every login, note, task and income record in Klepsydra on this device. It can't be undone without a backup file."),
      field("Type RESET to confirm", inp), err,
      h("div",{class:"row", style:"margin-top:1rem"}, h("span",{class:"spacer"}), h("button",{class:"btn", type:"button", onclick:close},"Cancel"), h("button",{class:"btn danger", type:"submit"},"Erase everything")));
  });
}

/* ================= start ================= */
async function start(){
  listen("lock-now", () => { if (S.key) lock(); }).catch(() => {});
  listen("mcp-call", onMcpCall).catch(() => {});
  mcpSync(); setTrayClose();
  try {
    const st = await api("vault_status");
    if (st.exists) lock({auto:true}); else gate("g-create");
  } catch (err) {
    gate("g-unsupported");
    $("g-unsupported").querySelector("p").textContent = "Klepsydra couldn't start: " + (errText(err) || "unknown error");
  }
}
start();
})();
