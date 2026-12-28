//! Whether the Fox app this helper ships in started it.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const FOLDER: &str = "computer-control";

/// The folder that holds the app's own executables: `Contents` on macOS.
fn app_folder(helper: &Path) -> Option<&Path> {
    let folder = helper.parent()?;
    let resources = folder.parent()?;
    let is = |path: &Path, name: &str| {
        path.file_name()
            .is_some_and(|last| last.eq_ignore_ascii_case(name))
    };
    (is(folder, FOLDER) && is(resources, "resources")).then(|| resources.parent())?
}

fn same_app(helper: &Path, parent: &Path) -> bool {
    app_folder(helper)
        .is_some_and(|app| parent.starts_with(app) && !parent.starts_with(app.join("resources")))
}

#[cfg(target_os = "linux")]
pub fn executable(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(target_os = "macos")]
pub fn executable(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    unsafe extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut std::ffi::c_void, size: u32) -> i32;
    }
    let mut buffer = vec![0u8; 4_096];
    // SAFETY: the buffer is as long as the size that is passed.
    let length = unsafe { proc_pidpath(pid as i32, buffer.as_mut_ptr().cast(), 4_096) };
    buffer.truncate(usize::try_from(length).ok().filter(|length| *length > 0)?);
    Some(std::ffi::OsString::from_vec(buffer).into())
}

/// A build with `any-parent` is for a source checkout and the test kits.
pub fn is_fox() -> bool {
    static ANSWER: OnceLock<bool> = OnceLock::new();
    *ANSWER.get_or_init(|| {
        if cfg!(feature = "any-parent") {
            return true;
        }
        let helper = std::env::current_exe().and_then(std::fs::canonicalize);
        let parent = executable(std::os::unix::process::parent_id());
        match (helper, parent) {
            (Ok(helper), Some(parent)) => same_app(&helper, &parent),
            _ => false,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_app_around_the_helper_may_start_it() {
        let mac = "/Applications/Fox.app/Contents/Resources/computer-control/t3-computer-control";
        let linux = "/opt/fox/resources/computer-control/t3-computer-control";
        let copy = "/tmp/t3-computer-control";
        for (helper, parent, allowed) in [
            (mac, "/Applications/Fox.app/Contents/MacOS/Fox", true),
            (
                mac,
                "/Applications/Fox.app/Contents/Frameworks/Fox Helper.app/Contents/MacOS/Fox Helper",
                true,
            ),
            (mac, "/bin/zsh", false),
            (mac, "/Applications/Fox.app.evil/Contents/MacOS/Fox", false),
            (linux, "/opt/fox/fox-desktop", true),
            (linux, "/opt/fox/resources/other", false),
            (linux, "/usr/bin/python3", false),
            (copy, "/tmp/fox", false),
        ] {
            assert_eq!(
                same_app(Path::new(helper), Path::new(parent)),
                allowed,
                "{helper} from {parent}"
            );
        }
    }
}
