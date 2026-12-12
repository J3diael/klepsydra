//! Windows Hello quick unlock on PC, through a Windows Hello key (KeyCredentialManager).
//!
//! Turning it on makes a key pair that Windows keeps in the TPM / Hello container, usable only after a
//! fingerprint, face or PIN check. Klepsydra asks that key to sign a fixed challenge; the RSA PKCS#1 v1.5
//! signature is the same every time, so it's run through HKDF into the 32-byte device key that seals the
//! vault's data key. Nothing that can rebuild the device key is stored on disk, unlike the old DPAPI blob.
use windows::core::{w, Array, HSTRING};
use windows::Security::Credentials::{KeyCredential, KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow};

const NAME: &str = "Klepsydra";
pub const CHALLENGE: &[u8] = b"klepsydra-windows-hello-unlock-v1";

pub fn available() -> bool {
    KeyCredentialManager::IsSupportedAsync().and_then(|op| op.join()).unwrap_or(false)
}

/// The Hello prompt for desktop apps can open behind the app window; bring it to the front.
fn raise_prompt() {
    std::thread::spawn(|| {
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if let Ok(h) = unsafe { FindWindowW(w!("Credential Dialog Xaml Host"), None) } {
                if !h.is_invalid() {
                    unsafe { let _ = SetForegroundWindow(h); }
                    break;
                }
            }
        }
    });
}

fn status_err(s: KeyCredentialStatus) -> String {
    if s == KeyCredentialStatus::UserCanceled || s == KeyCredentialStatus::UserPrefersPassword { "quick_cancelled".into() }
    else if s == KeyCredentialStatus::NotFound || s == KeyCredentialStatus::SecurityDeviceLocked { "quick_failed".into() }
    else { format!("Windows Hello said no (code {}).", s.0) }
}

fn sign(c: &KeyCredential) -> Result<Vec<u8>, String> {
    let buf = CryptographicBuffer::CreateFromByteArray(CHALLENGE).map_err(|e| e.to_string())?;
    raise_prompt();
    let r = c.RequestSignAsync(&buf).and_then(|o| o.join()).map_err(|e| e.to_string())?;
    let st = r.Status().map_err(|e| e.to_string())?;
    if st != KeyCredentialStatus::Success { return Err(status_err(st)); }
    let out = r.Result().map_err(|e| e.to_string())?;
    let mut arr = Array::<u8>::new();
    CryptographicBuffer::CopyToByteArray(&out, &mut arr).map_err(|e| e.to_string())?;
    if arr.is_empty() { return Err("Windows Hello returned an empty signature.".into()); }
    Ok(arr.to_vec())
}

/// Makes (or replaces) Klepsydra's Windows Hello key and returns its signature over CHALLENGE.
pub fn create_and_sign() -> Result<Vec<u8>, String> {
    raise_prompt();
    let r = KeyCredentialManager::RequestCreateAsync(&HSTRING::from(NAME), KeyCredentialCreationOption::ReplaceExisting)
        .and_then(|o| o.join()).map_err(|e| e.to_string())?;
    let st = r.Status().map_err(|e| e.to_string())?;
    if st != KeyCredentialStatus::Success { return Err(status_err(st)); }
    sign(&r.Credential().map_err(|e| e.to_string())?)
}

/// Opens the existing key (no prompt) and signs CHALLENGE (prompts).
pub fn open_and_sign() -> Result<Vec<u8>, String> {
    let r = KeyCredentialManager::OpenAsync(&HSTRING::from(NAME)).and_then(|o| o.join()).map_err(|e| e.to_string())?;
    let st = r.Status().map_err(|e| e.to_string())?;
    if st != KeyCredentialStatus::Success { return Err(status_err(st)); }
    sign(&r.Credential().map_err(|e| e.to_string())?)
}

pub fn delete() {
    let _ = KeyCredentialManager::DeleteAsync(&HSTRING::from(NAME)).and_then(|o| o.join());
}
