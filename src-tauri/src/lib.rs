mod vault;
mod updates;
#[cfg(desktop)]
mod mcp;
#[cfg(windows)]
mod hello;
#[cfg(windows)]
mod clip;
#[cfg(desktop)]
mod reminders;

use std::path::PathBuf;
use std::sync::Mutex;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::TrayIconBuilder;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::{Manager, State};
use vault::Vault;

struct AppState(std::sync::Arc<Mutex<Vault>>);

type CmdResult<T> = Result<T, String>;

fn with<T>(state: &State<AppState>, f: impl FnOnce(&mut Vault) -> vault::R<T>) -> CmdResult<T> {
    let mut v = state.0.lock().map_err(|_| "Vault is busy, try again.".to_string())?;
    f(&mut v).map_err(|e| e.to_string())
}

/// For the slow steps (Argon2 runs for about a second with 64 MiB): run on a blocking thread so
/// neither the async runtime nor the window waits on it.
async fn with_slow<T: Send + 'static>(state: &State<'_, AppState>, f: impl FnOnce(&mut Vault) -> vault::R<T> + Send + 'static) -> CmdResult<T> {
    let vault = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut v = vault.lock().map_err(|_| "Vault is busy, try again.".to_string())?;
        f(&mut v).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
struct Status { exists: bool, unlocked: bool, path: String }

#[tauri::command]
async fn vault_status(state: State<'_, AppState>) -> CmdResult<Status> {
    with(&state, |v| Ok(Status { exists: v.exists(), unlocked: v.is_unlocked(), path: v.path().display().to_string() }))
}

#[tauri::command]
async fn vault_create(state: State<'_, AppState>, password: String, data: String) -> CmdResult<String> {
    with_slow(&state, move |v| v.create(&password, &data)).await
}

#[tauri::command]
async fn vault_unlock(state: State<'_, AppState>, password: String) -> CmdResult<String> {
    with_slow(&state, move |v| v.unlock(&password)).await
}

#[tauri::command]
async fn vault_recover(state: State<'_, AppState>, code: String, new_password: String) -> CmdResult<String> {
    with_slow(&state, move |v| v.recover(&code, &new_password)).await
}

#[tauri::command]
async fn vault_save(state: State<'_, AppState>, data: String) -> CmdResult<()> {
    with(&state, |v| v.save(&data))
}

#[tauri::command]
async fn vault_lock(state: State<'_, AppState>) -> CmdResult<()> {
    with(&state, |v| { v.lock(); Ok(()) })
}

#[tauri::command]
async fn vault_change_password(state: State<'_, AppState>, old: String, new: String) -> CmdResult<()> {
    with_slow(&state, move |v| v.change_password(&old, &new)).await
}

#[tauri::command]
async fn vault_new_recovery_code(state: State<'_, AppState>, password: String) -> CmdResult<String> {
    with_slow(&state, move |v| v.new_recovery(&password)).await
}

#[tauri::command]
async fn vault_export_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    with(&state, |v| v.export_backup(&PathBuf::from(path)))
}

#[tauri::command]
async fn vault_restore_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    with_slow(&state, move |v| v.restore_backup(&PathBuf::from(path))).await
}

/// Backup as text, so the app can save it anywhere (Android hands back content:// links, not paths).
#[tauri::command]
async fn vault_backup_text(state: State<'_, AppState>) -> CmdResult<String> {
    with(&state, |v| v.backup_json())
}

#[tauri::command]
async fn vault_restore_text(state: State<'_, AppState>, contents: String) -> CmdResult<()> {
    with_slow(&state, move |v| v.restore_json(contents.as_bytes())).await
}

#[tauri::command]
async fn vault_reset(state: State<'_, AppState>) -> CmdResult<()> {
    with(&state, |v| v.reset())
}

// ---------- sync (through your own relay; it only ever sees locked data) ----------
#[derive(serde::Serialize)]
struct Pulled { etag: String, data: Option<String> }
#[derive(serde::Serialize)]
struct Pushed { conflict: bool, etag: String }

/// Vercel functions refuse request bodies over 4.5 MB, so a bigger vault can't be uploaded.
const SYNC_MAX_BYTES: usize = 4_400_000;

fn sync_url(server: &str, id: &str) -> CmdResult<String> {
    if !server.starts_with("https://") || !id.chars().all(|c| c.is_ascii_hexdigit()) || id.len() != 32 {
        return Err("Sync isn't set up correctly.".into());
    }
    Ok(format!("{}/api/v?id={}", server.trim_end_matches('/'), id))
}
fn offline() -> String { "sync_offline".into() }

enum Got { Missing, Same(String), Body(String, String) }

/// GET the locked copy. With `known`, the relay answers 304 when nothing changed, so the
/// (possibly large) copy is neither downloaded nor decrypted again.
fn http_get(url: String, token: String, known: Option<String>) -> CmdResult<Got> {
    let mut req = ureq::get(&url).set("Authorization", &format!("Bearer {token}")).timeout(std::time::Duration::from_secs(30));
    if let Some(k) = known.as_deref().filter(|k| !k.is_empty()) { req = req.set("If-None-Match", k); }
    match req.call() {
        Ok(r) if r.status() == 304 => Ok(Got::Same(known.unwrap_or_default())),
        Ok(r) => { let etag = r.header("x-sync-etag").or(r.header("etag")).unwrap_or("").trim_start_matches("W/").to_string(); Ok(Got::Body(etag, r.into_string().map_err(|_| offline())?)) }
        Err(ureq::Error::Status(404, _)) => Ok(Got::Missing),
        Err(ureq::Error::Status(401, _)) => Err("sync_unauthorized".into()),
        Err(ureq::Error::Status(code, _)) => Err(format!("The sync server answered {code}.")),
        Err(_) => Err(offline()),
    }
}

#[tauri::command]
async fn sync_pull(state: State<'_, AppState>, server: String, id: String, token: String, known: Option<String>) -> CmdResult<Option<Pulled>> {
    let url = sync_url(&server, &id)?;
    let got = tauri::async_runtime::spawn_blocking(move || http_get(url, token, known)).await.map_err(|e| e.to_string())??;
    match got {
        Got::Missing => Ok(None),
        Got::Same(etag) => Ok(Some(Pulled { etag, data: None })),
        Got::Body(etag, body) => Ok(Some(Pulled { etag, data: Some(with(&state, |v| v.sync_open(body.as_bytes()))?) })),
    }
}

#[tauri::command]
async fn sync_push(state: State<'_, AppState>, server: String, id: String, token: String, data: String, etag: Option<String>) -> CmdResult<Pushed> {
    let url = sync_url(&server, &id)?;
    let body = with(&state, |v| v.sync_envelope(&data))?;
    if body.len() > SYNC_MAX_BYTES { return Err("sync_too_large".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let mut req = ureq::put(&url).set("Authorization", &format!("Bearer {token}")).set("Content-Type", "application/json")
            .timeout(std::time::Duration::from_secs(60));
        req = match etag.as_deref() { Some(e) if !e.is_empty() => req.set("If-Match", e), _ => req.set("If-None-Match", "*") };
        match req.send_string(&body) {
            Ok(r) => {
                let v: serde_json::Value = serde_json::from_str(&r.into_string().map_err(|_| offline())?).map_err(|_| offline())?;
                Ok(Pushed { conflict: false, etag: v["etag"].as_str().unwrap_or("").to_string() })
            }
            Err(ureq::Error::Status(412, _)) => Ok(Pushed { conflict: true, etag: String::new() }),
            Err(ureq::Error::Status(401, _)) => Err("sync_unauthorized".into()),
            Err(ureq::Error::Status(413, _)) => Err("sync_too_large".into()),
            Err(ureq::Error::Status(code, _)) => Err(format!("The sync server answered {code}.")),
            Err(_) => Err(offline()),
        }
    }).await.map_err(|e| e.to_string())?
}

/// A new device joins: download the locked copy, keep it as this device's vault, unlock.
#[tauri::command]
async fn sync_join(state: State<'_, AppState>, server: String, id: String, token: String, password: String) -> CmdResult<String> {
    let url = sync_url(&server, &id)?;
    let got = tauri::async_runtime::spawn_blocking(move || http_get(url, token, None)).await.map_err(|e| e.to_string())??;
    let Got::Body(_, body) = got else { return Err("sync_not_found".into()) };
    with_slow(&state, move |v| v.join_json(body.as_bytes(), &password)).await
}

#[tauri::command]
async fn local_get(state: State<'_, AppState>, key: String) -> CmdResult<Option<String>> {
    with(&state, |v| v.local_get(&key))
}

#[tauri::command]
async fn local_set(state: State<'_, AppState>, key: String, value: Option<String>) -> CmdResult<()> {
    with(&state, |v| v.local_set(&key, value.as_deref()))
}

// ---------- quick unlock: fingerprint on phones, Windows Hello on PC ----------
#[derive(serde::Serialize)]
struct QuickStatus { kind: &'static str, available: bool, on: bool, legacy: bool }

#[tauri::command]
async fn quick_status(state: State<'_, AppState>) -> CmdResult<QuickStatus> {
    let (on, legacy) = with(&state, |v| Ok((v.quick_on(), v.quick_legacy())))?;
    #[cfg(windows)]
    { let available = tauri::async_runtime::spawn_blocking(hello::available).await.unwrap_or(false); return Ok(QuickStatus { kind: "windows", available, on, legacy }); }
    #[cfg(target_os = "android")]
    { return Ok(QuickStatus { kind: "android", available: true, on, legacy }); }
    #[allow(unreachable_code)]
    Ok(QuickStatus { kind: "none", available: false, on, legacy })
}

/// Phones: hands the device key to the app, which locks it in the fingerprint keystore.
#[tauri::command]
async fn quick_enable_key(state: State<'_, AppState>) -> CmdResult<String> {
    use base64::Engine;
    with(&state, |v| v.quick_enable()).map(|k| base64::engine::general_purpose::STANDARD.encode(k.as_ref()))
}

/// Phones: unlocks with the device key the fingerprint keystore gave back.
#[tauri::command]
async fn quick_unlock_key(state: State<'_, AppState>, key: String) -> CmdResult<String> {
    use base64::Engine;
    let bk = zeroize::Zeroizing::new(base64::engine::general_purpose::STANDARD.decode(key.trim()).map_err(|_| "quick_failed".to_string())?);
    with(&state, |v| v.quick_unlock(&bk)).map_err(|_| "quick_failed".to_string())
}

#[tauri::command]
async fn quick_disable(state: State<'_, AppState>) -> CmdResult<()> {
    with(&state, |v| v.quick_disable())?;
    #[cfg(windows)]
    { let _ = tauri::async_runtime::spawn_blocking(hello::delete).await; }
    Ok(())
}

/// PC: makes a Windows Hello key, has it sign a fixed challenge and seals the vault key with what that gives.
#[cfg(windows)]
#[tauri::command]
async fn hello_enable(state: State<'_, AppState>) -> CmdResult<()> {
    if !with(&state, |v| Ok(v.is_unlocked()))? { return Err("The vault is locked.".into()); }
    let sig = tauri::async_runtime::spawn_blocking(hello::create_and_sign).await.map_err(|e| e.to_string())??;
    let bk = vault::key_from_signature(&sig);
    with(&state, |v| v.quick_enable_with(&bk))
}

#[cfg(windows)]
#[tauri::command]
async fn hello_unlock(state: State<'_, AppState>) -> CmdResult<String> {
    let sig = tauri::async_runtime::spawn_blocking(hello::open_and_sign).await.map_err(|e| e.to_string())??;
    let bk = vault::key_from_signature(&sig);
    with(&state, |v| v.quick_unlock(bk.as_ref())).map_err(|_| "quick_failed".to_string())
}

#[cfg(not(windows))]
#[tauri::command]
async fn hello_enable() -> CmdResult<()> { Err("Windows Hello is only on PC.".into()) }
#[cfg(not(windows))]
#[tauri::command]
async fn hello_unlock() -> CmdResult<String> { Err("Windows Hello is only on PC.".into()) }

// ---------- Claude Desktop connector (PC only) ----------
#[cfg(desktop)]
pub fn mcp_bridge() { mcp::bridge() }
#[cfg(not(desktop))]
pub fn mcp_bridge() {}

#[cfg(desktop)]
#[tauri::command]
fn mcp_set(on: bool) -> CmdResult<serde_json::Value> {
    mcp::ENABLED.store(on, std::sync::atomic::Ordering::SeqCst);
    Ok(serde_json::json!({"available": true, "exe": std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default()}))
}
#[cfg(not(desktop))]
#[tauri::command]
fn mcp_set(_on: bool) -> CmdResult<serde_json::Value> { Ok(serde_json::json!({"available": false})) }

#[cfg(desktop)]
#[tauri::command]
fn mcp_reply(id: u64, result: serde_json::Value) { mcp::reply(id, result) }
#[cfg(not(desktop))]
#[tauri::command]
fn mcp_reply(_id: u64, _result: serde_json::Value) {}

#[cfg(desktop)]
#[tauri::command]
async fn mcp_setup() -> CmdResult<Vec<String>> { mcp::setup_claude_desktop() }

/// Saves Klepsydra.mcpb (a Claude Desktop extension) to Downloads and returns its path.
#[cfg(desktop)]
#[tauri::command]
async fn mcp_extension(app: tauri::AppHandle) -> CmdResult<String> {
    let dir = app.path().download_dir().or_else(|_| app.path().desktop_dir()).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || mcp::make_extension(&dir)).await.map_err(|e| e.to_string())?
        .map(|p| p.display().to_string())
}
#[cfg(not(desktop))]
#[tauri::command]
async fn mcp_extension() -> CmdResult<String> { Err("Only on PC.".into()) }
#[cfg(not(desktop))]
#[tauri::command]
async fn mcp_setup() -> CmdResult<Vec<String>> { Err("Only on PC.".into()) }

// ---------- clipboard for secrets ----------
/// Windows: copies a password or code so it stays out of clipboard history and cloud clipboard.
#[tauri::command]
async fn secret_copy(text: String) -> CmdResult<()> {
    #[cfg(windows)]
    { return tauri::async_runtime::spawn_blocking(move || clip::copy_secret(&text)).await.map_err(|e| e.to_string())?; }
    #[allow(unreachable_code)]
    { let _ = text; Err("unsupported".into()) }
}
/// Windows: empties the clipboard only if it still holds `text`.
#[tauri::command]
async fn secret_clear(text: String) -> CmdResult<bool> {
    #[cfg(windows)]
    { return tauri::async_runtime::spawn_blocking(move || clip::clear_if(&text)).await.map_err(|e| e.to_string())?; }
    #[allow(unreachable_code)]
    { let _ = text; Err("unsupported".into()) }
}

// ---------- reminders ----------
#[cfg(desktop)]
struct Reminders(std::sync::Arc<reminders::Scheduler>);
#[cfg(desktop)]
static CLOSE_TO_TRAY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// Replaces the upcoming reminders (Windows/desktop). Android schedules them with the OS from the app.
#[cfg(desktop)]
#[tauri::command]
fn reminders_set(state: State<Reminders>, items: Vec<reminders::Reminder>) -> CmdResult<()> { state.0.set(&items) }
#[cfg(not(desktop))]
#[tauri::command]
fn reminders_set(items: Vec<serde_json::Value>) -> CmdResult<()> { let _ = items; Ok(()) }

#[cfg(desktop)]
#[tauri::command]
fn reminders_test(state: State<Reminders>, item: reminders::Reminder) { state.0.add_test(item) }
#[cfg(not(desktop))]
#[tauri::command]
fn reminders_test(item: serde_json::Value) { let _ = item; }

/// Whether closing the window keeps Klepsydra running in the tray (so reminders can still pop up).
#[cfg(desktop)]
#[tauri::command]
fn set_close_to_tray(on: bool) { CLOSE_TO_TRAY.store(on, std::sync::atomic::Ordering::SeqCst) }
#[cfg(not(desktop))]
#[tauri::command]
fn set_close_to_tray(on: bool) { let _ = on; }

#[cfg(desktop)]
fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); }
}

// ---------- updates ----------
/// The update info that last passed the signature check. Installing only ever uses this.
static VERIFIED_UPDATE: Mutex<Option<serde_json::Value>> = Mutex::new(None);

/// Reads the release manifest (latest.json) and its signature (latest.json.sig), and returns the manifest
/// only if the signature matches Klepsydra's built-in update key.
#[tauri::command]
async fn update_check(url: String) -> CmdResult<String> {
    if !url.starts_with(updates::DOWNLOAD_PREFIX) && !url.starts_with("https://github.com/J3diael/klepsydra/releases/latest/download/") {
        return Err("Bad update address.".into());
    }
    let (body, sig) = tauri::async_runtime::spawn_blocking(move || -> CmdResult<(String, String)> {
        let get = |u: &str| ureq::get(u).set("User-Agent", "Klepsydra-app").timeout(std::time::Duration::from_secs(20)).call()
            .map_err(|_| "Couldn't check for updates. Check your internet connection.".to_string())?
            .into_string().map_err(|e| e.to_string());
        let body = get(&url)?;
        let sig = get(&format!("{url}.sig")).map_err(|_| "The update info has no signature, so it was ignored.".to_string())?;
        Ok((body, sig))
    }).await.map_err(|e| e.to_string())??;
    let m = updates::verify(&body, &sig)?;
    *VERIFIED_UPDATE.lock().map_err(|e| e.to_string())? = Some(m);
    Ok(body)
}

/// Windows: download the new installer named in the signed update info, check its SHA-256, run it, and close
/// Klepsydra so the installer can replace it (it reopens the app when done).
#[cfg(desktop)]
#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> CmdResult<()> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let m = VERIFIED_UPDATE.lock().map_err(|e| e.to_string())?.clone().ok_or("Check for updates first.")?;
    let url = m["windows"]["url"].as_str().unwrap_or_default().to_string();
    let sha256 = m["windows"]["sha256"].as_str().unwrap_or_default().to_string();
    if !url.starts_with(updates::DOWNLOAD_PREFIX) || sha256.len() != 64 { return Err("The update info is incomplete.".into()); }
    let path = std::env::temp_dir().join("Klepsydra-update-setup.exe");
    let p2 = path.clone();
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let resp = ureq::get(&url).set("User-Agent", "Klepsydra-app").timeout(std::time::Duration::from_secs(600)).call()
            .map_err(|_| "Couldn't download the update.".to_string())?;
        let mut bytes = Vec::new();
        resp.into_reader().take(200 * 1024 * 1024).read_to_end(&mut bytes).map_err(|_| "The download was interrupted.".to_string())?;
        let got = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
        if !got.eq_ignore_ascii_case(sha256.trim()) { return Err("The downloaded update didn't match its fingerprint, so it wasn't installed.".into()); }
        std::fs::write(&p2, &bytes).map_err(|e| e.to_string())?;
        Ok(())
    }).await.map_err(|e| e.to_string())??;
    // Make sure the latest data is on disk before handing over to the installer.
    if let Some(s) = app.try_state::<AppState>() { if let Ok(mut v) = s.0.lock() { v.lock(); } }
    std::process::Command::new(&path).args(["/P", "/R"]).spawn().map_err(|e| format!("Couldn't start the installer: {e}"))?;
    app.exit(0);
    Ok(())
}
#[cfg(mobile)]
#[tauri::command]
async fn update_install() -> CmdResult<()> { Err("On phones, updates install from the downloaded APK.".into()) }

/// Have I Been Pwned range lookup (k-anonymity). Takes only the first five
/// hex characters of a SHA-1 fingerprint; the password itself never leaves.
#[tauri::command]
async fn breach_range(prefix: String) -> CmdResult<String> {
    if prefix.len() != 5 || !prefix.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid fingerprint prefix.".into());
    }
    let url = format!("https://api.pwnedpasswords.com/range/{}", prefix.to_ascii_uppercase());
    tauri::async_runtime::spawn_blocking(move || {
        ureq::get(&url)
            .set("Add-Padding", "true")
            .set("User-Agent", "Klepsydra-app")
            .timeout(std::time::Duration::from_secs(15))
            .call()
            .map_err(|_| "Couldn't reach the leak checker. Check your internet connection.".to_string())?
            .into_string()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// System tray (desktop only): open, lock now, quit.
#[cfg(desktop)]
fn tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Open Klepsydra", true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "lock", "Lock now", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &lock, &quit])?;
    let mut tray = TrayIconBuilder::new().tooltip("Klepsydra").menu(&menu).show_menu_on_left_click(true)
        .on_menu_event(|app, ev| match ev.id.as_ref() {
            "show" => show_main(app),
            "lock" => {
                if let Some(s) = app.try_state::<AppState>() { if let Ok(mut v) = s.0.lock() { v.lock(); } }
                let _ = app.emit("lock-now", ());
            }
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Opening Klepsydra again (Start menu, shortcut) while it sits in the tray brings back the running copy.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .on_window_event(|w, ev| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                if CLOSE_TO_TRAY.load(std::sync::atomic::Ordering::SeqCst) { api.prevent_close(); let _ = w.hide(); }
            }
        });
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_biometric::init()).plugin(tauri_plugin_barcode_scanner::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(AppState(std::sync::Arc::new(Mutex::new(Vault::new(dir.join("klepsydra.db"))))));

            #[cfg(desktop)]
            tray(app)?;
            #[cfg(desktop)]
            {
                use tauri_plugin_notification::NotificationExt;
                let sched = std::sync::Arc::new(reminders::Scheduler::new(dir.join("reminders.json")));
                app.manage(Reminders(sched.clone()));
                let handle = app.handle().clone();
                std::thread::spawn(move || sched.run(|r| {
                    let _ = handle.notification().builder().title("Klepsydra reminder").body(&r.label).show();
                }));
            }
            #[cfg(desktop)]
            {
                let handle = app.handle().clone();
                mcp::start_server(move |call| { let _ = handle.emit("mcp-call", call); });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status, vault_create, vault_unlock, vault_recover, vault_save, vault_lock,
            vault_change_password, vault_new_recovery_code, vault_export_backup, vault_restore_backup,
            vault_backup_text, vault_restore_text, vault_reset, breach_range,
            reminders_set, reminders_test, set_close_to_tray, secret_copy, secret_clear,
            sync_pull, sync_push, sync_join, local_get, local_set, update_check, update_install,
            quick_status, quick_enable_key, quick_unlock_key, quick_disable, hello_enable, hello_unlock,
            mcp_set, mcp_reply, mcp_setup, mcp_extension
        ])
        .run(tauri::generate_context!())
        .expect("error while running Klepsydra");
}
