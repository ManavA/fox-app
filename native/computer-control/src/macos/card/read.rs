//! What macOS allows Fox now. A running process keeps old answers, so each reading is a new one.
use super::super::{CGPreflightScreenCaptureAccess, trusted};
use super::In;
use objc2_application_services::AXIsProcessTrustedWithOptions;
use objc2_core_foundation::{CFDictionary, CFString};
use serde::{Deserialize, Serialize};
use std::ffi::{CStr, c_char, c_int, c_void};
use std::fs::File;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

pub const PERMISSIONS: &str = "--permissions";
const LOOK: Duration = Duration::from_millis(50);
/// While the person is about to grant something.
const SOON: Duration = Duration::from_millis(250);
const NORMAL: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Answers {
    pub accessibility: bool,
    /// Accessibility is allowed for some apps only.
    pub part: bool,
    pub screen: bool,
    pub disk: bool,
    /// The program whose name macOS puts in the lists for this process.
    pub subject: Option<String>,
}

/// Only Full Disk Access opens it, and trying shows no question. The copy in the home folder is
/// gone in macOS 27.
fn may_read_disk() -> bool {
    File::open("/Library/Application Support/com.apple.TCC/TCC.db").is_ok()
}

/// From macOS 27.3 `AXIsProcessTrusted` also says yes when only some apps are allowed. Without the
/// option that asks, this shows nothing.
fn trusted_for_all() -> bool {
    const RTLD_DEFAULT: *mut c_void = -2_isize as *mut c_void;
    let text = |name: &CStr| {
        // SAFETY: both names are constants that point to a string which lives as long as the program.
        unsafe {
            dlsym(RTLD_DEFAULT, name.as_ptr())
                .cast::<*const CFString>()
                .as_ref()
                .and_then(|text| text.as_ref())
        }
    };
    let (Some(target), Some(all)) = (
        text(c"kAXTrustedCheckOptionTargetBundleIdentifier"),
        text(c"kAXTrustedCheckTargetAllApplications"),
    ) else {
        return trusted();
    };
    let options = CFDictionary::from_slices(&[target], &[all]);
    // SAFETY: the option takes a string.
    unsafe { AXIsProcessTrustedWithOptions(Some(options.as_opaque())) }
}

unsafe extern "C" {
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn notify_register_check(name: *const c_char, token: *mut c_int) -> u32;
    fn notify_check(token: c_int, changed: *mut c_int) -> u32;
}

/// A hint for the log only, so a macOS without this function answers nothing.
fn subject() -> Option<String> {
    const RTLD_DEFAULT: *mut c_void = -2_isize as *mut c_void;
    const NAME: &CStr = c"responsibility_get_pid_responsible_for_pid";
    // SAFETY: the name ends with a zero; the function takes and returns a process id.
    let pid = unsafe {
        let function = dlsym(RTLD_DEFAULT, NAME.as_ptr());
        if function.is_null() {
            return None;
        }
        let function: unsafe extern "C" fn(i32) -> i32 = std::mem::transmute(function);
        function(std::process::id() as i32)
    };
    Some(
        crate::parent::executable(u32::try_from(pid).ok()?)?
            .to_string_lossy()
            .into_owned(),
    )
}

pub fn print_permissions() {
    let all = trusted_for_all();
    let answers = Answers {
        accessibility: all,
        part: !all && trusted(),
        screen: CGPreflightScreenCaptureAccess(),
        disk: may_read_disk(),
        subject: subject(),
    };
    println!("{}", serde_json::to_string(&answers).unwrap_or_default());
}

fn read() -> Option<Answers> {
    let output = Command::new(std::env::current_exe().ok()?)
        .arg(PERMISSIONS)
        .output()
        .ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

#[derive(Default)]
pub struct Signals {
    /// Read now.
    pub poke: AtomicBool,
    pub soon: AtomicBool,
}

pub fn start(signals: Arc<Signals>, send: Sender<In>) {
    std::thread::spawn(move || {
        let mut token = 0;
        // SAFETY: the name ends with a zero and the token outlives the call.
        unsafe { notify_register_check(c"com.apple.tcc.access.changed".as_ptr(), &mut token) };
        let mut last: Option<Instant> = None;
        loop {
            let mut changed = 0;
            // SAFETY: an unknown token only gives an error.
            unsafe { notify_check(token, &mut changed) };
            let every = if signals.soon.load(Ordering::Relaxed) {
                SOON
            } else {
                NORMAL
            };
            if changed != 0
                || signals.poke.swap(false, Ordering::Relaxed)
                || last.is_none_or(|last| last.elapsed() >= every)
            {
                if let Some(answers) = read()
                    && send.send(In::Read(answers)).is_err()
                {
                    return;
                }
                last = Some(Instant::now());
            }
            std::thread::sleep(LOOK);
        }
    });
}
