//! One capture at a time on a computer. Two processes that ask ScreenCaptureKit at the same moment
//! can both get no answer, and a second Fox or a test kit runs its own helper.
use std::fs::File;
use std::path::Path;
use std::time::{Duration, Instant};

const LOOK_AGAIN: Duration = Duration::from_millis(10);

/// Holds the turn until it is dropped. The system gives it back when a process dies.
pub struct Turn(#[allow(dead_code)] Option<File>);

/// Waits for the other captures, but not longer than `limit`: a stuck one must not stop all others.
pub fn take(file: &Path, limit: Duration) -> Turn {
    let Ok(lock) = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(file)
    else {
        return Turn(None);
    };
    let start = Instant::now();
    while lock.try_lock().is_err() {
        if start.elapsed() >= limit {
            return Turn(None);
        }
        std::thread::sleep(LOOK_AGAIN);
    }
    Turn(Some(lock))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_second_capture_waits_for_the_first_but_not_for_ever() {
        let file = std::env::temp_dir().join(format!("t3-turn-{}", std::process::id()));
        let first = take(&file, Duration::ZERO);
        assert!(first.0.is_some());
        assert!(take(&file, Duration::from_millis(30)).0.is_none());

        let place = file.clone();
        let second = std::thread::spawn(move || take(&place, Duration::from_secs(20)).0.is_some());
        drop(first);
        assert!(second.join().unwrap());
        std::fs::remove_file(file).unwrap();
    }
}
