use crate::backend::Backend;
use crate::model::{Permission, Result, fail};
use crate::parent;
use crate::refuse::Own;
use crate::session::{ActInput, ListInput, LookInput, MapInput, Session};
use crate::timing;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(all(target_os = "linux", not(feature = "rehearse")))]
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub const VERSION: u32 = 1;
const PLATFORM: &str = if cfg!(target_os = "macos") {
    "macos"
} else {
    "linux"
};

#[derive(Debug, Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
    /// Set by Fox, never by an agent, whose input is only in `params`.
    #[serde(default)]
    pub no_limits: bool,
}

#[derive(Default)]
struct Requests {
    seen: u64,
    running: u64,
    stopped_upto: u64,
    /// Queued requests whose callers gave up.
    dropped: BTreeSet<u64>,
}

#[derive(Default)]
pub struct Cancel {
    pub flag: Arc<AtomicBool>,
    requests: Mutex<Requests>,
}

impl Cancel {
    fn requests(&self) -> MutexGuard<'_, Requests> {
        self.requests.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn see(&self, id: u64) {
        let mut requests = self.requests();
        requests.seen = requests.seen.max(id);
    }

    /// Clears the flag unless this request was cancelled before it started.
    fn begin(&self, id: u64) {
        let mut requests = self.requests();
        requests.running = id;
        let cancelled = requests.dropped.remove(&id) || id <= requests.stopped_upto;
        self.flag.store(cancelled, Ordering::SeqCst);
    }

    /// Stops the request that is running and every one already queued behind it.
    fn all(&self) {
        let mut requests = self.requests();
        requests.stopped_upto = requests.seen;
        self.flag.store(true, Ordering::SeqCst);
    }

    fn one(&self, id: u64) {
        let mut requests = self.requests();
        if id == requests.running {
            self.flag.store(true, Ordering::SeqCst);
        } else if id > requests.running {
            requests.dropped.insert(id);
        }
    }

    fn close(&self) {
        self.see(u64::MAX);
        self.all();
    }
}

pub fn own_from_args() -> Own {
    let mut own = Own::default();
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        if flag == "--own-pid" {
            own.pids
                .extend(args.next().and_then(|pid| pid.parse::<i32>().ok()));
        }
    }
    own
}

fn emit(value: &Value) {
    let mut out = std::io::stdout().lock();
    // The server went away; the reader thread ends the process.
    let _ = writeln!(out, "{value}").and_then(|()| out.flush());
}

/// Reads stdin so that Stop is seen while a batch runs. Returns when the server closes it.
/// `cancel` takes the id of one request, or none for the user's Stop.
pub fn read(cancel: &Cancel, mut forward: impl FnMut(Request)) {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        match serde_json::from_str::<Request>(&line) {
            Ok(request) if request.method == "cancel" => match request.params["id"].as_u64() {
                Some(id) => cancel.one(id),
                None => cancel.all(),
            },
            Ok(request) => {
                cancel.see(request.id);
                forward(request);
            }
            Err(error) => emit(&json!({ "event": "invalid", "message": error.to_string() })),
        }
    }
    cancel.close();
}

/// The user pressed the stop shortcut. The server ends the agent's control.
#[cfg(target_os = "linux")]
pub fn stop(cancel: &Cancel) {
    cancel.all();
    emit(&json!({ "event": "stop" }));
}

pub fn ready() {
    // Read now: a process whose parent ends gets another one.
    parent::is_fox();
    emit(&json!({ "event": "ready", "protocol": VERSION, "platform": PLATFORM }));
}

fn params<T: DeserializeOwned>(value: Value) -> Result<T> {
    let value = if value.is_null() { json!({}) } else { value };
    serde_json::from_value(value).map_err(|error| fail("invalid", error.to_string()))
}

#[cfg(feature = "rehearse")]
pub fn answer_with(request: &Request, result: Result<Value>) {
    emit(&match result {
        Ok(value) => json!({ "id": request.id, "ok": value }),
        Err(error) => json!({ "id": request.id, "error": error }),
    });
}

/// What a person did, while they show Fox a task.
#[cfg(any(target_os = "macos", feature = "rehearse"))]
pub fn recorded(items: Vec<Value>) {
    for item in items {
        emit(&json!({ "event": "recorded", "item": item }));
    }
}

/// Answers a request about showing a task, which needs no session.
#[cfg(any(target_os = "macos", feature = "rehearse"))]
pub fn answer_recorder<S: crate::recorder::Source>(
    recorder: &mut crate::recorder::Recorder<S>,
    request: &Request,
) -> bool {
    if request.method.starts_with("record_") && !parent::is_fox() {
        return false;
    }
    let Some(result) = recorder.answer(&request.method) else {
        return false;
    };
    emit(&match result {
        Ok(value) => json!({ "id": request.id, "ok": value }),
        Err(error) => json!({ "id": request.id, "error": error }),
    });
    true
}

pub fn answer<B: Backend>(session: &mut Session<B>, cancel: &Cancel, request: Request) {
    cancel.begin(request.id);
    session.set_no_limits(request.no_limits);
    session.on_pause =
        |paused| emit(&json!({ "event": if paused { "paused" } else { "resumed" } }));
    let result = match request.method.as_str() {
        _ if !parent::is_fox() => Err(fail(
            "refused",
            "Only the Fox desktop app can start computer control.",
        )),
        "status" => {
            let permissions = session.backend.permissions();
            #[allow(unused_mut)]
            let mut status = json!({ "permissions": permissions });
            #[cfg(target_os = "macos")]
            {
                status["systemVersion"] = json!(crate::platform::system_version());
                status["stale"] = json!(crate::platform::is_stale(&permissions));
            }
            Ok(status)
        }
        "request_permission" => {
            #[derive(Deserialize)]
            struct Input {
                permission: Permission,
            }
            params::<Input>(request.params)
                .and_then(|input| session.backend.request(input.permission))
                .map(|()| json!({ "permissions": session.backend.permissions() }))
        }
        "apps" => params::<ListInput>(request.params).and_then(|input| session.list(&input)),
        "look" => params::<LookInput>(request.params).and_then(|input| session.look(&input)),
        "act" => params::<ActInput>(request.params).and_then(|input| session.act(&input)),
        "map" => params::<MapInput>(request.params).and_then(|input| session.map(&input)),
        "record_start" | "record_pause" | "record_resume" | "record_stop" => {
            Err(fail("unsupported", "Fox can watch a task on macOS only."))
        }
        "test_title" => session.test_title().map(|title| json!({ "title": title })),
        "release" => {
            session.release();
            Ok(json!({}))
        }
        method => Err(fail("invalid", format!("Unknown method \"{method}\"."))),
    };
    let spent = timing::take();
    emit(&match result {
        Ok(value) => json!({ "id": request.id, "ok": value, "timing": spent }),
        Err(error) => json!({ "id": request.id, "error": error, "timing": spent }),
    });
}

#[cfg(all(target_os = "linux", not(feature = "rehearse")))]
pub fn serve<B: Backend>(session: &mut Session<B>, cancel: &Cancel, requests: &Receiver<Request>) {
    while let Ok(request) = requests.recv() {
        answer(session, cancel, request);
    }
    session.release();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stopped(cancel: &Cancel) -> bool {
        cancel.flag.load(Ordering::SeqCst)
    }

    #[test]
    fn stop_reaches_queued_requests_but_not_later_ones() {
        let cancel = Cancel::default();
        cancel.see(4);
        cancel.begin(3);
        cancel.all();
        assert!(stopped(&cancel));
        cancel.begin(4);
        assert!(stopped(&cancel));
        cancel.see(5);
        cancel.begin(5);
        assert!(!stopped(&cancel));
    }

    #[test]
    fn a_dropped_request_does_not_stop_another() {
        let cancel = Cancel::default();
        cancel.see(3);
        cancel.begin(2);
        cancel.one(3);
        cancel.one(1);
        assert!(!stopped(&cancel));
        cancel.begin(3);
        assert!(stopped(&cancel));
        cancel.see(4);
        cancel.begin(4);
        assert!(!stopped(&cancel));
        cancel.one(4);
        assert!(stopped(&cancel));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_stop_shortcut_reaches_queued_requests() {
        let cancel = Cancel::default();
        cancel.see(2);
        cancel.begin(1);
        stop(&cancel);
        cancel.begin(2);
        assert!(stopped(&cancel));
    }
}
