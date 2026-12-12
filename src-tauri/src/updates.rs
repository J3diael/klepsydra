//! Signed update info. Each release publishes latest.json plus latest.json.sig, a minisign signature made in
//! CI with a key kept in GitHub secrets. The app only trusts update info that verifies against the public key
//! built in here. The Windows installer is then checked against the signed SHA-256, and the APK link comes
//! from the signed file (Android itself refuses an APK not signed with the same key as the installed app).
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use minisign_verify::{PublicKey, Signature};

/// Klepsydra's update signing public key (minisign, as printed by `tauri signer generate`).
pub const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDcxMjlFQjIyMzYzMEZFOEQKUldTTi9qQTJJdXNwY2ZEd1ZpOHljQjk0QUp0OWErZ3VOazNpdUxhQ2RDUTJzZWlEUmE4S212bEkK";
/// Where real installers live. Anything else in the manifest is refused.
pub const DOWNLOAD_PREFIX: &str = "https://github.com/J3diael/klepsydra/releases/download/";

pub fn verify_with(pubkey_b64: &str, body: &[u8], sig_b64: &str) -> Result<(), String> {
    let bad = |_| "The update info isn't signed correctly, so it was ignored.".to_string();
    let pk_txt = String::from_utf8(B64.decode(pubkey_b64.trim()).map_err(|_| "bad key".to_string())?).map_err(|_| "bad key".to_string())?;
    let pk = PublicKey::decode(&pk_txt).map_err(|_| "bad key".to_string())?;
    let sig_txt = String::from_utf8(B64.decode(sig_b64.trim()).map_err(|_| bad(()))?).map_err(|_| bad(()))?;
    let sig = Signature::decode(&sig_txt).map_err(|_| bad(()))?;
    pk.verify(body, &sig, false).map_err(|_| bad(()))
}

/// Checks the signature and that the download links point at Klepsydra's own releases. Returns the manifest.
pub fn verify(body: &str, sig_b64: &str) -> Result<serde_json::Value, String> {
    verify_with(PUBKEY, body.as_bytes(), sig_b64)?;
    check_links(body)
}

fn check_links(body: &str) -> Result<serde_json::Value, String> {
    let m: serde_json::Value = serde_json::from_str(body).map_err(|_| "The update info is damaged.".to_string())?;
    for p in ["windows", "android"] {
        if let Some(u) = m.get(p).and_then(|x| x.get("url")).and_then(|u| u.as_str()) {
            if !u.starts_with(DOWNLOAD_PREFIX) || u.contains("..") { return Err("The update info points somewhere unexpected, so it was ignored.".into()); }
        }
    }
    Ok(m)
}

#[cfg(test)]
mod tests {
    use super::*;
    // A throwaway key pair, used only here.
    const TEST_PK: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMxQkI0RkQ1MkMyNkI0RjYKUldUMnRDWXMxVSs3d1NzMXQvS0M5UG5uUVdrSUc5KzhnSmtVQ2ZUYndEZTRRYzdOVUtreExEUXEK";
    const TEST_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUMnRDWXMxVSs3d1hBVmRZQ3NtbXk3WGtJdk1sSXQ4UytZaFNndldiOGFteVl1OEQ2eUNrZGx3K3lTemJMcGZScWZOU05SWk55U2RWSmZEc2RRWWNhK3E3NGFFalNwcEE4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3MDgzNDgwCWZpbGU6bGF0ZXN0Lmpzb24KaG1EOTdGUTFkbnVya0pKTkhRaXhHMmdQVmdkWFZKZTIrTXQxZTBEZkFQWjZOc21UMTZKaGhwRlVJL3FISEtMaDhWS0dNRGdBcnlBWldmNHJKdTJRQXc9PQo=";
    const TEST_BODY: &str = r#"{"version":"9.9.9","windows":{"url":"https://github.com/J3diael/klepsydra/releases/download/v9.9.9/K.exe","sha256":"ab"}}"#;

    #[test]
    fn signature_checks() {
        assert!(verify_with(TEST_PK, TEST_BODY.as_bytes(), TEST_SIG).is_ok());
        // one byte changed
        let tampered = TEST_BODY.replace("9.9.9", "9.9.8");
        assert!(verify_with(TEST_PK, tampered.as_bytes(), TEST_SIG).is_err());
        // signed with a different key than the one built in
        assert!(verify_with(PUBKEY, TEST_BODY.as_bytes(), TEST_SIG).is_err());
        assert!(verify(TEST_BODY, TEST_SIG).is_err());
        // garbage / missing signature
        assert!(verify_with(TEST_PK, TEST_BODY.as_bytes(), "").is_err());
        assert!(verify_with(TEST_PK, TEST_BODY.as_bytes(), "bm90IGEgc2lnbmF0dXJl").is_err());
        // the built-in key itself parses
        let pk_txt = String::from_utf8(B64.decode(PUBKEY).unwrap()).unwrap();
        assert!(PublicKey::decode(&pk_txt).is_ok());
    }

    /// Checks a file signed by CI's real key: KLEP_UPDATE_FILE=latest.json (with latest.json.sig beside it).
    #[test]
    fn real_signed_file_if_given() {
        let Ok(f) = std::env::var("KLEP_UPDATE_FILE") else { return };
        let body = std::fs::read_to_string(&f).unwrap();
        let sig = std::fs::read_to_string(format!("{f}.sig")).unwrap();
        assert!(verify(&body, &sig).is_ok());
        assert!(verify(&body.replace("0.", "1."), &sig).is_err());
    }

    #[test]
    fn links_must_be_ours() {
        assert!(check_links(TEST_BODY).is_ok());
        assert!(check_links(r#"{"version":"1.0.0","windows":{"url":"https://evil.example/K.exe"}}"#).is_err());
        assert!(check_links(r#"{"version":"1.0.0","android":{"url":"https://github.com/J3diael/klepsydra/releases/download/../../x"}}"#).is_err());
        assert!(check_links("not json").is_err());
    }
}
