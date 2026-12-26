//! Finds the key that types a character on the user's current keyboard layout.
use crate::keys::Key;
use objc2_core_foundation::{CFData, CFRetained, CFString};
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::NonNull;

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: &'static CFString;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
    fn TISGetInputSourceProperty(source: *mut c_void, key: &CFString) -> *const CFData;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const u8,
        key: u16,
        action: u16,
        modifiers: u32,
        keyboard: u32,
        options: u32,
        dead_keys: *mut u32,
        max: usize,
        length: *mut usize,
        text: *mut u16,
    ) -> i32;
}

#[derive(Debug, Clone, Copy)]
pub struct Press {
    pub code: u16,
    pub shift: bool,
}

/// Every character one key types, alone or with Shift. Must run on the main thread.
fn layout() -> HashMap<char, Press> {
    let mut map = HashMap::new();
    // SAFETY: the source is released when `_source` drops, after the layout data was read.
    unsafe {
        let Some(source) = NonNull::new(TISCopyCurrentKeyboardLayoutInputSource()) else {
            return map;
        };
        let _source = CFRetained::from_raw(source.cast::<objc2_core_foundation::CFType>());
        let data = TISGetInputSourceProperty(source.as_ptr(), kTISPropertyUnicodeKeyLayoutData);
        let Some(data) = data.as_ref() else {
            return map;
        };
        let keyboard = u32::from(LMGetKbdType());
        for shift in [false, true] {
            for code in 0..128 {
                let (mut dead, mut length, mut text) = (0, 0, [0u16; 4]);
                let error = UCKeyTranslate(
                    data.byte_ptr(),
                    code,
                    0,
                    if shift { 2 } else { 0 },
                    keyboard,
                    1,
                    &mut dead,
                    text.len(),
                    &mut length,
                    text.as_mut_ptr(),
                );
                if error != 0 || length != 1 {
                    continue;
                }
                if let Some(typed) = char::from_u32(u32::from(text[0])) {
                    map.entry(typed).or_insert(Press { code, shift });
                }
            }
        }
    }
    map
}

pub fn find(key: Key) -> Option<Press> {
    let code = match key {
        Key::Char(wanted) => return layout().get(&wanted).copied(),
        Key::Enter => 36,
        Key::Tab => 48,
        Key::Space => 49,
        Key::Backspace => 51,
        Key::Escape => 53,
        Key::Delete => 117,
        Key::Home => 115,
        Key::End => 119,
        Key::PageUp => 116,
        Key::PageDown => 121,
        Key::Left => 123,
        Key::Right => 124,
        Key::Down => 125,
        Key::Up => 126,
        Key::Function(number) => *[
            122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80,
            90,
        ]
        .get(usize::from(number) - 1)?,
    };
    Some(Press { code, shift: false })
}
