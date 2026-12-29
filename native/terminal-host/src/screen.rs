//! The screen that output leaves behind, as VT text that draws it again.

#[cfg(feature = "screen")]
mod ghostty {
    use std::ffi::{c_int, c_void};
    use std::ptr::{null, null_mut};

    // From native/libghostty-vt/include/ghostty/vt.
    const SUCCESS: c_int = 0;
    static FORMAT_VT: c_int = 1;
    const OPTION_EMIT: c_int = 1;
    const OPTION_EXTRAS: c_int = 5;
    static EXTRAS_ALL: u32 = 0xfff;

    unsafe extern "C" {
        fn ghostty_terminal_new(
            allocator: *const c_void,
            terminal: *mut *mut c_void,
            cols: u16,
            rows: u16,
        ) -> c_int;
        fn ghostty_terminal_free(terminal: *mut c_void);
        fn ghostty_terminal_resize(
            terminal: *mut c_void,
            cols: u16,
            rows: u16,
            cell_width: u32,
            cell_height: u32,
        ) -> c_int;
        fn ghostty_terminal_vt_write(terminal: *mut c_void, data: *const u8, length: usize);
        fn ghostty_formatter_terminal_new(
            allocator: *const c_void,
            formatter: *mut *mut c_void,
            terminal: *mut c_void,
        ) -> c_int;
        fn ghostty_formatter_set(
            formatter: *mut c_void,
            option: c_int,
            value: *const c_void,
        ) -> c_int;
        fn ghostty_formatter_format_alloc(
            formatter: *mut c_void,
            allocator: *const c_void,
            out: *mut *mut u8,
            length: *mut usize,
        ) -> c_int;
        fn ghostty_formatter_free(formatter: *mut c_void);
        fn ghostty_free(allocator: *const c_void, data: *mut u8, length: usize);
    }

    /// Nothing can be drawn without a cell, and a size from a client can ask for gigabytes.
    fn drawable(cols: u16, rows: u16) -> (u16, u16) {
        (cols.clamp(1, 2000), rows.clamp(1, 1000))
    }

    /// Null when libghostty-vt could not make one; every use of it is then without effect.
    pub struct Screen(*mut c_void);

    impl Screen {
        pub fn new(cols: u16, rows: u16) -> Self {
            let (cols, rows) = drawable(cols, rows);
            let mut terminal = null_mut();
            let made = unsafe { ghostty_terminal_new(null(), &mut terminal, cols, rows) };
            Self(if made == SUCCESS {
                terminal
            } else {
                null_mut()
            })
        }

        pub fn write(&mut self, data: &[u8]) {
            unsafe { ghostty_terminal_vt_write(self.0, data.as_ptr(), data.len()) }
        }

        pub fn resize(&mut self, cols: u16, rows: u16) {
            let (cols, rows) = drawable(cols, rows);
            unsafe { ghostty_terminal_resize(self.0, cols, rows, 1, 1) };
        }

        pub fn format(&self) -> Option<String> {
            let mut formatter = null_mut();
            let mut data = null_mut();
            let mut length = 0;
            unsafe {
                if ghostty_formatter_terminal_new(null(), &mut formatter, self.0) != SUCCESS {
                    return None;
                }
                ghostty_formatter_set(formatter, OPTION_EMIT, (&raw const FORMAT_VT).cast());
                ghostty_formatter_set(formatter, OPTION_EXTRAS, (&raw const EXTRAS_ALL).cast());
                let formatted =
                    ghostty_formatter_format_alloc(formatter, null(), &mut data, &mut length);
                ghostty_formatter_free(formatter);
                if formatted != SUCCESS || data.is_null() {
                    return None;
                }
                let text = std::slice::from_raw_parts(data, length);
                let text = String::from_utf8_lossy(text).into_owned();
                ghostty_free(null(), data, length);
                Some(text)
            }
        }
    }

    impl Drop for Screen {
        fn drop(&mut self) {
            unsafe { ghostty_terminal_free(self.0) }
        }
    }
}

#[cfg(not(feature = "screen"))]
mod none {
    pub struct Screen;

    impl Screen {
        pub fn new(_cols: u16, _rows: u16) -> Self {
            Self
        }
        pub fn write(&mut self, _data: &[u8]) {}
        pub fn resize(&mut self, _cols: u16, _rows: u16) {}
        pub fn format(&self) -> Option<String> {
            None
        }
    }
}

#[cfg(feature = "screen")]
pub use ghostty::Screen;
#[cfg(not(feature = "screen"))]
pub use none::Screen;
