use crate::output::Output;
use crate::pty::{self, Spawned};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::process::ExitStatusExt;
use std::process::Child;
use std::time::{Duration, Instant};

const MAX_INPUT: usize = 8 * 1024 * 1024;
/// Read from one terminal before the others get their turn. A key typed beside a flood waits for it
/// twice, and a program prints no faster than this is read.
const READ_TURN: usize = 8 * 1024;
/// A job left in the background can hold the terminal open after its shell has gone.
const QUIET_AFTER_EXIT: Duration = Duration::from_millis(200);
const LONGEST_AFTER_EXIT: Duration = Duration::from_secs(2);
const HANGUP_GRACE: Duration = Duration::from_secs(2);

pub struct Terminal {
    pub pid: u32,
    pub device: String,
    pub cols: u16,
    pub rows: u16,
    pub keep: Option<String>,
    pub output: Output,
    child: Child,
    /// Gone once the process has exited and its output is read.
    master: Option<File>,
    /// The process closed its terminal; the descriptor would report that forever.
    hung_up: bool,
    input: VecDeque<u8>,
    exit: Option<Exit>,
    last_read: Instant,
    kill_at: Option<Instant>,
}

#[derive(Clone, Copy)]
pub struct Exit {
    pub code: i32,
    pub signal: i32,
    at: Instant,
}

impl Terminal {
    pub fn new(
        spawned: Spawned,
        cols: u16,
        rows: u16,
        keep: Option<String>,
        capacity: usize,
    ) -> Self {
        Self {
            pid: spawned.child.id(),
            device: spawned.device,
            cols,
            rows,
            keep,
            output: Output::new(capacity),
            child: spawned.child,
            master: Some(spawned.master),
            hung_up: false,
            input: VecDeque::new(),
            exit: None,
            last_read: Instant::now(),
            kill_at: None,
        }
    }

    pub fn master(&self) -> Option<&File> {
        self.master.as_ref()
    }

    pub fn is_open(&self) -> bool {
        self.master.is_some() && !self.hung_up
    }

    pub fn has_input(&self) -> bool {
        !self.input.is_empty()
    }

    /// How the process ended, once all of its output is in `output`.
    pub fn ended(&self) -> Option<Exit> {
        self.exit.filter(|_| self.master.is_none())
    }

    pub fn is_running(&self) -> bool {
        self.exit.is_none()
    }

    pub fn write(&mut self, data: &[u8]) {
        if self.input.len() + data.len() <= MAX_INPUT {
            self.input.extend(data);
            self.flush_input();
        }
    }

    pub fn flush_input(&mut self) {
        let Some(master) = &mut self.master else {
            self.input.clear();
            return;
        };
        while !self.input.is_empty() {
            match master.write(self.input.as_slices().0) {
                Ok(written) => drop(self.input.drain(..written)),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(error) => {
                    if error.kind() != ErrorKind::WouldBlock {
                        self.input.clear();
                    }
                    break;
                }
            }
        }
        if self.input.is_empty() && self.input.capacity() > READ_TURN {
            self.input = VecDeque::new();
        }
    }

    pub fn read(&mut self, buffer: &mut [u8]) {
        let Some(master) = &mut self.master else {
            return;
        };
        let mut total = 0;
        while total < READ_TURN {
            match master.read(buffer) {
                Ok(0) => {
                    self.hung_up = true;
                    break;
                }
                Ok(count) => {
                    total += count;
                    self.output.push(&buffer[..count], self.cols, self.rows);
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(error) => {
                    // Linux reports EIO once every process has closed the terminal.
                    self.hung_up = error.kind() != ErrorKind::WouldBlock;
                    break;
                }
            }
        }
        if total > 0 {
            self.last_read = Instant::now();
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        (self.cols, self.rows) = (cols, rows);
        self.output.resize(cols, rows);
        if let Some(master) = &self.master {
            pty::resize(master, cols, rows);
        }
    }

    pub fn kill(&self, signal: i32) {
        // The process is not reaped before `exit` is set, so the id is still its own.
        if self.exit.is_none() {
            unsafe { libc::kill(self.pid as libc::pid_t, signal) };
        }
    }

    pub fn hang_up(&mut self) {
        self.kill(libc::SIGHUP);
        self.kill_at = Some(Instant::now() + HANGUP_GRACE);
    }

    pub fn reap(&mut self) {
        if self.exit.is_some() {
            return;
        }
        if let Ok(Some(status)) = self.child.try_wait() {
            self.exit = Some(Exit {
                code: status.code().unwrap_or(0),
                signal: status.signal().unwrap_or(0),
                at: Instant::now(),
            });
        }
    }

    /// Does what is due and returns when to look again. Output nobody reads yet holds an exit back.
    pub fn tick(&mut self, now: Instant, paused: bool) -> Option<Instant> {
        if let Some(at) = self.kill_at.filter(|_| self.exit.is_none()) {
            if now < at {
                return Some(at);
            }
            self.kill(libc::SIGKILL);
            self.kill_at = None;
        }
        let exit = self.exit.filter(|_| self.master.is_some())?;
        if self.hung_up {
            self.master = None;
            return None;
        }
        if paused {
            return None;
        }
        let end =
            (exit.at.max(self.last_read) + QUIET_AFTER_EXIT).min(exit.at + LONGEST_AFTER_EXIT);
        if now < end {
            return Some(end);
        }
        self.master = None;
        None
    }
}
