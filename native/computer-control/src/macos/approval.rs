//! One-time secrets for approvals that Fox keeps across starts.
//!
//! macOS lets only the program that made a keychain item read it without asking the person, so the
//! items are made here and not by Fox. A new one for Super agent mode needs the person: another
//! program can click Fox's own question, but it has no finger and does not know the password.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_core_foundation::{CFBoolean, CFData, CFDictionary, CFRetained, CFString, CFType};
use objc2_foundation::{NSError, NSString};
use std::io::Read;
use std::ptr::{NonNull, null, null_mut};
use std::sync::mpsc;

pub const APPROVAL: &str = "--approval";
const SUPER_AGENT: &str = "super-agent";
/// What the native app keeps.
const NATIVE: &str = "super-agent-native";
const NAMES: [&str; 3] = [SUPER_AGENT, NATIVE, "computer-control"];

const DONE: i32 = 0;
const FAILED: i32 = 1;
/// The person agreed, but the keychain did not take the secret.
const NOT_KEPT: i32 = 3;

const NOT_FOUND: i32 = -25300;
/// Touch ID, Apple Watch or the password of the Mac's user.
const DEVICE_OWNER: isize = 2;

#[link(name = "LocalAuthentication", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecClass: &'static CFString;
    static kSecClassGenericPassword: &'static CFString;
    static kSecAttrService: &'static CFString;
    static kSecAttrAccount: &'static CFString;
    static kSecAttrLabel: &'static CFString;
    static kSecValueData: &'static CFString;
    static kSecReturnData: &'static CFString;
    fn SecItemAdd(item: &CFDictionary, result: *mut *const CFType) -> i32;
    fn SecItemCopyMatching(query: &CFDictionary, result: *mut *const CFType) -> i32;
    fn SecItemDelete(query: &CFDictionary) -> i32;
    fn SecKeychainSetUserInteractionAllowed(allowed: u8) -> i32;
}

/// `name` and what is asked about it, as `SecItem` calls want it.
fn query(name: &str, more: &[(&CFString, &CFType)]) -> CFRetained<CFDictionary> {
    let service = CFString::from_static_str("Fox approval");
    let account = CFString::from_str(name);
    // SAFETY: the constants live as long as the framework is loaded.
    let (class, password, by_service, by_account) = unsafe {
        (
            kSecClass,
            kSecClassGenericPassword,
            kSecAttrService,
            kSecAttrAccount,
        )
    };
    let mut keys = vec![class, by_service, by_account];
    let mut values: Vec<&CFType> = vec![password, &service, &account];
    for (key, value) in more {
        keys.push(key);
        values.push(value);
    }
    let query = CFDictionary::from_slices(&keys, &values);
    // SAFETY: only the type of the keys and values is dropped.
    unsafe { CFRetained::cast_unchecked(query) }
}

fn remove(name: &str) -> bool {
    // SAFETY: the query outlives the call.
    matches!(
        unsafe { SecItemDelete(&query(name, &[])) },
        DONE | NOT_FOUND
    )
}

fn random_secret() -> Option<String> {
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Makes a new item, because one that another program made would stay readable to it.
fn renew(name: &str) -> Option<String> {
    let secret = random_secret()?;
    if !remove(name) {
        return None;
    }
    let label = CFString::from_str(&format!("Fox {name}"));
    let data = CFData::from_bytes(secret.as_bytes());
    // SAFETY: the constants live as long as the framework, the item outlives the call.
    let added = unsafe {
        let item = query(name, &[(kSecAttrLabel, &label), (kSecValueData, &data)]);
        SecItemAdd(&item, null_mut())
    };
    (added == DONE).then_some(secret)
}

fn matches(name: &str, secret: &[u8]) -> bool {
    let mut found: *const CFType = null();
    // SAFETY: on success the result is an object that this call owns.
    let found = unsafe {
        let query = query(name, &[(kSecReturnData, CFBoolean::new(true))]);
        if SecItemCopyMatching(&query, &mut found) != DONE {
            return false;
        }
        NonNull::new(found.cast_mut()).map(|found| CFRetained::from_raw(found))
    };
    found
        .and_then(|found| found.downcast::<CFData>().ok())
        .is_some_and(|found| !secret.is_empty() && found.to_vec() == secret)
}

/// Shows the system's own dialog. Every error, and a Mac without a password, counts as no.
fn is_the_person(reason: &str) -> bool {
    if reason.is_empty() {
        return false;
    }
    let (send, answer) = mpsc::channel();
    let reply = RcBlock::new(move |agreed: Bool, _: *mut NSError| {
        let _ = send.send(agreed.as_bool());
    });
    // SAFETY: the selectors and types are those of LAContext; the block is copied by the call.
    unsafe {
        let context: Retained<AnyObject> = msg_send![class!(LAContext), new];
        let _: () = msg_send![
            &*context,
            evaluatePolicy: DEVICE_OWNER,
            localizedReason: &*NSString::from_str(reason),
            reply: &*reply,
        ];
        let agreed = answer.recv().unwrap_or(false);
        let _: () = msg_send![&*context, invalidate];
        agreed
    }
}

/// The server of Fox may do this without the app: a phone can turn the mode off while the app is
/// closed, and a copy of the kept file must not count after that.
fn ends_super_agent(action: &str, name: &str) -> bool {
    action == "remove" && [SUPER_AGENT, NATIVE].contains(&name)
}

#[test]
fn only_the_end_of_super_agent_mode_needs_no_app() {
    assert!(ends_super_agent("remove", "super-agent"));
    assert!(ends_super_agent("remove", "super-agent-native"));
    for (action, name) in [
        ("renew", "super-agent"),
        ("matches", "super-agent-native"),
        ("remove", "computer-control"),
    ] {
        assert!(!ends_super_agent(action, name));
    }
}

/// Runs `<renew|matches|remove> <name>` and gives the exit code. Stdin holds what the person is
/// asked for `renew`, which prints the new secret, and the secret for `matches`.
pub fn run(mut args: impl Iterator<Item = String>) -> i32 {
    let (Some(action), Some(name)) = (args.next(), args.next()) else {
        return FAILED;
    };
    let mut input = String::new();
    if !NAMES.contains(&name.as_str())
        || !(ends_super_agent(&action, &name) && crate::parent::is_fox()
            || crate::parent::is_fox_app())
        || std::io::stdin().read_to_string(&mut input).is_err()
    {
        return FAILED;
    }
    // A locked keychain or a changed signature counts as no; a password window here would only
    // confuse. SAFETY: it has no preconditions.
    unsafe { SecKeychainSetUserInteractionAllowed(0) };
    match action.as_str() {
        "renew" if name != "computer-control" && !is_the_person(&input) => FAILED,
        "renew" => match renew(&name) {
            Some(secret) => {
                println!("{secret}");
                DONE
            }
            None => NOT_KEPT,
        },
        "matches" if matches(&name, input.as_bytes()) => DONE,
        "remove" if remove(&name) => DONE,
        _ => FAILED,
    }
}
