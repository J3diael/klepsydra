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
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::Sha256;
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
    /// Refuses settings no Klepsydra ever writes: too weak to protect anything, or so heavy that opening a
    /// planted file would freeze the device. Memory 8 MiB–1 GiB, 1–10 passes, 1–4 lanes.
    pub fn in_range(&self) -> bool {
        self.alg == "argon2id" && (8 * 1024..=1024 * 1024).contains(&self.m_kib) && (1..=10).contains(&self.t) && (1..=4).contains(&self.p)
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
    /// Goes up by one on every password or recovery-code change, so sync never takes an older header.
    #[serde(default)]
    pub ver: u64,
    /// HMAC-SHA256 over `canonical()`, keyed from the data key. Only someone holding the data key can make
    /// one, so a sync server can't swap in other KDF settings, wrapped keys or an older header.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac: Option<String>,
}

type HmacSha256 = Hmac<Sha256>;

impl Header {
    /// Every field except the MAC, in a fixed text form that won't change if fields are added later.
    fn canonical(&self) -> String {
        let w = |x: &Wrapped| format!("{}.{}.{}", x.salt, x.nonce, x.key);
        format!("klepsydra-header-v1|{}|{}|{}|{}|{}|{}|{}|{}|{}", self.app, self.format, self.ver,
            self.kdf.alg, self.kdf.m_kib, self.kdf.t, self.kdf.p, w(&self.pw), w(&self.rc))
    }
    fn mac_with(&self, dek: &[u8; 32]) -> HmacSha256 {
        let mut key = Zeroizing::new([0u8; 32]);
        Hkdf::<Sha256>::new(None, dek).expand(b"klepsydra-header-mac", key.as_mut()).expect("32 bytes");
        let mut m = <HmacSha256 as Mac>::new_from_slice(key.as_ref()).expect("any key length");
        m.update(self.canonical().as_bytes());
        m
    }
    pub fn sign(&mut self, dek: &[u8; 32]) {
        self.mac = Some(B64.encode(self.mac_with(dek).finalize().into_bytes()));
    }
    /// None: no MAC (made by Klepsydra before 0.10.1). Some(true/false): MAC present and (in)valid.
    pub fn check(&self, dek: &[u8; 32]) -> Option<bool> {
        let tag = B64.decode(self.mac.as_ref()?).ok();
        Some(tag.map(|t| self.mac_with(dek).verify_slice(&t).is_ok()).unwrap_or(false))
    }
    fn same_keys(&self, o: &Header) -> bool { self.canonical() == o.canonical() }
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
    HeaderTampered,
    OldHeader,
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
            VaultError::HeaderTampered => "header_tampered".to_string(),
            VaultError::OldHeader => "sync_old_header".to_string(),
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
    if !kdf.in_range() { return Err(VaultError::BadBackup); }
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

/// Turns a Windows Hello signature (the same bytes every time for the same key and challenge) into the
/// 32-byte device key.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn key_from_signature(sig: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut k = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(b"klepsydra-hello-v1"), sig).expand(b"klepsydra-quick-key", k.as_mut()).expect("32 bytes");
    k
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
        let mut header = Header {
            app: APP.into(), format: FORMAT, kdf: self.kdf.clone(),
            pw: wrap(&dek, password, &self.kdf)?, rc: wrap(&dek, &norm_code(&code), &self.kdf)?,
            ver: 1, mac: None,
        };
        header.sign(&dek);
        self.dek = Some(dek);
        let data = self.encrypt_data(json)?;
        self.write(Some(&header), Some(&data))?;
        Ok(code)
    }

    pub fn unlock(&mut self, password: &str) -> R<String> {
        let h = self.header()?;
        let dek = unwrap(&h.pw, password, &h.kdf)?;
        let json = self.decrypt_data(&dek)?;
        self.seal_header(h, &dek)?;
        self.dek = Some(dek);
        Ok(json)
    }

    /// After a successful unlock: a header without a MAC (older Klepsydra or an older backup) gets one;
    /// a header whose MAC doesn't match was changed by someone without the key, so it's refused.
    fn seal_header(&self, mut h: Header, dek: &[u8; 32]) -> R<()> {
        match h.check(dek) {
            Some(true) => Ok(()),
            Some(false) => Err(VaultError::HeaderTampered),
            None => { h.sign(dek); self.write(Some(&h), None) }
        }
    }
    /// Writes a changed header: one version newer, freshly signed.
    fn write_new_header(&self, mut h: Header, dek: &[u8; 32]) -> R<()> {
        h.ver += 1;
        h.sign(dek);
        self.write(Some(&h), None)
    }

    /// Unlock with the recovery code and set a new master password.
    pub fn recover(&mut self, code: &str, new_password: &str) -> R<String> {
        if new_password.chars().count() < 12 { return Err(VaultError::WeakPassword); }
        let mut h = self.header()?;
        let dek = unwrap(&h.rc, &norm_code(code), &h.kdf)?;
        let json = self.decrypt_data(&dek)?;
        if h.check(&dek) == Some(false) { return Err(VaultError::HeaderTampered); }
        h.pw = wrap(&dek, new_password, &h.kdf)?;
        self.write_new_header(h, &dek)?;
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
        self.write_new_header(h, &dek)
    }

    pub fn new_recovery(&mut self, password: &str) -> R<String> {
        let mut h = self.header()?;
        let dek = unwrap(&h.pw, password, &h.kdf)?;
        let code = new_recovery_code();
        h.rc = wrap(&dek, &norm_code(&code), &h.kdf)?;
        self.write_new_header(h, &dek)?;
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
        if b.app != APP || b.format != FORMAT || b.header.app != APP || !b.header.kdf.in_range() { return Err(VaultError::BadBackup); }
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
        // Another device may have changed the master password or recovery code. Take its header only if
        // it's signed with our key and newer than ours. An unsigned, tampered or older header is ignored
        // (the data itself is still fine: it opened with our key).
        let mine = self.header()?;
        let theirs = &b.header;
        if !theirs.same_keys(&mine) && theirs.check(dek) == Some(true) && theirs.ver > mine.ver && theirs.kdf.in_range() {
            self.write(Some(theirs), None)?;
        }
        String::from_utf8(plain.to_vec()).map_err(|_| VaultError::BadBackup)
    }

    /// Joins a synced vault: checks the password against the downloaded copy first,
    /// so a wrong password never replaces what's on this device.
    pub fn join_json(&mut self, raw: &[u8], password: &str) -> R<String> {
        let b: Backup = serde_json::from_slice(raw).map_err(|_| VaultError::BadBackup)?;
        if b.app != APP || b.header.app != APP || !b.header.kdf.in_range() { return Err(VaultError::BadBackup); }
        let dek = unwrap(&b.header.pw, password, &b.header.kdf)?;
        // Joining over sync needs a signed header (a manual restore can still take an older, unsigned one).
        match b.header.check(&dek) {
            Some(true) => {}
            Some(false) => return Err(VaultError::HeaderTampered),
            None => return Err(VaultError::OldHeader),
        }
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
        let bk = Zeroizing::new(rand_bytes::<32>());
        self.quick_enable_with(&bk)?;
        Ok(bk)
    }
    /// Seals the data key with a device key the caller rebuilds on demand (Windows Hello signature).
    /// Also drops the pre-0.10.2 DPAPI copy, if any.
    pub fn quick_enable_with(&self, bk: &[u8; 32]) -> R<()> {
        let dek = self.dek.as_ref().ok_or(VaultError::Locked)?;
        let (nonce, ct) = seal(bk, dek.as_ref());
        let blob = [nonce, ct].concat();
        let c = self.conn()?;
        c.execute("INSERT OR REPLACE INTO kv (k, v) VALUES ('local:quick', ?1)", params![blob])?;
        c.execute("DELETE FROM kv WHERE k = 'local:quick_os'", [])?;
        Ok(())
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
    /// Windows Hello as set up before 0.10.2 (device key kept with DPAPI). It's replaced on the next password unlock.
    pub fn quick_legacy(&self) -> bool { matches!(self.get("local:quick_os"), Ok(Some(_))) }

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

    fn fast() -> Kdf { Kdf { alg: "argon2id".into(), m_kib: 8 * 1024, t: 1, p: 1 } }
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
        // Windows Hello: the same signature always gives the same key; a different one doesn't unlock.
        let sig = vec![42u8; 256];
        assert_eq!(*key_from_signature(&sig), *key_from_signature(&sig));
        assert_ne!(*key_from_signature(&sig), *key_from_signature(&[43u8; 256]));
        v.conn().unwrap().execute("INSERT INTO kv (k, v) VALUES ('local:quick_os', x'00')", []).unwrap();
        assert!(v.quick_legacy());
        v.quick_enable_with(&key_from_signature(&sig)).unwrap();
        assert!(!v.quick_legacy(), "old DPAPI copy removed");
        v.lock();
        assert!(v.quick_unlock(key_from_signature(&[43u8; 256]).as_ref()).is_err());
        assert_eq!(v.quick_unlock(key_from_signature(&sig).as_ref()).unwrap(), r#"{"a":1}"#);
        let _ = std::fs::remove_file(p);
    }

    fn edit_env(env: &str, f: impl FnOnce(&mut serde_json::Value)) -> String {
        let mut v: serde_json::Value = serde_json::from_str(env).unwrap();
        f(&mut v);
        v.to_string()
    }

    #[test]
    fn header_mac_version_and_clamps() {
        let p = tmp("mac");
        let mut v = Vault::with_kdf(p.clone(), fast());
        v.create("correct horse battery", r#"{"a":1}"#).unwrap();
        let h = v.header().unwrap();
        assert_eq!(h.ver, 1);
        assert!(h.mac.is_some());
        // password change: version goes up, still signed
        v.change_password("correct horse battery", "second long password").unwrap();
        assert_eq!(v.header().unwrap().ver, 2);
        v.lock();
        assert!(v.unlock("second long password").is_ok());

        // A header from before 0.10.1 (no MAC, no version) gets signed on the next unlock.
        let mut old = v.header().unwrap();
        old.mac = None; old.ver = 0;
        v.write(Some(&old), None).unwrap();
        v.lock();
        v.unlock("second long password").unwrap();
        let h = v.header().unwrap();
        assert!(h.mac.is_some() && h.ver == 0);

        // Someone without the key edits the header (swaps the recovery wrap): refused at unlock.
        let mut bad = v.header().unwrap();
        bad.rc = bad.pw.clone();
        v.write(Some(&bad), None).unwrap();
        v.lock();
        assert!(matches!(v.unlock("second long password"), Err(VaultError::HeaderTampered)));
        v.write(Some(&h), None).unwrap();
        v.unlock("second long password").unwrap();

        // ----- sync -----
        let mut b = Vault::with_kdf(tmp("mac-b"), fast());
        let env = v.sync_envelope(r#"{"a":2}"#).unwrap();
        b.join_json(env.as_bytes(), "second long password").unwrap();
        b.change_password("second long password", "third long password!").unwrap(); // ver 1
        let env_v1 = b.sync_envelope(r#"{"a":3}"#).unwrap();
        b.change_password("third long password!", "fourth long password").unwrap(); // ver 2
        let env_v2 = b.sync_envelope(r#"{"a":4}"#).unwrap();
        assert_eq!(v.sync_open(env_v2.as_bytes()).unwrap(), r#"{"a":4}"#);
        assert_eq!(v.header().unwrap().ver, 2);
        // An older (replayed) envelope doesn't roll the password back; its data still opens.
        assert_eq!(v.sync_open(env_v1.as_bytes()).unwrap(), r#"{"a":3}"#);
        v.lock();
        assert!(v.unlock("third long password!").is_err());
        v.unlock("fourth long password").unwrap();
        // A newer-numbered but tampered or unsigned header from the server is ignored.
        let forged = edit_env(&env_v2, |e| { e["header"]["ver"] = 99.into(); e["header"]["rc"] = e["header"]["pw"].clone(); });
        v.sync_open(forged.as_bytes()).unwrap();
        assert_eq!(v.header().unwrap().ver, 2);
        let unsigned = edit_env(&env_v2, |e| { e["header"]["ver"] = 99.into(); e["header"].as_object_mut().unwrap().remove("mac"); });
        v.sync_open(unsigned.as_bytes()).unwrap();
        assert_eq!(v.header().unwrap().ver, 2);

        // Joining over sync needs a signed header; a manual restore still takes an unsigned (older) one.
        let mut c = Vault::with_kdf(tmp("mac-c"), fast());
        let plain = edit_env(&env_v2, |e| { e["header"].as_object_mut().unwrap().remove("mac"); e["header"].as_object_mut().unwrap().remove("ver"); });
        assert!(matches!(c.join_json(plain.as_bytes(), "fourth long password"), Err(VaultError::OldHeader)));
        assert!(matches!(c.join_json(forged.as_bytes(), "fourth long password"), Err(VaultError::HeaderTampered)));
        c.restore_json(plain.as_bytes()).unwrap();
        assert_eq!(c.unlock("fourth long password").unwrap(), r#"{"a":4}"#);
        assert!(c.header().unwrap().mac.is_some());

        // ----- KDF limits -----
        let ok = |m: u32, t: u32, pp: u32| Kdf { alg: "argon2id".into(), m_kib: m, t, p: pp }.in_range();
        assert!(ok(8 * 1024, 1, 1) && ok(1024 * 1024, 10, 4) && ok(64 * 1024, 3, 1));
        assert!(!ok(8 * 1024 - 1, 3, 1) && !ok(1024 * 1024 + 1, 3, 1) && !ok(65536, 0, 1) && !ok(65536, 11, 1) && !ok(65536, 3, 0) && !ok(65536, 3, 5));
        assert!(!Kdf { alg: "scrypt".into(), m_kib: 65536, t: 3, p: 1 }.in_range());
        let bk = v.backup_json().unwrap();
        for (k, val) in [("m_kib", 1024u64), ("m_kib", 4 * 1024 * 1024), ("t", 50), ("p", 64)] {
            let evil = edit_env(&bk, |e| { e["header"]["kdf"][k] = val.into(); });
            assert!(matches!(c.restore_json(evil.as_bytes()), Err(VaultError::BadBackup)), "{k}={val} must be refused");
            assert!(matches!(c.join_json(evil.as_bytes(), "fourth long password"), Err(VaultError::BadBackup)));
        }
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn default_kdf_is_strong() {
        let k = Kdf::default_params();
        assert_eq!(k.alg, "argon2id");
        assert!(k.m_kib >= 64 * 1024 && k.t >= 3);
    }
}
