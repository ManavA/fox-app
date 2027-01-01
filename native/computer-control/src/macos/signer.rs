//! Who signed a running program, and how it was started.
use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};
use objc2_core_foundation::{CFDictionary, CFNumber, CFRetained, CFString, CFType};
use std::ffi::c_void;
use std::ptr::{NonNull, null, null_mut};

const SIGNING_INFORMATION: u32 = 1 << 1;

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecGuestAttributePid: &'static CFString;
    static kSecCodeInfoIdentifier: &'static CFString;
    static kSecCodeInfoTeamIdentifier: &'static CFString;
    fn SecCodeCopySelf(flags: u32, code: *mut *const CFType) -> i32;
    fn SecCodeCopyGuestWithAttributes(
        host: *const CFType,
        attributes: &CFDictionary,
        flags: u32,
        guest: *mut *const CFType,
    ) -> i32;
    fn SecCodeCheckValidity(code: &CFType, flags: u32, requirement: *const CFType) -> i32;
    fn SecCodeCopySigningInformation(
        code: &CFType,
        flags: u32,
        information: *mut *const CFDictionary,
    ) -> i32;
}

/// What a `Copy` call gave back, owned by the caller.
fn owned<T: objc2_core_foundation::Type>(
    call: impl FnOnce(*mut *const T) -> i32,
) -> Option<CFRetained<T>> {
    let mut found: *const T = null();
    let found = (call(&mut found) == 0).then(|| NonNull::new(found.cast_mut()))??;
    // SAFETY: on success the result is an object that this call owns.
    Some(unsafe { CFRetained::from_raw(found) })
}

fn text(information: &CFDictionary, key: &CFString) -> Option<String> {
    // SAFETY: the keys and values of this dictionary are CF objects.
    let value = unsafe { information.value(std::ptr::from_ref(key).cast::<c_void>()) };
    // SAFETY: the value lives as long as the dictionary.
    let value = unsafe { value.cast::<CFType>().as_ref() }?;
    Some(value.downcast_ref::<CFString>()?.to_string())
}

fn information(code: &CFType) -> Option<CFRetained<CFDictionary>> {
    // SAFETY: the code outlives the calls.
    unsafe {
        if SecCodeCheckValidity(code, 0, null()) != 0 {
            return None;
        }
        owned(|found| SecCodeCopySigningInformation(code, SIGNING_INFORMATION, found))
    }
}

pub fn own_team() -> Option<String> {
    // SAFETY: the result pointer is valid for the call.
    let code = owned(|found| unsafe { SecCodeCopySelf(0, found) })?;
    // SAFETY: the constant lives as long as the framework.
    text(&*information(&code)?, unsafe { kSecCodeInfoTeamIdentifier })
}

/// The team and the identifier of a running program whose signature is whole.
pub fn of(pid: u32) -> Option<(String, String)> {
    let number = CFNumber::new_i32(i32::try_from(pid).ok()?);
    // SAFETY: the constant lives as long as the framework, and the query outlives the call.
    let code = unsafe {
        let query = CFDictionary::from_slices(&[kSecGuestAttributePid], &[&*number]);
        let query: CFRetained<CFDictionary> = CFRetained::cast_unchecked(query);
        owned(|found| SecCodeCopyGuestWithAttributes(null(), &query, 0, found))?
    };
    let information = information(&code)?;
    // SAFETY: the constants live as long as the framework.
    let (team, id) = unsafe { (kSecCodeInfoTeamIdentifier, kSecCodeInfoIdentifier) };
    Some((text(&information, team)?, text(&information, id)?))
}

/// Whether macOS knows it as an app that can have windows, with or without an icon in the Dock. The
/// same program run as node is not one.
pub fn is_app(pid: u32) -> bool {
    i32::try_from(pid)
        .ok()
        .and_then(NSRunningApplication::runningApplicationWithProcessIdentifier)
        .is_some_and(|app| app.activationPolicy() != NSApplicationActivationPolicy::Prohibited)
}

/// The arguments and the environment that the program got at its start.
pub fn arguments(pid: u32) -> Option<Vec<u8>> {
    unsafe extern "C" {
        fn sysctl(
            name: *mut i32,
            length: u32,
            old: *mut c_void,
            old_length: *mut usize,
            new: *mut c_void,
            new_length: usize,
        ) -> i32;
    }
    const KERN: i32 = 1;
    const PROC_ARGS: i32 = 49;
    let mut name = [KERN, PROC_ARGS, i32::try_from(pid).ok()?];
    let mut buffer = vec![0u8; 1 << 20];
    let mut length = buffer.len();
    // SAFETY: the sizes are those of the buffers.
    let result = unsafe {
        sysctl(
            name.as_mut_ptr(),
            3,
            buffer.as_mut_ptr().cast(),
            &mut length,
            null_mut(),
            0,
        )
    };
    buffer.truncate(length);
    (result == 0).then_some(buffer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_start_of_a_running_program() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("5")
            .env("ELECTRON_RUN_AS_NODE", "1")
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let own = arguments(std::process::id()).unwrap();
        let other = arguments(child.id());
        let signer = of(child.id());
        let app = is_app(child.id());
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!own.is_empty() && !app);
        // macOS hides the environment of its own programs, so only the arguments are certain.
        assert!(other.unwrap().windows(5).any(|part| part == b"sleep"));
        // A program of Apple has no team.
        assert_eq!(signer, None);
    }

    #[test]
    fn knows_an_app_of_the_screen() {
        let finder = std::process::Command::new("/usr/bin/pgrep")
            .args(["-x", "Finder"])
            .output()
            .unwrap();
        // Nobody is signed in on a build machine.
        if let Ok(pid) = String::from_utf8_lossy(&finder.stdout).trim().parse() {
            assert!(is_app(pid));
        }
    }
}
