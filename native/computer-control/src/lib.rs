//! Sees and controls the desktop for Fox's agents. One JSON object per line in and out.
mod backend;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod card;
mod image;
mod keys;
mod model;
#[cfg(unix)]
mod parent;
mod protocol;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod recorder;
mod refuse;
#[cfg(all(target_os = "linux", feature = "rehearse"))]
mod rehearse;
mod roles;
mod session;
mod settle;
mod timing;
mod tree;
#[cfg(any(target_os = "macos", test))]
mod turn;

#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod platform;

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn run() {
    platform::run();
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn run() {
    eprintln!("Computer control supports macOS and Linux.");
    std::process::exit(1);
}

/// Lets a Mac without Rust link the helper from a static library; see MAC-TEST.md.
#[cfg(feature = "c-entry")]
#[unsafe(no_mangle)]
pub extern "C" fn t3_computer_control_main() {
    run();
}
