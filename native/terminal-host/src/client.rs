use crate::protocol::{self, HEADER, MAX_FRAME, Reply};
use crate::terminal::Terminal;
use std::collections::BTreeMap;
use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::net::UnixStream;
use std::time::Instant;

/// Output handed to the socket at a time, shared by all terminals of the client.
const BATCH: usize = 64 * 1024;
const FRAME: usize = 16 * 1024;
/// One client's turn, so that a fast reader leaves time for input and the others.
const TURN: usize = 8 * BATCH;
/// Replies a client may leave unread before its requests wait.
const MAX_REPLIES: usize = 1024 * 1024;

pub struct Reader {
    pub sent: u64,
    pub moved: Instant,
    told_exit: bool,
}

pub struct Client {
    pub stream: UnixStream,
    pub greeted: bool,
    pub readers: BTreeMap<u32, Reader>,
    input: Vec<u8>,
    out: Vec<u8>,
    written: usize,
}

impl Client {
    pub fn new(stream: UnixStream) -> Self {
        Self {
            stream,
            greeted: false,
            readers: BTreeMap::new(),
            input: Vec::new(),
            out: Vec::new(),
            written: 0,
        }
    }

    pub fn accepts_requests(&self) -> bool {
        self.out.len() - self.written < MAX_REPLIES
    }

    pub fn reply(&mut self, reply: &Reply) {
        protocol::control(&mut self.out, reply);
    }

    pub fn attach(&mut self, id: u32, from: u64) {
        let reader = Reader {
            sent: from,
            moved: Instant::now(),
            told_exit: false,
        };
        self.readers.insert(id, reader);
    }

    /// Reads what has arrived. An error or the end means that the client is gone.
    pub fn receive(&mut self, buffer: &mut [u8]) -> io::Result<()> {
        match self.stream.read(buffer) {
            Ok(0) => Err(ErrorKind::UnexpectedEof.into()),
            Ok(count) => {
                self.input.extend_from_slice(&buffer[..count]);
                Ok(())
            }
            Err(error)
                if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) =>
            {
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    pub fn next_frames(&mut self) -> io::Result<Vec<(u8, Vec<u8>)>> {
        let mut frames = Vec::new();
        let mut at = 0;
        while let Some(header) = self.input.get(at..at + HEADER) {
            let length = u32::from_le_bytes([header[0], header[1], header[2], header[3]]) as usize;
            if length > MAX_FRAME {
                return Err(ErrorKind::InvalidData.into());
            }
            let Some(body) = self.input.get(at + HEADER..at + HEADER + length) else {
                break;
            };
            frames.push((header[4], body.to_vec()));
            at += HEADER + length;
        }
        self.input.drain(..at);
        if self.input.is_empty() && self.input.capacity() > BATCH {
            self.input = Vec::new();
        }
        Ok(frames)
    }

    pub fn wants_write(&self, terminals: &BTreeMap<u32, Terminal>) -> bool {
        self.written < self.out.len()
            || self.readers.iter().any(|(id, reader)| {
                terminals.get(id).is_some_and(|terminal| {
                    reader.sent < terminal.output.end()
                        || (terminal.ended().is_some() && !reader.told_exit)
                })
            })
    }

    /// Writes until the socket is full, the client has everything or its turn is over.
    pub fn send(&mut self, terminals: &BTreeMap<u32, Terminal>) -> io::Result<()> {
        let mut turn = 0;
        while turn < TURN {
            if self.written == self.out.len() {
                self.out.clear();
                self.written = 0;
                self.fill(terminals);
                if self.out.is_empty() {
                    if self.out.capacity() > 2 * BATCH {
                        self.out = Vec::new();
                    }
                    break;
                }
            }
            match self.stream.write(&self.out[self.written..]) {
                Ok(count) => {
                    self.written += count;
                    turn += count;
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn fill(&mut self, terminals: &BTreeMap<u32, Terminal>) {
        // The least output first: an echo does not wait behind a flood.
        let mut waiting: Vec<(u64, u32)> = self
            .readers
            .iter()
            .filter_map(|(id, reader)| {
                let left = terminals.get(id)?.output.end().saturating_sub(reader.sent);
                Some((left, *id))
            })
            .collect();
        waiting.sort_unstable();
        for (_, id) in waiting {
            let (Some(terminal), Some(reader)) = (terminals.get(&id), self.readers.get_mut(&id))
            else {
                continue;
            };
            let output = &terminal.output;
            if reader.sent < output.start() {
                let gap = Reply::Gap {
                    id,
                    from: reader.sent,
                    to: output.start(),
                    screen: output.screen(),
                };
                protocol::control(&mut self.out, &gap);
                reader.sent = output.start();
            }
            let count = ((output.end() - reader.sent) as usize).min(FRAME);
            if count > 0 && self.out.len() < BATCH {
                protocol::header(&mut self.out, protocol::DATA, 12 + count);
                self.out.extend_from_slice(&id.to_le_bytes());
                self.out.extend_from_slice(&reader.sent.to_le_bytes());
                output.copy(reader.sent, count, &mut self.out);
                reader.sent += count as u64;
                reader.moved = Instant::now();
            }
            if let Some(exit) = terminal.ended()
                && reader.sent == output.end()
                && !reader.told_exit
            {
                let exited = Reply::Exited {
                    id,
                    code: exit.code,
                    signal: exit.signal,
                };
                protocol::control(&mut self.out, &exited);
                reader.told_exit = true;
            }
        }
    }
}
