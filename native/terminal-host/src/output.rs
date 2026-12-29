use crate::screen::Screen;
use std::collections::VecDeque;

/// What the server keeps of a terminal, so nothing it would show is lost while it is away.
pub const CAPACITY: usize = 8 * 1024 * 1024;
/// Kept after a save, for a reader without an offset.
const TAIL: u64 = 64 * 1024;

/// The output no server has saved yet, addressed by its offset from the terminal's start.
pub struct Output {
    bytes: VecDeque<u8>,
    start: u64,
    saved: u64,
    capacity: usize,
    lost: Option<Screen>,
}

impl Output {
    pub fn new(capacity: usize) -> Self {
        Self {
            bytes: VecDeque::new(),
            start: 0,
            saved: 0,
            capacity,
            lost: None,
        }
    }

    pub fn start(&self) -> u64 {
        self.start
    }

    pub fn end(&self) -> u64 {
        self.start + self.bytes.len() as u64
    }

    pub fn push(&mut self, data: &[u8], cols: u16, rows: u16) {
        self.bytes.extend(data);
        let excess = self.bytes.len().saturating_sub(self.capacity);
        if excess == 0 {
            return;
        }
        let unsaved = (self.saved.saturating_sub(self.start) as usize).min(excess);
        if unsaved < excess {
            let screen = self.lost.get_or_insert_with(|| Screen::new(cols, rows));
            let (front, back) = self.bytes.as_slices();
            let split = front.len();
            screen.write(&front[unsaved.min(split)..excess.min(split)]);
            screen.write(&back[unsaved.max(split) - split..excess.max(split) - split]);
        }
        self.drop_front(excess);
    }

    /// Drops saved output, but none that a reader at `needed` still waits for.
    pub fn save(&mut self, offset: u64, needed: u64) {
        self.saved = self.saved.max(offset.min(self.end()));
        if self.saved >= self.start {
            self.lost = None;
        }
        let keep_from = self.saved.min(needed).min(self.end().saturating_sub(TAIL));
        if keep_from > self.start {
            self.drop_front((keep_from - self.start) as usize);
        }
        if self.bytes.capacity() > 4 * self.bytes.len().max(TAIL as usize) {
            self.bytes.shrink_to(2 * self.bytes.len());
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        if let Some(screen) = &mut self.lost {
            screen.resize(cols, rows);
        }
    }

    /// The screen at `start`, when output before it was dropped unsaved.
    pub fn screen(&self) -> Option<String> {
        self.lost.as_ref().and_then(Screen::format)
    }

    /// Appends up to `limit` bytes from `offset` to `out`.
    pub fn copy(&self, offset: u64, limit: usize, out: &mut Vec<u8>) {
        let from = (offset - self.start) as usize;
        let to = self.bytes.len().min(from + limit);
        let (front, back) = self.bytes.as_slices();
        let split = front.len();
        out.extend_from_slice(&front[from.min(split)..to.min(split)]);
        out.extend_from_slice(&back[from.max(split) - split..to.max(split) - split]);
    }

    fn drop_front(&mut self, count: usize) {
        self.bytes.drain(..count);
        self.start += count as u64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(output: &Output, from: u64) -> String {
        let mut out = Vec::new();
        output.copy(from, usize::MAX >> 1, &mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn overflow_keeps_the_newest_bytes_at_their_offsets() {
        let mut output = Output::new(8);
        output.push(b"abcdef", 80, 24);
        output.push(b"ghijkl", 80, 24);
        assert_eq!((output.start(), output.end()), (4, 12));
        assert_eq!(text(&output, 4), "efghijkl");
        assert_eq!(text(&output, 10), "kl");
    }

    #[test]
    fn saved_output_is_dropped_unless_a_reader_needs_it() {
        let mut output = Output::new(CAPACITY);
        let size = 4 * TAIL;
        output.push(&vec![b'x'; size as usize], 80, 24);
        output.save(size, 100);
        assert_eq!(output.start(), 100);
        output.save(size, u64::MAX);
        assert_eq!(output.start(), size - TAIL);
        assert!(output.bytes.capacity() <= 4 * TAIL as usize);
    }

    #[cfg(feature = "screen")]
    #[test]
    fn the_screen_shows_only_what_was_lost_unsaved() {
        let mut output = Output::new(6);
        output.push(b"saved ", 80, 24);
        output.save(6, 6);
        output.push(b"\x1b[?1049h\x1b[?2004hgone, kept", 80, 24);
        let screen = output.screen().unwrap();
        assert!(screen.contains("gone") && !screen.contains("saved") && !screen.contains("kept"));
        assert!(screen.contains("\x1b[?2004h"));
        assert_eq!(text(&output, output.start()), ", kept");
        output.save(output.end(), u64::MAX);
        assert!(output.screen().is_none());
    }
}
