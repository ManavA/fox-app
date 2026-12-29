use std::ops::{Deref, DerefMut};
use std::ptr::NonNull;

pub const BLOCK: usize = 256 * 1024;

/// Memory straight from the system. macOS counts what an allocator keeps for reuse as used, and it
/// keeps a lot of what a flood of output leaves behind; an unmapped block is gone at once.
pub struct Block(NonNull<u8>);

impl Block {
    pub fn new() -> Self {
        let start = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                BLOCK,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_PRIVATE | libc::MAP_ANON,
                -1,
                0,
            )
        };
        assert!(start != libc::MAP_FAILED, "out of memory");
        Self(NonNull::new(start.cast()).expect("a mapping has an address"))
    }
}

impl Drop for Block {
    fn drop(&mut self) {
        unsafe { libc::munmap(self.0.as_ptr().cast(), BLOCK) };
    }
}

impl Deref for Block {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.0.as_ptr(), BLOCK) }
    }
}

impl DerefMut for Block {
    fn deref_mut(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.0.as_ptr(), BLOCK) }
    }
}
