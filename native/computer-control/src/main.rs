//! Sees and controls the desktop for Fox's agents. One JSON object per line in and out.
mod backend;
mod image;
mod keys;
mod model;
mod protocol;
mod refuse;
mod session;
mod settle;
mod tree;

#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod platform;

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn main() {
    platform::run();
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn main() {
    eprintln!("Computer control supports macOS and Linux.");
    std::process::exit(1);
}
