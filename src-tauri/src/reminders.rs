//! Desktop reminders. The app hands over the upcoming reminders ({id, fire_at, label}) and they are kept in
//! reminders.json next to the vault, outside it, so they can fire while the vault is locked. A background
//! thread sleeps until the next one is due and shows a system notification. It only runs while Klepsydra is
//! running (open, minimised or closed to the tray). Labels are generic unless the person chose task names.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reminder {
    pub id: String,
    /// Unix time in milliseconds.
    pub fire_at: i64,
    pub label: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Stored {
    items: Vec<Reminder>,
}

/// A reminder this much older than "now" (say, the PC was asleep) is not popped up; the app lists it as missed.
pub const STALE_MS: i64 = 10 * 60 * 1000;
const MAX_ITEMS: usize = 200;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn load(path: &Path) -> Vec<Reminder> {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<Stored>(&s).ok()).map(|s| s.items).unwrap_or_default()
}

pub fn store(path: &Path, items: &[Reminder]) -> Result<(), String> {
    let mut items: Vec<Reminder> = items.iter().filter(|r| r.fire_at > 0).cloned().collect();
    items.sort_by_key(|r| r.fire_at);
    items.truncate(MAX_ITEMS);
    for r in &mut items {
        r.label = r.label.chars().take(200).collect();
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string(&Stored { items }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Reminders to show now: due after the last check, not after `now`, and not stale.
pub fn due(items: &[Reminder], last: i64, now: i64) -> Vec<Reminder> {
    items.iter().filter(|r| r.fire_at > last && r.fire_at <= now && now - r.fire_at <= STALE_MS).cloned().collect()
}

/// How long to sleep: until the next reminder, at most a minute (so clock changes and sleep are noticed).
pub fn wait_ms(items: &[Reminder], now: i64) -> u64 {
    let next = items.iter().map(|r| r.fire_at).filter(|&t| t > now).min();
    next.map(|t| (t - now).clamp(50, 60_000) as u64).unwrap_or(60_000)
}

pub struct Scheduler {
    path: PathBuf,
    /// Test reminders live only in memory.
    extra: Mutex<Vec<Reminder>>,
    wake: (Mutex<u64>, Condvar),
}

impl Scheduler {
    pub fn new(path: PathBuf) -> Self {
        Scheduler { path, extra: Mutex::new(Vec::new()), wake: (Mutex::new(0), Condvar::new()) }
    }
    fn poke(&self) {
        let (m, c) = &self.wake;
        if let Ok(mut g) = m.lock() {
            *g += 1;
        }
        c.notify_all();
    }
    pub fn set(&self, items: &[Reminder]) -> Result<(), String> {
        store(&self.path, items)?;
        self.poke();
        Ok(())
    }
    pub fn add_test(&self, r: Reminder) {
        if let Ok(mut e) = self.extra.lock() {
            e.push(r);
        }
        self.poke();
    }
    fn all(&self) -> Vec<Reminder> {
        let mut v = load(&self.path);
        if let Ok(e) = self.extra.lock() {
            v.extend(e.iter().cloned());
        }
        v
    }
    /// Runs forever on its own thread, calling `fire` for each reminder as it comes due.
    pub fn run(&self, fire: impl Fn(&Reminder)) {
        let mut last = now_ms();
        loop {
            let items = self.all();
            let now = now_ms();
            for r in due(&items, last, now) {
                fire(&r);
            }
            last = now;
            if let Ok(mut e) = self.extra.lock() {
                e.retain(|r| r.fire_at > now);
            }
            let wait = wait_ms(&items, now);
            let (m, c) = &self.wake;
            if let Ok(g) = m.lock() {
                let seen = *g;
                let _ = c.wait_timeout_while(g, Duration::from_millis(wait), |g| *g == seen);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn r(id: &str, at: i64) -> Reminder {
        Reminder { id: id.into(), fire_at: at, label: "You have a task due now.".into() }
    }

    #[test]
    fn due_and_wait() {
        let items = vec![r("a", 1_000), r("b", 5_000), r("c", 5_000 + STALE_MS * 3)];
        assert_eq!(due(&items, 0, 999), vec![]);
        assert_eq!(due(&items, 0, 1_000), vec![r("a", 1_000)]);
        assert_eq!(due(&items, 1_000, 6_000), vec![r("b", 5_000)]); // a already shown
        // after a long sleep, old ones are stale and left for the "missed" list
        assert_eq!(due(&items, 0, 5_000 + STALE_MS * 2), vec![]);
        assert_eq!(wait_ms(&items, 1_000), 4_000);
        assert_eq!(wait_ms(&[], 0), 60_000);
        assert_eq!(wait_ms(&[r("far", 10_000_000)], 0), 60_000);
    }

    #[test]
    fn store_round_trip() {
        let dir = std::env::temp_dir().join(format!("klep-rem-{}", now_ms()));
        let p = dir.join("reminders.json");
        assert!(load(&p).is_empty());
        store(&p, &[r("b", 20), r("a", 10), r("z", 0)]).unwrap();
        let back = load(&p);
        assert_eq!(back.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
        std::fs::write(&p, "not json").unwrap();
        assert!(load(&p).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn scheduler_fires_new_reminders() {
        let dir = std::env::temp_dir().join(format!("klep-sched-{}", now_ms()));
        let s = Arc::new(Scheduler::new(dir.join("reminders.json")));
        let fired = Arc::new(Mutex::new(Vec::<String>::new()));
        let (s2, f2) = (s.clone(), fired.clone());
        std::thread::spawn(move || s2.run(move |r| f2.lock().unwrap().push(r.id.clone())));
        std::thread::sleep(Duration::from_millis(100));
        let t = now_ms();
        s.set(&[r("soon", t + 300), r("later", t + 120_000)]).unwrap();
        s.add_test(r("test", t + 150));
        std::thread::sleep(Duration::from_millis(900));
        let got = fired.lock().unwrap().clone();
        assert_eq!(got, vec!["test".to_string(), "soon".to_string()]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
