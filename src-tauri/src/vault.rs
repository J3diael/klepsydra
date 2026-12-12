//! Klepsydra's encrypted vault.
//!
//! Layout on disk: one SQLite file with a tiny key/value table.
//!   "header" -> JSON: KDF params + the data key wrapped twice
//!               (once by the master password, once by the recovery code)
//!   "data"   -> nonce (12 bytes) || AES-256-GCM ciphertext of the app's JSON
//!
//! Keys are derived with Argon2id. The data key lives in memory only while
//! unlocked and is zeroized on lock.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

pub const APP: &str = "Klepsydra";
pub const FORMAT: u32 = 1;
const B32: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Kdf {
    pub alg: String, // "argon2id"
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

impl Kdf {
    pub fn default_params() -> Self {
        Kdf { alg: "argon2id".into(), m_kib: 64 * 1024, t: 3, p: 1 }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Wrapped {
    pub salt: String,
    pub nonce: String,
    pub key: String,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Header {
    pub app: String,
    pub format: u32,
    pub kdf: Kdf,
    pub pw: Wrapped,
    pub rc: Wrapped,
}

#[derive(Serialize, Deserialize)]
pub struct Backup {
    pub app: String,
    pub format: u32,
    pub kind: String, // "backup"
    pub header: Header,
    pub data: String, // base64(nonce || ciphertext)
}

#[derive(Debug)]
pub enum VaultError {
    NoVault,
    Exists,
    Locked,
    WrongSecret,
    WeakPassword,
    BadBackup,
    OtherVault,
    Io(String),
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let s = match self {
            VaultError::NoVault => "No vault exists yet.".to_string(),
            VaultError::Exists => "A vault already exists.".to_string(),
            VaultError::Locked => "The vault is locked.".to_string(),
            VaultError::WrongSecret => "wrong_secret".to_string(),
            VaultError::WeakPassword => "Use at least 12 characters.".to_string(),
            VaultError::BadBackup => "That file isn't a Klepsydra backup.".to_string(),
            VaultError::OtherVault => "sync_other_vault".to_string(),
            VaultError::Io(e) => format!("Couldn't read or write the vault file: {e}"),
        };
        f.write_str(&s)
    }
}

impl From<rusqlite::Error> for VaultError {
    fn from(e: rusqlite::Error) -> Self { VaultError::Io(e.to_string()) }
}
impl From<std::io::Error> for VaultError {
    fn from(e: std::io::Error) -> Self { VaultError::Io(e.to_string()) }
}
impl From<serde_json::Error> for VaultError {
    fn from(_: serde_json::Error) -> Self { VaultError::BadBackup }
}

pub type R<T> = Result<T, VaultError>;

fn rand_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    OsRng.fill_bytes(&mut b);
    b
}

fn derive(secret: &str, salt: &[u8], kdf: &Kdf) -> R<Zeroizing<[u8; 32]>> {
    if kdf.alg != "argon2id" { return Err(VaultError::BadBackup); }
    let params = Params::new(kdf.m_kib, kdf.t, kdf.p, Some(32)).map_err(|_| VaultError::BadBackup)?;
    let a = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = Zeroizing::new([0u8; 32]);
    a.hash_password_into(secret.as_bytes(), salt, out.as_mut()).map_err(|_| VaultError::BadBackup)?;
    Ok(out)
}

fn seal(key: &[u8; 32], plain: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    let nonce = rand_bytes::<12>();
    let ct = cipher.encrypt(Nonce::from_slice(&nonce), plain).expect("encrypt");
    (nonce.to_vec(), ct)
}

fn open(key: &[u8; 32], nonce: &[u8], ct: &[u8]) -> R<Zeroizing<Vec<u8>>> {
    if nonce.len() != 12 { return Err(VaultError::BadBackup); }
    let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    cipher.decrypt(Nonce::from_slice(nonce), ct).map(Zeroizing::new).map_err(|_| VaultError::WrongSecret)
}

fn wrap(dek: &[u8; 32], secret: &str, kdf: &Kdf) -> R<Wrapped> {
    let salt = rand_bytes::<16>();
    let kek = derive(secret, &salt, kdf)?;
    let (nonce, ct) = seal(&kek, dek);
    Ok(Wrapped { salt: B64.encode(salt), nonce: B64.encode(nonce), key: B64.encode(ct) })
}

fn unwrap(w: &Wrapped, secret: &str, kdf: &Kdf) -> R<Zeroizing<[u8; 32]>> {
    let dec = |s: &str| B64.decode(s).map_err(|_| VaultError::BadBackup);
    let kek = derive(secret, &dec(&w.salt)?, kdf)?;
    let raw = open(&kek, &dec(&w.nonce)?, &dec(&w.key)?)?;
    if raw.len() != 32 { return Err(VaultError::BadBackup); }
    let mut k = Zeroizing::new([0u8; 32]);
    k.copy_from_slice(&raw);
    Ok(k)
}

pub fn norm_code(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect()
}

pub fn new_recovery_code() -> String {
    let bytes = rand_bytes::<25>();
    let chars: Vec<char> = bytes.iter().map(|b| B32[(*b as usize) % 32] as char).collect();
    chars.chunks(5).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

/// The vault file plus (while unlocked) the data key.
pub struct Vault {
    path: PathBuf,
    kdf: Kdf,
    dek: Option<Zeroizing<[u8; 32]>>,
}

impl Vault {
    pub fn new(path: PathBuf) -> Self { Vault { path, kdf: Kdf::default_params(), dek: None } }

    #[cfg(test)]
    pub fn with_kdf(path: PathBuf, kdf: Kdf) -> Self { Vault { path, kdf, dek: None } }

    pub fn path(&self) -> &Path { &self.path }
    pub fn is_unlocked(&self) -> bool { self.dek.is_some() }

    fn conn(&self) -> R<Connection> {
        if let Some(dir) = self.path.parent() { std::fs::create_dir_all(dir)?; }
        let c = Connection::open(&self.path)?;
        c.execute_batch("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB NOT NULL);")?;
        Ok(c)
    }
    fn get(&self, k: &str) -> R<Option<Vec<u8>>> {
        if !self.path.exists() { return Ok(None); }
        Ok(self.conn()?.query_row("SELECT v FROM kv WHERE k = ?1", params![k], |r| r.get(0)).optional()?)
    }
    fn header(&self) -> R<Header> {
        let raw = self.get("header")?.ok_or(VaultError::NoVault)?;
        Ok(serde_json::from_slice(&raw)?)
    }
    fn write(&self, header: Option<&Header>, data: Option<&[u8]>) -> R<()> {
        let mut c = self.conn()?;
        let tx = c.transaction()?;
        if let Some(h) = header {
            tx.execute("INSERT OR REPLACE INTO kv (k, v) VALUES ('header', ?1)", params![serde_json::to_vec(h)?])?;
        }
        if let Some(d) = data {
            tx.execute("INSERT OR REPLACE INTO kv (k, v) VALUES ('data', ?1)", params![d])?;
        }
        tx.commit()?;
        Ok(())
    }
    fn encrypt_data(&self, json: &str) -> R<Vec<u8>> {
        let dek = self.dek.as_ref().ok_or(VaultError::Locked)?;
        let (mut nonce, ct) = seal(dek, json.as_bytes());
        nonce.extend_from_slice(&ct);
        Ok(nonce)
    }
    fn decrypt_data(&self, dek: &[u8; 32]) -> R<String> {
        let blob = self.get("data")?.ok_or(VaultError::NoVault)?;
        if blob.len() < 13 { return Err(VaultError::BadBackup); }
        let plain = open(dek, &blob[..12], &blob[12..])?;
        String::from_utf8(plain.to_vec()).map_err(|_| VaultError::BadBackup)
    }

    pub fn exists(&self) -> bool { matches!(self.get("header"), Ok(Some(_))) }

    /// Creates a new vault. Returns the recovery code (shown once).
    pub fn create(&mut self, password: &str, json: &str) -> R<String> {
        if self.exists() { return Err(VaultError::Exists); }
        if password.chars().count() < 12 { return Err(VaultError::WeakPassword); }
        let dek = Zeroizing::new(rand_bytes::<32>());
        let code = new_recovery_code();
        let header = Header {
            app: APP.into(), format: FORMAT, kdf: self.kdf.clone(),
            pw: wrap(&dek, password, &self.kdf)?, rc: wrap(&dek, &norm_code(&code), &self.kdf)?,
        };
        self.dek = Some(dek);
        let data = self.encrypt_data(json)?;
        self.write(Some(&header), Some(&data))?;
        Ok(code)
    }

    pub fn unlock(&mut self, password: &str) -> R<String> {
        let h = self.header()?;
        let dek = unwrap(&h.pw, password, &h.kdf)?;
        let json = self.decrypt_data(&dek)?;
        self.dek = Some(dek);
        Ok(json)
    }

    /// Unlock with the recovery code and set a new master password.
    pub fn recover(&mut self, code: &str, new_password: &str) -> R<String> {
        if new_password.chars().count() < 12 { return Err(VaultError::WeakPassword); }
        let mut h = self.header()?;
        let dek = unwrap(&h.rc, &norm_code(code), &h.kdf)?;
        let json = self.decrypt_data(&dek)?;
        h.pw = wrap(&dek, new_password, &h.kdf)?;
        self.write(Some(&h), None)?;
        self.dek = Some(dek);
        Ok(json)
    }

    pub fn save(&self, json: &str) -> R<()> {
        let data = self.encrypt_data(json)?;
        self.write(None, Some(&data))
    }

    pub fn lock(&mut self) { self.dek = None; }

    pub fn change_password(&mut self, old: &str, new: &str) -> R<()> {
        if new.chars().count() < 12 { return Err(VaultError::WeakPassword); }
        let mut h = self.header()?;
        let dek = unwrap(&h.pw, old, &h.kdf)?;
        h.pw = wrap(&dek, new, &h.kdf)?;
        self.write(Some(&h), None)
    }

    pub fn new_recovery(&mut self, password: &str) -> R<String> {
        let mut h = self.header()?;
        let dek = unwrap(&h.pw, password, &h.kdf)?;
        let code = new_recovery_code();
        h.rc = wrap(&dek, &norm_code(&code), &h.kdf)?;
        self.write(Some(&h), None)?;
        Ok(code)
    }

    /// The encrypted backup as JSON text (still locked by the master password).
    pub fn backup_json(&self) -> R<String> {
        if !self.is_unlocked() { return Err(VaultError::Locked); }
        let b = Backup {
            app: APP.into(), format: FORMAT, kind: "backup".into(),
            header: self.header()?,
            data: B64.encode(self.get("data")?.ok_or(VaultError::NoVault)?),
        };
        Ok(serde_json::to_string_pretty(&b)?)
    }

    pub fn export_backup(&self, dest: &Path) -> R<()> {
        let json = self.backup_json()?;
        let tmp = dest.with_extension("tmp");
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, dest)?;
        Ok(())
    }

    /// Replaces this vault with backup JSON text. Locks afterwards.
    pub fn restore_json(&mut self, raw: &[u8]) -> R<()> {
        let b: Backup = serde_json::from_slice(raw).map_err(|_| VaultError::BadBackup)?;
        if b.app != APP || b.format != FORMAT || b.header.app != APP { return Err(VaultError::BadBackup); }
        let data = B64.decode(&b.data).map_err(|_| VaultError::BadBackup)?;
        if data.len() < 13 { return Err(VaultError::BadBackup); }
        self.lock();
        self.clear_local()?;
        self.write(Some(&b.header), Some(&data))
    }

    // ---------- sync ----------
    /// A locked copy of `json` for the sync server: same format as a backup file.
    pub fn sync_envelope(&self, json: &str) -> R<String> {
        let b = Backup { app: APP.into(), format: FORMAT, kind: "sync".into(), header: self.header()?, data: B64.encode(self.encrypt_data(json)?) };
        Ok(serde_json::to_string(&b)?)
    }

    /// Opens a locked copy from the sync server with this vault's key. If another
    /// device changed the master password or recovery code, adopts that change.
    pub fn sync_open(&self, raw: &[u8]) -> R<String> {
        let dek = self.dek.as_ref().ok_or(VaultError::Locked)?;
        let b: Backup = serde_json::from_slice(raw).map_err(|_| VaultError::BadBackup)?;
        if b.app != APP || b.header.app != APP { return Err(VaultError::BadBackup); }
        let blob = B64.decode(&b.data).map_err(|_| VaultError::BadBackup)?;
        if blob.len() < 13 { return Err(VaultError::BadBackup); }
        let plain = open(dek, &blob[..12], &blob[12..]).map_err(|_| VaultError::OtherVault)?;
        // The data opened with our key, so it came from one of your devices: take its header too.
        if serde_json::to_string(&self.header()?)? != serde_json::to_string(&b.header)? {
            self.write(Some(&b.header), None)?;
        }
        String::from_utf8(plain.to_vec()).map_err(|_| VaultError::BadBackup)
    }

    /// Joins a synced vault: checks the password against the downloaded copy first,
    /// so a wrong password never replaces what's on this device.
    pub fn join_json(&mut self, raw: &[u8], password: &str) -> R<String> {
        let b: Backup = serde_json::from_slice(raw).map_err(|_| VaultError::BadBackup)?;
        if b.app != APP || b.header.app != APP { return Err(VaultError::BadBackup); }
        unwrap(&b.header.pw, password, &b.header.kdf)?;
        self.restore_json(raw)?;
        self.unlock(password)
    }

    /// Per-device notes (sync bookkeeping), encrypted with the vault key, never synced.
    pub fn local_get(&self, key: &str) -> R<Option<String>> {
        let dek = self.dek.as_ref().ok_or(VaultError::Locked)?;
        match self.get(&format!("local:{key}"))? {
            None => Ok(None),
            Some(blob) if blob.len() >= 13 => {
                let plain = open(dek, &blob[..12], &blob[12..])?;
                Ok(Some(String::from_utf8(plain.to_vec()).map_err(|_| VaultError::BadBackup)?))
            }
            Some(_) => Ok(None),
        }
    }
    pub fn local_set(&self, key: &str, value: Option<&str>) -> R<()> {
        let c = self.conn()?;
        match value {
            None => { c.execute("DELETE FROM kv WHERE k = ?1", params![format!("local:{key}")])?; }
            Some(v) => { let blob = self.encrypt_data(v)?; c.execute("INSERT OR REPLACE INTO kv (k, v) VALUES (?1, ?2)", params![format!("local:{key}"), blob])?; }
        }
        Ok(())
    }
    // ---------- quick unlock (fingerprint / Windows Hello) ----------
    /// Makes a fresh device key that can unlock this vault without the password.
    /// The caller protects it with the phone's fingerprint keystore or Windows.
    pub fn quick_enable(&self) -> R<Zeroizing<[u8; 32]>> {
        let dek = self.dek.as_ref().ok_or(VaultError::Locked)?;
        let bk = Zeroizing::new(rand_bytes::<32>());
        let (nonce, ct) = seal(&bk, dek.as_ref());
        let blob = [nonce, ct].concat();
        self.conn()?.execute("INSERT OR REPLACE INTO kv (k, v) VALUES ('local:quick', ?1)", params![blob])?;
        Ok(bk)
    }
    pub fn quick_on(&self) -> bool { matches!(self.get("local:quick"), Ok(Some(_))) }
    pub fn quick_disable(&self) -> R<()> {
        if self.path.exists() { self.conn()?.execute("DELETE FROM kv WHERE k IN ('local:quick', 'local:quick_os')", [])?; }
        Ok(())
    }
    pub fn quick_unlock(&mut self, bk: &[u8]) -> R<String> {
        if bk.len() != 32 { return Err(VaultError::WrongSecret); }
        let blob = self.get("local:quick")?.ok_or(VaultError::WrongSecret)?;
        if blob.len() < 13 { return Err(VaultError::WrongSecret); }
        let mut key = Zeroizing::new([0u8; 32]);
        key.copy_from_slice(bk);
        let raw = open(&key, &blob[..12], &blob[12..])?;
        if raw.len() != 32 { return Err(VaultError::BadBackup); }
        let mut dek = Zeroizing::new([0u8; 32]);
        dek.copy_from_slice(&raw);
        let json = self.decrypt_data(&dek)?;
        self.dek = Some(dek);
        Ok(json)
    }
    /// Raw per-device bytes that are already protected by the OS (Windows DPAPI).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn os_blob_get(&self) -> R<Option<Vec<u8>>> { self.get("local:quick_os") }
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn os_blob_set(&self, blob: &[u8]) -> R<()> {
        self.conn()?.execute("INSERT OR REPLACE INTO kv (k, v) VALUES ('local:quick_os', ?1)", params![blob])?;
        Ok(())
    }

    fn clear_local(&self) -> R<()> {
        if self.path.exists() { self.conn()?.execute("DELETE FROM kv WHERE k LIKE 'local:%'", [])?; }
        Ok(())
    }

    /// Replaces this vault with a backup file. Locks afterwards.
    pub fn restore_backup(&mut self, src: &Path) -> R<()> {
        let raw = std::fs::read(src)?;
        self.restore_json(&raw)
    }

    pub fn reset(&mut self) -> R<()> {
        self.lock();
        if self.path.exists() { std::fs::remove_file(&self.path)?; }
        for ext in ["db-wal", "db-shm", "db-journal"] {
            let p = self.path.with_extension(ext);
            if p.exists() { let _ = std::fs::remove_file(p); }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fast() -> Kdf { Kdf { alg: "argon2id".into(), m_kib: 1024, t: 1, p: 1 } }
    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("klep-test-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d.join("klepsydra.db")
    }

    #[test]
    fn full_lifecycle() {
        let p = tmp("life");
        let mut v = Vault::with_kdf(p.clone(), fast());
        assert!(!v.exists());
        assert!(matches!(v.create("short", "{}"), Err(VaultError::WeakPassword)));
        let code = v.create("correct-horse-battery", r#"{"secret":"hunter2"}"#).unwrap();
        assert_eq!(code.len(), 29);
        // nothing readable on disk
        let disk = std::fs::read(&p).unwrap();
        assert!(!disk.windows(7).any(|w| w == b"hunter2"));
        v.save(r#"{"secret":"pa55word-xyz"}"#).unwrap();
        v.lock();
        assert!(matches!(v.unlock("wrong-password-123"), Err(VaultError::WrongSecret)));
        assert_eq!(v.unlock("correct-horse-battery").unwrap(), r#"{"secret":"pa55word-xyz"}"#);
        // recovery code (lowercase, spaces) sets a new password
        v.lock();
        let messy = code.to_lowercase().replace('-', " ");
        v.recover(&messy, "brand-new-password").unwrap();
        v.lock();
        assert!(v.unlock("correct-horse-battery").is_err());
        assert!(v.unlock("brand-new-password").is_ok());
        // change password
        v.change_password("brand-new-password", "third-password-here").unwrap();
        v.lock();
        assert!(v.unlock("third-password-here").is_ok());
        // new recovery code invalidates old one
        let code2 = v.new_recovery("third-password-here").unwrap();
        v.lock();
        assert!(v.recover(&code, "whatever-long-pw").is_err());
        assert!(v.recover(&code2, "fourth-password-x").is_ok());
        // backup + restore
        let bk = p.with_file_name("backup.json");
        v.export_backup(&bk).unwrap();
        v.save(r#"{"secret":"changed-after"}"#).unwrap();
        v.restore_backup(&bk).unwrap();
        assert!(!v.is_unlocked());
        assert_eq!(v.unlock("fourth-password-x").unwrap(), r#"{"secret":"pa55word-xyz"}"#);
        // garbage backup refused
        std::fs::write(&bk, b"{\"app\":\"MyVault\"}").unwrap();
        assert!(matches!(v.restore_backup(&bk), Err(VaultError::BadBackup)));
        // reset
        v.reset().unwrap();
        assert!(!v.exists());
    }

    #[test]
    fn sync_round_trip() {
        let (pa, pb) = (tmp("sync-a"), tmp("sync-b"));
        let mut a = Vault::with_kdf(pa.clone(), fast());
        a.create("correct horse battery", r#"{"n":1}"#).unwrap();
        a.local_set("state", Some("etag-1")).unwrap();
        assert_eq!(a.local_get("state").unwrap().as_deref(), Some("etag-1"));
        let env = a.sync_envelope(r#"{"n":2}"#).unwrap();
        // Second device joins from the envelope with the same password.
        let mut b = Vault::with_kdf(pb.clone(), fast());
        b.restore_json(env.as_bytes()).unwrap();
        assert_eq!(b.unlock("correct horse battery").unwrap(), r#"{"n":2}"#);
        // Password change on B travels to A with the next envelope.
        b.change_password("correct horse battery", "new password here!!").unwrap();
        let env2 = b.sync_envelope(r#"{"n":3}"#).unwrap();
        assert_eq!(a.sync_open(env2.as_bytes()).unwrap(), r#"{"n":3}"#);
        a.lock();
        assert!(a.unlock("correct horse battery").is_err());
        a.unlock("new password here!!").unwrap();
        // A vault with a different key can't open it.
        let mut c = Vault::with_kdf(tmp("sync-c"), fast());
        c.create("another password!!", "{}").unwrap();
        assert!(matches!(c.sync_open(env2.as_bytes()), Err(VaultError::OtherVault)));
        // Joining with a wrong password leaves this device untouched.
        let pd = tmp("sync-d");
        let mut d = Vault::with_kdf(pd, fast());
        d.create("phone password!!", r#"{"phone":1}"#).unwrap();
        assert!(d.join_json(env2.as_bytes(), "nope nope nope").is_err());
        assert_eq!(d.unlock("phone password!!").unwrap(), r#"{"phone":1}"#);
        assert_eq!(d.join_json(env2.as_bytes(), "new password here!!").unwrap(), r#"{"n":3}"#);
        // Restoring clears per-device notes.
        a.restore_json(env2.as_bytes()).unwrap();
        a.unlock("new password here!!").unwrap();
        assert_eq!(a.local_get("state").unwrap(), None);
    }

    #[test]
    fn quick_unlock_round_trip() {
        let p = tmp("quick");
        let mut v = Vault::with_kdf(p.clone(), fast());
        v.create("correct horse battery", r#"{"a":1}"#).unwrap();
        assert!(!v.quick_on());
        let bk = v.quick_enable().unwrap();
        assert!(v.quick_on());
        v.lock();
        assert!(v.quick_unlock(&[7u8; 32]).is_err());
        assert_eq!(v.quick_unlock(bk.as_ref()).unwrap(), r#"{"a":1}"#);
        // still works after a password change (same data key)
        v.change_password("correct horse battery", "another long password").unwrap();
        v.lock();
        assert!(v.quick_unlock(bk.as_ref()).is_ok());
        // restoring a backup clears it
        let b = v.backup_json().unwrap();
        v.restore_json(b.as_bytes()).unwrap();
        assert!(!v.quick_on());
        assert!(v.quick_unlock(bk.as_ref()).is_err());
        v.unlock("another long password").unwrap();
        v.quick_enable().unwrap();
        v.quick_disable().unwrap();
        assert!(!v.quick_on());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn default_kdf_is_strong() {
        let k = Kdf::default_params();
        assert_eq!(k.alg, "argon2id");
        assert!(k.m_kib >= 64 * 1024 && k.t >= 3);
    }
}
