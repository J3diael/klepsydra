// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Claude Desktop starts us with --mcp: act as its connector, not as the app.
    if std::env::args().any(|a| a == "--mcp") { return klepsydra_lib::mcp_bridge(); }
    klepsydra_lib::run()
}
