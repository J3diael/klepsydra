//! Windows clipboard for secrets: copied passwords and codes are marked so they stay out of Win+V
//! clipboard history and cloud clipboard sync, and can be cleared later only if they're still there.
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;

struct Open;
impl Open {
    fn new() -> Result<Self, String> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(None) }.is_ok() { return Ok(Open); }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        Err("The clipboard is busy. Try again.".into())
    }
}
impl Drop for Open { fn drop(&mut self) { unsafe { let _ = CloseClipboard(); } } }

fn global(bytes: &[u8]) -> Result<HGLOBAL, String> {
    unsafe {
        let h = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)).map_err(|e| e.to_string())?;
        let p = GlobalLock(h) as *mut u8;
        if p.is_null() { let _ = GlobalFree(Some(h)); return Err("Out of memory.".into()); }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
        let _ = GlobalUnlock(h);
        Ok(h)
    }
}

fn put(format: u32, bytes: &[u8]) -> Result<(), String> {
    let h = global(bytes)?;
    unsafe { SetClipboardData(format, Some(HANDLE(h.0))) }.map(|_| ()).map_err(|e| { unsafe { let _ = GlobalFree(Some(h)); } e.to_string() })
}

fn fmt(name: PCWSTR) -> u32 { unsafe { RegisterClipboardFormatW(name) } }

/// Puts `text` on the clipboard, excluded from clipboard history, cloud clipboard and clipboard monitors.
pub fn copy_secret(text: &str) -> Result<(), String> {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes: Vec<u8> = wide.iter().flat_map(|c| c.to_le_bytes()).collect();
    let _open = Open::new()?;
    unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
    put(CF_UNICODETEXT.0 as u32, &bytes)?;
    let zero = 0u32.to_le_bytes();
    put(fmt(w!("ExcludeClipboardContentFromMonitorProcessing")), &zero)?;
    put(fmt(w!("CanIncludeInClipboardHistory")), &zero)?;
    put(fmt(w!("CanUploadToCloudClipboard")), &zero)?;
    Ok(())
}

fn read_text() -> Option<String> {
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_err() { return None; }
        let h = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
        let g = HGLOBAL(h.0);
        let p = GlobalLock(g) as *const u16;
        if p.is_null() { return None; }
        let n = GlobalSize(g) / 2;
        let s = std::slice::from_raw_parts(p, n);
        let end = s.iter().position(|&c| c == 0).unwrap_or(n);
        let out = String::from_utf16_lossy(&s[..end]);
        let _ = GlobalUnlock(g);
        Some(out)
    }
}

/// Empties the clipboard, but only if it still holds `text` (so something copied since is left alone).
pub fn clear_if(text: &str) -> Result<bool, String> {
    let _open = Open::new()?;
    if read_text().as_deref() == Some(text) {
        unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
        return Ok(true);
    }
    Ok(false)
}
