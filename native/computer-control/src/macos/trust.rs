//! Whether macOS lets Fox control other apps: every one, only some, or none.
use super::trusted;
use crate::backend::PermissionState;
use crate::model::Permission;
use objc2_application_services::AXIsProcessTrustedWithOptions;
use objc2_core_foundation::{CFDictionary, CFString};
use std::ffi::{CStr, c_char, c_void};

unsafe extern "C" {
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
}

/// From macOS 27.3 `AXIsProcessTrusted` also says yes when only some apps are allowed. Without the
/// option that asks, this shows nothing.
pub fn trusted_for_all() -> bool {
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

pub fn state(all: bool, some: bool) -> PermissionState {
    PermissionState {
        id: Permission::Accessibility,
        granted: all,
        detail: (!all && some).then(|| ONLY_SOME.into()),
    }
}

pub const ONLY_SOME: &str = "macOS lets Fox control only some apps. In System Settings, Privacy & Security, System & App Protection Override, press (i) beside Fox and turn on \u{201c}Control Your Entire Mac and All Apps\u{201d}.";

#[test]
fn a_grant_for_some_apps_is_not_the_permission() {
    assert!(state(true, true).granted && state(true, true).detail.is_none());
    let some = state(false, true);
    assert!(!some.granted && some.detail.is_some());
    assert!(!state(false, false).granted && state(false, false).detail.is_none());
}
