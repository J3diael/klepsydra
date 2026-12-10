mod vault;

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

struct AppState(Mutex<Vault>);

type CmdResult<T> = Result<T, String>;

fn with<T>(state: &State<AppState>, f: impl FnOnce(&mut Vault) -> vault::R<T>) -> CmdResult<T> {
    let mut v = state.0.lock().map_err(|_| "Vault is busy, try again.".to_string())?;
    f(&mut v).map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
struct Status { exists: bool, unlocked: bool, path: String }

#[tauri::command]
fn vault_status(state: State<AppState>) -> CmdResult<Status> {
    with(&state, |v| Ok(Status { exists: v.exists(), unlocked: v.is_unlocked(), path: v.path().display().to_string() }))
}

#[tauri::command]
async fn vault_create(state: State<'_, AppState>, password: String, data: String) -> CmdResult<String> {
    with(&state, |v| v.create(&password, &data))
}

#[tauri::command]
async fn vault_unlock(state: State<'_, AppState>, password: String) -> CmdResult<String> {
    with(&state, |v| v.unlock(&password))
}

#[tauri::command]
async fn vault_recover(state: State<'_, AppState>, code: String, new_password: String) -> CmdResult<String> {
    with(&state, |v| v.recover(&code, &new_password))
}

#[tauri::command]
async fn vault_save(state: State<'_, AppState>, data: String) -> CmdResult<()> {
    with(&state, |v| v.save(&data))
}

#[tauri::command]
fn vault_lock(state: State<AppState>) -> CmdResult<()> {
    with(&state, |v| { v.lock(); Ok(()) })
}

#[tauri::command]
async fn vault_change_password(state: State<'_, AppState>, old: String, new: String) -> CmdResult<()> {
    with(&state, |v| v.change_password(&old, &new))
}

#[tauri::command]
async fn vault_new_recovery_code(state: State<'_, AppState>, password: String) -> CmdResult<String> {
    with(&state, |v| v.new_recovery(&password))
}

#[tauri::command]
async fn vault_export_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    with(&state, |v| v.export_backup(&PathBuf::from(path)))
}

#[tauri::command]
async fn vault_restore_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    with(&state, |v| v.restore_backup(&PathBuf::from(path)))
}

/// Backup as text, so the app can save it anywhere (Android hands back content:// links, not paths).
#[tauri::command]
async fn vault_backup_text(state: State<'_, AppState>) -> CmdResult<String> {
    with(&state, |v| v.backup_json())
}

#[tauri::command]
async fn vault_restore_text(state: State<'_, AppState>, contents: String) -> CmdResult<()> {
    with(&state, |v| v.restore_json(contents.as_bytes()))
}

#[tauri::command]
fn vault_reset(state: State<AppState>) -> CmdResult<()> {
    with(&state, |v| v.reset())
}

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
            "show" => if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); },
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
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(AppState(Mutex::new(Vault::new(dir.join("klepsydra.db")))));

            #[cfg(desktop)]
            tray(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status, vault_create, vault_unlock, vault_recover, vault_save, vault_lock,
            vault_change_password, vault_new_recovery_code, vault_export_backup, vault_restore_backup,
            vault_backup_text, vault_restore_text, vault_reset, breach_range
        ])
        .run(tauri::generate_context!())
        .expect("error while running Klepsydra");
}
