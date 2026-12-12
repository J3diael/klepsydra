//! Claude Desktop connector (MCP over stdio).
//!
//! Claude Desktop starts `klepsydra.exe --mcp`. That process is a thin bridge: it answers the
//! protocol handshake itself and forwards each tool call to the running, unlocked Klepsydra app
//! over 127.0.0.1 (with a per-run secret). The app's own screen code runs the tool and saves,
//! so nothing ever touches the vault file behind the app's back. Passwords and 2FA codes are
//! never exposed: there is simply no tool for them.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

pub const IDENTIFIER: &str = "com.jediael.klepsydra";
const PREFERRED_PORT: u16 = 47321;

pub static ENABLED: AtomicBool = AtomicBool::new(false);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<Value>>> {
    static P: OnceLock<Mutex<HashMap<u64, mpsc::Sender<Value>>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Where the app tells the bridge how to reach it.
pub fn info_path() -> Option<PathBuf> {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("AppData").join("Roaming")));
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")));
    base.map(|b| b.join(IDENTIFIER).join("mcp.json"))
}

fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }

/// Starts the local endpoint inside the app. `emit` hands a call to the app's screen code.
pub fn start_server(emit: impl Fn(Value) + Send + Sync + 'static) {
    let mut secret = [0u8; 24];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut secret);
    let token = hex(&secret);
    let server = tiny_http::Server::http(("127.0.0.1", PREFERRED_PORT))
        .or_else(|_| tiny_http::Server::http(("127.0.0.1", 0)));
    let Ok(server) = server else { return };
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(PREFERRED_PORT);
    if let Some(p) = info_path() {
        if let Some(dir) = p.parent() { let _ = std::fs::create_dir_all(dir); }
        let _ = std::fs::write(&p, json!({"port": port, "token": token}).to_string());
    }
    let emit = std::sync::Arc::new(emit);
    std::thread::spawn(move || {
        for mut req in server.incoming_requests() {
            let token = token.clone();
            let emit = emit.clone();
            std::thread::spawn(move || {
                let ok_token = req.headers().iter().any(|h| h.field.equiv("x-klepsydra-token") && h.value.as_str() == token);
                let reply = if !ok_token || req.url() != "/call" || *req.method() != tiny_http::Method::Post {
                    json!({"error": "forbidden"})
                } else if !ENABLED.load(Ordering::SeqCst) {
                    json!({"error": "The Claude connector is turned off. Turn it on in Klepsydra → Settings → Claude connector."})
                } else {
                    let mut body = String::new();
                    let _ = req.as_reader().take(1_000_000).read_to_string(&mut body);
                    match serde_json::from_str::<Value>(&body) {
                        Err(_) => json!({"error": "bad request"}),
                        Ok(call) => {
                            let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
                            let (tx, rx) = mpsc::channel();
                            pending().lock().unwrap().insert(id, tx);
                            emit(json!({"id": id, "name": call["name"], "arguments": call["arguments"]}));
                            let r = rx.recv_timeout(Duration::from_secs(30))
                                .unwrap_or_else(|_| json!({"error": "Klepsydra didn't answer in time. Make sure it's open and unlocked."}));
                            pending().lock().unwrap().remove(&id);
                            r
                        }
                    }
                };
                let resp = tiny_http::Response::from_string(reply.to_string())
                    .with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap());
                let _ = req.respond(resp);
            });
        }
    });
}

/// The app's answer to a call.
pub fn reply(id: u64, result: Value) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) { let _ = tx.send(result); }
}

fn tools() -> Value {
    let s = |props: Value, req: &[&str]| json!({"type": "object", "properties": props, "required": req});
    json!([
      {"name": "get_today", "description": "Overview of the user's day in Klepsydra: date, tasks due today or overdue, today's habits, subscriptions renewing soon, and this month's spending.", "inputSchema": s(json!({}), &[])},
      {"name": "list_tasks", "description": "List tasks. view: today (due today or overdue), tomorrow, week (next 7 days), overdue, inbox (no list), all (not done), done.", "inputSchema": s(json!({"view": {"type": "string", "enum": ["today","tomorrow","week","overdue","inbox","all","done"]}, "list": {"type": "string", "description": "Only tasks in this list (name)"}, "search": {"type": "string"}}), &[])},
      {"name": "add_task", "description": "Add a task. `text` understands natural language like \"Pay rent tomorrow 3pm !high #home ^Bills every month\". Explicit fields override what's parsed.", "inputSchema": s(json!({"text": {"type": "string"}, "due": {"type": "string", "description": "YYYY-MM-DD"}, "time": {"type": "string", "description": "HH:MM 24h"}, "priority": {"type": "string", "enum": ["high","med","low",""]}, "list": {"type": "string", "description": "Must be an existing list unless create_list is true"}, "create_list": {"type": "boolean", "description": "Create the list if it doesn't exist"}, "notes": {"type": "string"}}), &["text"])},
      {"name": "complete_task", "description": "Mark a task done (repeating tasks roll forward to the next date). Use the id from list_tasks, or a title (must match exactly one open task).", "inputSchema": s(json!({"id": {"type": "string"}, "title": {"type": "string"}}), &[])},
      {"name": "update_task", "description": "Change a task's title, due date, time, priority, list or notes.", "inputSchema": s(json!({"id": {"type": "string"}, "title": {"type": "string"}, "due": {"type": "string"}, "time": {"type": "string"}, "priority": {"type": "string"}, "list": {"type": "string", "description": "Must be an existing list unless create_list is true"}, "create_list": {"type": "boolean"}, "notes": {"type": "string"}}), &["id"])},
      {"name": "list_habits", "description": "Habits with today's progress, current streak and this week's check-ins (week runs Monday to Saturday unless the user chose Monday to Sunday).", "inputSchema": s(json!({}), &[])},
      {"name": "check_habit", "description": "Record a habit check-in. Adds one (for counted habits like 8 glasses of water) unless `count` is given.", "inputSchema": s(json!({"habit": {"type": "string", "description": "Habit name or id"}, "date": {"type": "string", "description": "YYYY-MM-DD, default today"}, "count": {"type": "integer"}}), &["habit"])},
      {"name": "add_habit", "description": "Create a habit.", "inputSchema": s(json!({"name": {"type": "string"}, "times_per_day": {"type": "integer", "minimum": 1, "maximum": 12}}), &["name"])},
      {"name": "search_notes", "description": "Find notes by words in the title or text. Returns ids, titles and a preview.", "inputSchema": s(json!({"query": {"type": "string"}}), &[])},
      {"name": "read_note", "description": "Read one note in full.", "inputSchema": s(json!({"id": {"type": "string"}}), &["id"])},
      {"name": "add_note", "description": "Create a note (Markdown).", "inputSchema": s(json!({"title": {"type": "string"}, "body": {"type": "string"}}), &["title"])},
      {"name": "list_journal", "description": "Recent journal entries.", "inputSchema": s(json!({"days": {"type": "integer", "description": "How many days back, default 14"}}), &[])},
      {"name": "add_journal", "description": "Write a journal entry. mood is 1 (awful) to 5 (great).", "inputSchema": s(json!({"text": {"type": "string"}, "title": {"type": "string"}, "mood": {"type": "integer", "minimum": 1, "maximum": 5}, "date": {"type": "string"}}), &["text"])},
      {"name": "add_expense", "description": "Log an expense in Budget.", "inputSchema": s(json!({"item": {"type": "string"}, "amount": {"type": "number"}, "category": {"type": "string", "enum": ["Food","Transport","Bills","Rent","Shopping","Health","School","Family","Fun","Subscriptions","Other"]}, "date": {"type": "string"}, "notes": {"type": "string"}}), &["item", "amount"])},
      {"name": "add_income", "description": "Log income.", "inputSchema": s(json!({"source": {"type": "string"}, "amount": {"type": "number"}, "category": {"type": "string", "enum": ["Freelance","Salary","Business","Allowance","Gift","Investment","Other"]}, "date": {"type": "string"}, "notes": {"type": "string"}}), &["source", "amount"])},
      {"name": "money_summary", "description": "Income, spending by category against budgets, and totals for a month.", "inputSchema": s(json!({"month": {"type": "string", "description": "YYYY-MM, default this month"}}), &[])},
      {"name": "list_subscriptions", "description": "Subscriptions with price, cycle and next renewal date.", "inputSchema": s(json!({}), &[])}
    ])
}

const INSTRUCTIONS: &str = "Klepsydra is the user's private Life OS on this PC: tasks, habits, notes, journal, budget, income and subscriptions. It works only while the Klepsydra app is open and unlocked. Passwords and 2FA codes are never available here. Dates are YYYY-MM-DD in the user's local time; money uses the user's main currency unless told otherwise.";

fn call_app(name: &Value, args: &Value) -> Result<Value, String> {
    let closed = "Klepsydra isn't open on this PC. Open it and unlock it, then ask again.".to_string();
    let info: Value = info_path().and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok()).ok_or(closed.clone())?;
    let url = format!("http://127.0.0.1:{}/call", info["port"].as_u64().unwrap_or(PREFERRED_PORT as u64));
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(40)).try_proxy_from_env(false).build();
    let resp = agent.post(&url).set("x-klepsydra-token", info["token"].as_str().unwrap_or(""))
        .send_string(&json!({"name": name, "arguments": args}).to_string()).map_err(|_| closed)?;
    let v: Value = serde_json::from_str(&resp.into_string().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    match v.get("error").and_then(|e| e.as_str()) { Some(e) => Err(e.to_string()), None => Ok(v.get("result").cloned().unwrap_or(v)) }
}

/// One JSON-RPC message in, maybe one out.
pub fn handle(msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let id = id?; // notifications get no answer
    let result = match method {
        "initialize" => json!({
            "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "klepsydra", "title": "Klepsydra", "version": env!("CARGO_PKG_VERSION")},
            "instructions": INSTRUCTIONS
        }),
        "ping" => json!({}),
        "tools/list" => json!({"tools": tools()}),
        "resources/list" => json!({"resources": []}),
        "prompts/list" => json!({"prompts": []}),
        "tools/call" => match call_app(&msg["params"]["name"], &msg["params"]["arguments"]) {
            Ok(v) => json!({"content": [{"type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default()}], "structuredContent": if v.is_object() { v.clone() } else { json!({"result": v}) }}),
            Err(e) => json!({"content": [{"type": "text", "text": e}], "isError": true}),
        },
        _ => return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}})),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// `klepsydra --mcp`: speak MCP on stdin/stdout for Claude Desktop.
pub fn bridge() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(Value::Array(batch)) => { let r: Vec<Value> = batch.iter().filter_map(handle).collect(); if r.is_empty() { None } else { Some(Value::Array(r)) } }
            Ok(msg) => handle(&msg),
            Err(_) => Some(json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}})),
        };
        if let Some(r) = reply { let _ = writeln!(out, "{r}"); let _ = out.flush(); }
    }
}

/// Adds Klepsydra to Claude Desktop's config file(s). Returns the files written.
pub fn setup_claude_desktop() -> Result<Vec<String>, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut targets: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        if let Some(a) = std::env::var_os("APPDATA") { targets.push(PathBuf::from(a).join("Claude").join("claude_desktop_config.json")); }
        // Newer Claude Desktop builds keep settings in %LOCALAPPDATA%\Claude-Data\<package>\.
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            if let Ok(rd) = std::fs::read_dir(PathBuf::from(&l).join("Claude-Data")) {
                for e in rd.flatten() {
                    let f = e.path().join("claude_desktop_config.json");
                    if f.exists() || e.path().is_dir() { targets.push(f); }
                }
            }
            let f = PathBuf::from(&l).join("Claude-Data").join("claude_desktop_config.json");
            if f.exists() { targets.push(f); }
        }
        // Microsoft Store install keeps its own copy.
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            if let Ok(rd) = std::fs::read_dir(PathBuf::from(l).join("Packages")) {
                for e in rd.flatten() {
                    if e.file_name().to_string_lossy().starts_with("Claude_") {
                        targets.push(e.path().join("LocalCache").join("Roaming").join("Claude").join("claude_desktop_config.json"));
                    }
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(h) = std::env::var_os("HOME") { targets.push(PathBuf::from(h).join("Library/Application Support/Claude/claude_desktop_config.json")); }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(h) = std::env::var_os("HOME") { targets.push(PathBuf::from(h).join(".config/Claude/claude_desktop_config.json")); }
    let mut written = Vec::new();
    for (i, path) in targets.iter().enumerate() {
        // Write the main location always; Store copies only if that folder exists.
        if i > 0 && !path.parent().map(|p| p.exists()).unwrap_or(false) { continue; }
        let mut cfg: Value = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| json!({}));
        if !cfg.is_object() { return Err(format!("{} isn't valid JSON; fix or delete it first.", path.display())); }
        if !cfg["mcpServers"].is_object() { cfg["mcpServers"] = json!({}); }
        cfg["mcpServers"]["klepsydra"] = json!({"command": exe.display().to_string(), "args": ["--mcp"], "env": bridge_env()});
        if let Some(dir) = path.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
        if path.exists() { let _ = std::fs::copy(path, path.with_extension("json.bak")); }
        std::fs::write(path, serde_json::to_string_pretty(&cfg).unwrap()).map_err(|e| e.to_string())?;
        written.push(path.display().to_string());
    }
    Ok(written)
}

/// Environment the bridge needs to find the running app, even when Claude starts it with a bare env.
fn bridge_env() -> Value {
    let mut env = serde_json::Map::new();
    for k in ["APPDATA", "USERPROFILE", "HOME", "XDG_DATA_HOME"] {
        if let Some(v) = std::env::var_os(k) { env.insert(k.into(), json!(v.to_string_lossy())); }
    }
    Value::Object(env)
}

/// Builds Klepsydra.mcpb, a Claude Desktop extension you drag into Settings → Extensions.
/// It carries a copy of this program, which only ever runs as the connector bridge.
pub fn make_extension(dest_dir: &std::path::Path) -> Result<PathBuf, String> {
    use std::io::Write as _;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_bytes = std::fs::read(&exe).map_err(|e| e.to_string())?;
    let bin = if cfg!(windows) { "server/klepsydra.exe" } else { "server/klepsydra" };
    let tool_list: Vec<Value> = tools().as_array().unwrap().iter().map(|t| json!({"name": t["name"], "description": t["description"]})).collect();
    let manifest = json!({
        "manifest_version": "0.3",
        "name": "klepsydra",
        "display_name": "Klepsydra",
        "version": env!("CARGO_PKG_VERSION"),
        "description": "Your Klepsydra tasks, habits, notes, journal and money, while the app is open and unlocked on this PC. Never passwords or 2FA codes.",
        "author": {"name": "JEDIAEL"},
        "homepage": "https://github.com/J3diael/klepsydra",
        "icon": "icon.png",
        "server": {"type": "binary", "entry_point": bin,
                   "mcp_config": {"command": format!("${{__dirname}}/{bin}"), "args": ["--mcp"], "env": bridge_env()}},
        "tools": tool_list,
        "compatibility": {"platforms": [if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" }]}
    });
    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let path = dest_dir.join("Klepsydra.mcpb");
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut z = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    z.start_file("manifest.json", opts).map_err(|e| e.to_string())?;
    z.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes()).map_err(|e| e.to_string())?;
    z.start_file("icon.png", opts).map_err(|e| e.to_string())?;
    z.write_all(include_bytes!("../icons/128x128.png")).map_err(|e| e.to_string())?;
    z.start_file(bin, opts.unix_permissions(0o755)).map_err(|e| e.to_string())?;
    z.write_all(&exe_bytes).map_err(|e| e.to_string())?;
    z.finish().map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handshake_and_list() {
        let init = handle(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}})).unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "klepsydra");
        assert!(handle(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
        let list = handle(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
        let names: Vec<String> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert!(names.contains(&"add_task".to_string()));
        assert!(!names.iter().any(|n| n.contains("password") || n.contains("login") || n.contains("totp")));
    }

    #[test]
    fn call_round_trip_through_app() {
        let dir = std::env::temp_dir().join(format!("klep-mcp-{}", std::process::id()));
        std::env::set_var("XDG_DATA_HOME", &dir);
        // App closed: friendly error, not a crash.
        let closed = handle(&json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_today","arguments":{}}})).unwrap();
        assert_eq!(closed["result"]["isError"], true);
        start_server(|call| {
            let id = call["id"].as_u64().unwrap();
            let name = call["name"].as_str().unwrap().to_string();
            std::thread::spawn(move || reply(id, json!({"result": {"ran": name}})));
        });
        // Turned off in Settings.
        ENABLED.store(false, Ordering::SeqCst);
        let off = handle(&json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_today","arguments":{}}})).unwrap();
        assert_eq!(off["result"]["isError"], true);
        assert!(off["result"]["content"][0]["text"].as_str().unwrap().contains("turned off"));
        ENABLED.store(true, Ordering::SeqCst);
        let ok = handle(&json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"get_today","arguments":{}}})).unwrap();
        assert_eq!(ok["result"]["structuredContent"]["ran"], "get_today");
        // Wrong secret is refused.
        let info: Value = serde_json::from_str(&std::fs::read_to_string(info_path().unwrap()).unwrap()).unwrap();
        let r = ureq::post(&format!("http://127.0.0.1:{}/call", info["port"])).set("x-klepsydra-token", "nope").send_string("{}").unwrap().into_string().unwrap();
        assert!(r.contains("forbidden"));
        let ext = make_extension(&dir.join("out")).unwrap();
        let mut zr = zip::ZipArchive::new(std::fs::File::open(&ext).unwrap()).unwrap();
        let mut m = String::new();
        zr.by_name("manifest.json").unwrap().read_to_string(&mut m).unwrap();
        let mv: Value = serde_json::from_str(&m).unwrap();
        if let Some(o) = std::env::var_os("MCPB_OUT") { std::fs::copy(&ext, o).unwrap(); }
        assert_eq!(mv["server"]["type"], "binary");
        assert!(zr.by_name(mv["server"]["entry_point"].as_str().unwrap()).is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }
}
