use crate::backend::Backend;
use crate::model::{Permission, Result, fail};
use crate::refuse::Own;
use crate::session::{ActInput, ListInput, LookInput, Session};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(target_os = "linux")]
use std::sync::mpsc::Receiver;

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
}

/// Stops the request that is running and every one already queued behind it.
#[derive(Default)]
pub struct Cancel {
    pub flag: Arc<AtomicBool>,
    upto: AtomicU64,
}

impl Cancel {
    /// Clears the flag unless this request was cancelled before it started.
    fn begin(&self, id: u64) {
        self.flag.store(false, Ordering::SeqCst);
        if id <= self.upto.load(Ordering::SeqCst) {
            self.flag.store(true, Ordering::SeqCst);
        }
    }
}

pub fn own_from_args() -> Own {
    let mut own = Own::default();
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let Some(value) = args.next() else { break };
        match flag.as_str() {
            "--own-pid" => own.pids.extend(value.parse::<i32>()),
            "--own-id" => own.ids.push(value),
            _ => {}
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
pub fn read(cancel: &Cancel, mut forward: impl FnMut(Request)) {
    let mut last = 0;
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        match serde_json::from_str::<Request>(&line) {
            Ok(request) if request.method == "cancel" => {
                cancel.upto.store(last, Ordering::SeqCst);
                cancel.flag.store(true, Ordering::SeqCst);
            }
            Ok(request) => {
                last = last.max(request.id);
                forward(request);
            }
            Err(error) => emit(&json!({ "event": "invalid", "message": error.to_string() })),
        }
    }
    cancel.upto.store(u64::MAX, Ordering::SeqCst);
    cancel.flag.store(true, Ordering::SeqCst);
}

/// The user pressed the stop shortcut. The server ends the agent's control.
#[cfg(target_os = "linux")]
pub fn stop(cancel: &Cancel) {
    cancel.flag.store(true, Ordering::SeqCst);
    emit(&json!({ "event": "stop" }));
}

pub fn ready() {
    emit(&json!({ "event": "ready", "protocol": VERSION, "platform": PLATFORM }));
}

fn params<T: DeserializeOwned>(value: Value) -> Result<T> {
    let value = if value.is_null() { json!({}) } else { value };
    serde_json::from_value(value).map_err(|error| fail("invalid", error.to_string()))
}

pub fn answer<B: Backend>(session: &mut Session<B>, cancel: &Cancel, request: Request) {
    cancel.begin(request.id);
    let result = match request.method.as_str() {
        "status" => {
            #[allow(unused_mut)]
            let mut status = json!({ "permissions": session.backend.permissions() });
            #[cfg(target_os = "macos")]
            {
                status["systemVersion"] = json!(crate::platform::system_version());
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
        "release" => {
            session.release();
            Ok(json!({}))
        }
        method => Err(fail("invalid", format!("Unknown method \"{method}\"."))),
    };
    emit(&match result {
        Ok(value) => json!({ "id": request.id, "ok": value }),
        Err(error) => json!({ "id": request.id, "error": error }),
    });
}

#[cfg(target_os = "linux")]
pub fn serve<B: Backend>(session: &mut Session<B>, cancel: &Cancel, requests: &Receiver<Request>) {
    while let Ok(request) = requests.recv() {
        answer(session, cancel, request);
    }
    session.release();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_reaches_queued_requests_but_not_later_ones() {
        let cancel = Cancel::default();
        cancel.upto.store(4, Ordering::SeqCst);
        cancel.begin(4);
        assert!(cancel.flag.load(Ordering::SeqCst));
        cancel.begin(5);
        assert!(!cancel.flag.load(Ordering::SeqCst));
    }
}
