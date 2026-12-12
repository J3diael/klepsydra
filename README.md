# Klepsydra

A private, offline Life OS for Windows: passwords, notes, tasks, calendar, income, and more, in one encrypted file on your own computer.

## Install

1. Open the **Releases** page of this repository (right side of the main page).
2. Download `Klepsydra_<version>_x64-setup.exe` and run it.
3. If Windows shows "Windows protected your PC", click **More info → Run anyway**. The app isn't signed with a paid certificate.

## Where your data lives

One file: `%APPDATA%\com.jediael.klepsydra\klepsydra.db`.
Everything inside is encrypted with AES-256-GCM. The key comes from your master password via Argon2id (64 MB, 3 passes), and a recovery code can also unlock it.
The app makes no network requests.

Make backups in **Settings → Save encrypted backup**. Restore them with **Restore a backup**.
Old HTML Jediael or My Vault backups go in through **Settings → Import from Jediael or My Vault**.

## Build stages

1. Jediael features as a Windows app with the Rust engine (v0.1)
2. Pomodoro focus, habits, journal, budget and expenses, subscriptions (v0.2)
3. 2FA codes and breach check (v0.3)
4. Klepsydra to-do features: lists, quick add, repeats, priority matrix, reminders (v0.4)
5. Android app (v0.5): APK built by GitHub Actions. 
6. Offline-first sync between devices (v0.6): end-to-end encrypted, through your own relay in `sync-server/` (a Vercel function with private Blob storage). The relay only stores locked data.
7. In-app updates (v0.7): each release publishes `latest.json`; the apps check it and update with one click (Windows installs and reopens; Android downloads the APK).
8. Fingerprint and menu (v0.8): fingerprint unlock on Android (key sealed in the Android Keystore) and Windows Hello on PC (key protected by Windows DPAPI); a collapsible menu; Lucide icons; brand logos from simple-icons (CC0) for vault and subscription entries, bundled so nothing is fetched online.

9. Claude connector (v0.9, PC): `klepsydra.exe --mcp` is an MCP stdio server for Claude Desktop. It forwards tool calls to the running, unlocked app over 127.0.0.1 with a per-run secret (see `src-tauri/src/mcp.rs`). Tools cover tasks, habits, notes, journal, budget, income and subscriptions; there are no tools for logins or 2FA codes. Off by default; Settings → Claude connector turns it on and writes Claude Desktop's config.

## For developers

```
npm ci
npm run tauri dev      # run locally
npm run tauri build    # build an installer
cd src-tauri && cargo test --lib vault
```
