use crate::block::{BLOCK, Block};
use crate::screen::Screen;
use std::collections::VecDeque;

/// What the server keeps of a terminal, so nothing it would show is lost while it is away.
pub const CAPACITY: usize = 8 * 1024 * 1024;
/// Kept after a save, for a reader without an offset.
const TAIL: u64 = 64 * 1024;

/// The output no server has saved yet, addressed by its offset from the terminal's start.
pub struct Output {
    blocks: VecDeque<Block>,
    /// Where the first block's kept bytes begin.
    skipped: usize,
    length: usize,
    start: u64,
    saved: u64,
    capacity: usize,
    lost: Option<Screen>,
}

impl Output {
    pub fn new(capacity: usize) -> Self {
        Self {
            blocks: VecDeque::new(),
            skipped: 0,
            length: 0,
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
        self.start + self.length as u64
    }

    pub fn push(&mut self, mut data: &[u8], cols: u16, rows: u16) {
        while !data.is_empty() {
            let used = self.skipped + self.length;
            if used == self.blocks.len() * BLOCK {
                self.blocks.push_back(Block::new());
            }
            let count = data.len().min(BLOCK - used % BLOCK);
            let (now, later) = data.split_at(count);
            self.blocks[used / BLOCK][used % BLOCK..][..count].copy_from_slice(now);
            self.length += count;
            data = later;
        }
        let excess = self.length.saturating_sub(self.capacity);
        if excess == 0 {
            return;
        }
        let unsaved = (self.saved.saturating_sub(self.start) as usize).min(excess);
        if unsaved < excess {
            let mut screen = self.lost.take().unwrap_or_else(|| Screen::new(cols, rows));
            for part in self.parts(unsaved, excess) {
                screen.write(part);
            }
            self.lost = Some(screen);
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
        for part in self.parts(from, self.length.min(from + limit)) {
            out.extend_from_slice(part);
        }
    }

    /// The kept bytes `from..to`, counted from `start`, block by block.
    fn parts(&self, from: usize, to: usize) -> impl Iterator<Item = &[u8]> {
        let (mut at, end) = (self.skipped + from, self.skipped + to);
        std::iter::from_fn(move || {
            let count = end.saturating_sub(at).min(BLOCK - at % BLOCK);
            let part = (count > 0).then(|| &self.blocks[at / BLOCK][at % BLOCK..][..count]);
            at += count;
            part
        })
    }

    fn drop_front(&mut self, count: usize) {
        self.start += count as u64;
        self.length -= count;
        self.skipped += count;
        self.blocks.drain(..self.skipped / BLOCK);
        self.skipped %= BLOCK;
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
    }

    #[test]
    fn output_reads_the_same_across_blocks() {
        let mut output = Output::new(3 * BLOCK);
        let all: Vec<u8> = (0..5 * BLOCK as u32).map(|n| (n % 251) as u8).collect();
        for part in all.chunks(70_001) {
            output.push(part, 80, 24);
        }
        assert_eq!(output.start(), 2 * BLOCK as u64);
        let mut out = Vec::new();
        output.copy(output.start() + 9, 2 * BLOCK, &mut out);
        assert!(out == all[2 * BLOCK + 9..4 * BLOCK + 9]);
        output.save(output.end(), u64::MAX);
        assert_eq!(output.blocks.len(), 1);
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
