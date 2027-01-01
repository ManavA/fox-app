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

/// macOS opens a path in any case, so `Resources` and `resources` are one folder.
fn inside<'a>(folder: &Path, path: &'a Path) -> Option<&'a Path> {
    let mut rest = path.components();
    for part in folder.components() {
        if !rest
            .next()?
            .as_os_str()
            .eq_ignore_ascii_case(part.as_os_str())
        {
            return None;
        }
    }
    Some(rest.as_path())
}

fn same_app(helper: &Path, parent: &Path) -> bool {
    app_folder(helper)
        .and_then(|app| inside(app, parent))
        .is_some_and(|rest| inside(Path::new("resources"), rest).is_none())
}

/// The program that runs the server of the native app. It may control the computer, never approve it.
fn is_engine(helper: &Path, parent: &Path) -> bool {
    app_folder(helper)
        .and_then(|app| inside(app, parent))
        .is_some_and(|rest| inside(Path::new("resources/engine/bin/node"), rest).is_some())
}

/// The program that the person opens, and no other one in the bundle.
#[cfg(any(target_os = "macos", test))]
fn is_main(helper: &Path, parent: &Path) -> bool {
    app_folder(helper)
        .and_then(|app| inside(app, parent))
        .and_then(|rest| inside(Path::new("MacOS"), rest))
        .is_some_and(|rest| rest.components().count() == 1)
}

/// `args` as the kernel keeps them: a count, the program, its arguments, then its environment.
/// The Electron app runs its server and the `t3` command with its own program in this mode.
#[cfg(any(target_os = "macos", test))]
fn runs_as_node(args: &[u8]) -> bool {
    args.split(|byte| *byte == 0)
        .filter_map(|part| part.strip_prefix(b"ELECTRON_RUN_AS_NODE="))
        .any(|value| !value.is_empty())
}

/// A copied bundle can hold another program in the place of Fox. `own` is None when the signature of
/// this helper cannot be read, as after its file was replaced. A whole one of a test build has no team.
#[cfg(any(target_os = "macos", test))]
fn signed_alike(own: Option<Option<&str>>, parent: Option<(&str, &str)>) -> bool {
    own.is_some_and(|team| {
        team.is_none_or(|team| {
            parent.is_some_and(|(theirs, id)| theirs == team && id.starts_with("com.foxapp."))
        })
    })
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
            (Ok(helper), Some(parent)) => same_app(&helper, &parent) || is_engine(&helper, &parent),
            _ => false,
        }
    })
}

/// Whether the app itself started this helper: for the permission card and everything that stands
/// for a yes of the person. Agents can run the other programs of the bundle.
#[cfg(target_os = "macos")]
pub fn is_fox_app() -> bool {
    if cfg!(feature = "any-parent") {
        return true;
    }
    let pid = std::os::unix::process::parent_id();
    let helper = std::env::current_exe().and_then(std::fs::canonicalize);
    let (Ok(helper), Some(parent)) = (helper, executable(pid)) else {
        return false;
    };
    let signer = crate::platform::signer::of(pid);
    is_main(&helper, &parent)
        && crate::platform::signer::is_app(pid)
        && crate::platform::signer::arguments(pid).is_some_and(|args| !runs_as_node(&args))
        && !crate::platform::signer::became_another_program(pid)
        && signed_alike(
            crate::platform::signer::own_team()
                .as_ref()
                .map(|team| team.as_deref()),
            signer
                .as_ref()
                .map(|(team, id)| (team.as_str(), id.as_str())),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_app_around_the_helper_may_start_it() {
        let mac = "/Applications/Fox.app/Contents/Resources/computer-control/t3-computer-control";
        let linux = "/opt/fox/resources/computer-control/t3-computer-control";
        let copy = "/tmp/t3-computer-control";
        // The last two: starts control, gives a yes.
        for (helper, parent, controls, approves) in [
            (mac, "/Applications/Fox.app/Contents/MacOS/Fox", true, true),
            (mac, "/applications/fox.app/contents/macos/fox", true, true),
            (
                mac,
                "/Applications/Fox.app/Contents/Resources/engine/bin/node",
                true,
                false,
            ),
            (
                mac,
                "/Applications/Fox.app/Contents/RESOURCES/engine/bin/git",
                false,
                false,
            ),
            (
                mac,
                "/Applications/Fox.app/Contents/Frameworks/Fox Helper.app/Contents/MacOS/Fox Helper",
                true,
                false,
            ),
            (
                mac,
                "/Applications/Fox.app/Contents/MacOS/tools/Fox",
                true,
                false,
            ),
            (mac, "/bin/zsh", false, false),
            (
                mac,
                "/Applications/Fox.app.evil/Contents/MacOS/Fox",
                false,
                false,
            ),
            (linux, "/opt/fox/fox-desktop", true, false),
            (linux, "/opt/fox/resources/other", false, false),
            (linux, "/usr/bin/python3", false, false),
            (copy, "/tmp/fox", false, false),
        ] {
            let (helper, parent) = (Path::new(helper), Path::new(parent));
            assert_eq!(
                (
                    same_app(helper, parent) || is_engine(helper, parent),
                    is_main(helper, parent)
                ),
                (controls, approves),
                "{parent:?}"
            );
        }
    }

    #[test]
    fn electron_as_node_and_another_signer_give_no_yes() {
        assert!(runs_as_node(
            b"\x01\0\0\0/Applications/Fox\0\0Fox\0HOME=/x\0ELECTRON_RUN_AS_NODE=1\0"
        ));
        assert!(!runs_as_node(
            b"\x01\0\0\0/Applications/Fox\0\0Fox\0HOME=/x\0"
        ));
        assert!(!runs_as_node(
            b"\x01\0\0\0/Fox\0Fox\0ELECTRON_RUN_AS_NODE=\0"
        ));
        for value in ["1=", "="] {
            let args = format!("\x01\0\0\0/Fox\0Fox\0ELECTRON_RUN_AS_NODE={value}\0");
            assert!(runs_as_node(args.as_bytes()), "{value}");
        }
        assert!(signed_alike(Some(None), None));
        assert!(!signed_alike(None, None));
        assert!(!signed_alike(None, Some(("T", "com.foxapp.native"))));
        assert!(signed_alike(
            Some(Some("T")),
            Some(("T", "com.foxapp.native"))
        ));
        for other in [None, Some(("U", "com.foxapp.native")), Some(("T", "node"))] {
            assert!(!signed_alike(Some(Some("T")), other));
        }
    }

    /// Runs this test program in the places of a built Fox, as the app and as its helper.
    #[cfg(target_os = "macos")]
    mod built {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
        use std::io::Write;
        use std::path::Path;
        use std::process::Command;

        const ROLE: &str = "FOX_TEST_ROLE";
        const HELPER: &str = "FOX_TEST_HELPER";

        fn role(program: &Path, name: &str, helper: &Path) -> Command {
            let mut command = Command::new(program);
            command
                .env(ROLE, name)
                .env(HELPER, helper)
                .env_remove("ELECTRON_RUN_AS_NODE");
            command
        }

        fn answer(command: &mut Command) -> bool {
            let output = command.output().unwrap();
            match output.stdout.as_slice() {
                b"yes" => true,
                b"no" => false,
                _ => panic!("{command:?}: {output:?}"),
            }
        }

        fn appear() {
            // Without a window or an icon in the Dock.
            let app = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
            app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
            app.finishLaunching();
        }

        /// Starts a helper that waits for a line before it looks at its parent, as the card does.
        fn late(helper: &Path) -> std::process::Child {
            role(helper, "late", helper)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        }

        /// AppKit needs the main thread, and a test does not run there.
        extern "C" fn play() {
            let Ok(name) = std::env::var(ROLE) else {
                return;
            };
            let helper = std::path::PathBuf::from(std::env::var_os(HELPER).unwrap());
            let yes = match name.as_str() {
                "helper" => super::super::is_fox_app(),
                "late" => {
                    std::io::stdin().read_line(&mut String::new()).unwrap();
                    super::super::is_fox_app()
                }
                "swap" => {
                    appear();
                    let mut child = late(&helper);
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    let other = helper.with_extension("other");
                    std::fs::write(&other, "another file").unwrap();
                    std::fs::rename(&other, &helper).unwrap();
                    child.stdin.take().unwrap().write_all(b"\n").unwrap();
                    child.wait_with_output().unwrap().stdout == b"yes"
                }
                // The program before this one started the helper and then became the app.
                "after" => {
                    appear();
                    let folder = helper.parent().unwrap();
                    std::fs::write(folder.join("line"), "\n").unwrap();
                    let said = (0..50).find_map(|_| {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        std::fs::read_to_string(folder.join("said"))
                            .ok()
                            .filter(|said| !said.is_empty())
                    });
                    said.unwrap() == "yes"
                }
                _ => {
                    if name == "app" {
                        appear();
                    }
                    answer(&mut role(&helper, "helper", &helper))
                }
            };
            print!("{}", if yes { "yes" } else { "no" });
            std::process::exit(0);
        }

        #[used]
        #[unsafe(link_section = "__DATA,__mod_init_func")]
        static PLAY: extern "C" fn() = play;

        #[test]
        fn only_the_app_itself_starts_the_helper() {
            let home = std::env::temp_dir().join(format!("fox-layout-{}", std::process::id()));
            let contents = home.join("Fox.app/Contents");
            let put = |place: &str| {
                let to = contents.join(place);
                std::fs::create_dir_all(to.parent().unwrap()).unwrap();
                std::fs::copy(std::env::current_exe().unwrap(), &to).unwrap();
                to
            };
            let app = put("MacOS/Fox");
            let helper = put("Resources/computer-control/t3-computer-control");
            let part = put("Frameworks/Fox Helper.app/Contents/MacOS/Fox Helper");
            let node = put("Resources/engine/bin/node");
            let lower = |path: &Path| {
                let rest = path.strip_prefix(&home).unwrap().to_str().unwrap();
                home.join(rest.to_lowercase())
            };

            let accepted = answer(&mut role(&app, "app", &helper));
            // The case of a name does not matter on the disk of a Mac, unless it was made so.
            let other_case =
                !lower(&app).exists() || answer(&mut role(&lower(&app), "app", &lower(&helper)));
            // Electron runs as node only with a value.
            let [run_as_node, empty] = ["1", ""]
                .map(|value| answer(role(&app, "app", &helper).env("ELECTRON_RUN_AS_NODE", value)));
            let without_app = answer(&mut role(&app, "node", &helper));
            let others = [&part, &node].map(|other| answer(&mut role(other, "app", &helper)));
            let outside = answer(&mut role(&std::env::current_exe().unwrap(), "app", &helper));
            let became_app = answer(
                role(Path::new("/bin/sh"), "late", &helper)
                    .args([
                        "-c",
                        r#"cd "$(dirname "$1")"; mkfifo line; "$1" <line >said & FOX_TEST_ROLE=after exec "$2""#,
                        "sh",
                    ])
                    .args([&helper, &app]),
            );
            let swapped = answer(&mut role(&app, "swap", &helper));
            std::fs::remove_dir_all(&home).unwrap();

            assert!(accepted && other_case && empty);
            assert!(!run_as_node && !became_app, "{run_as_node} {became_app}");
            assert!(!swapped);
            assert!(!without_app && !outside);
            assert_eq!(others, [false; 2]);
        }
    }
}
