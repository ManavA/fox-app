use crate::peer::{self, Peer};
use crate::protocol::{self, HEADER, MAX_FRAME, MAX_HELLO, Reply};
use crate::terminal::Terminal;
use std::collections::BTreeMap;
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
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
    pub since: Instant,
    pub greeted: bool,
    pub readers: BTreeMap<u32, Reader>,
    peer: Peer,
    input: Vec<u8>,
    /// Where the first request in `input` that is not answered begins.
    next: usize,
    out: Vec<u8>,
    written: usize,
    /// It no longer takes answers. What it sent before that still counts.
    deaf: bool,
}

impl Client {
    pub fn new(stream: UnixStream, peer: Peer) -> Self {
        Self {
            stream,
            since: Instant::now(),
            greeted: false,
            readers: BTreeMap::new(),
            peer,
            input: Vec::new(),
            next: 0,
            out: Vec::new(),
            written: 0,
            deaf: false,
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
                if !peer::sent_by(&self.peer, self.stream.as_raw_fd()) {
                    return Err(ErrorKind::PermissionDenied.into());
                }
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

    /// Where the next request lies in `input`, once it is there as a whole.
    fn frame(&self) -> io::Result<Option<std::ops::Range<usize>>> {
        let start = self.next + HEADER;
        let Some(header) = self.input.get(self.next..start) else {
            return Ok(None);
        };
        let length = u32::from_le_bytes([header[0], header[1], header[2], header[3]]) as usize;
        if length > if self.greeted { MAX_FRAME } else { MAX_HELLO } {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok((start + length <= self.input.len()).then_some(start..start + length))
    }

    /// Whether a request can be answered without waiting for the client.
    pub fn has_request(&self) -> bool {
        self.accepts_requests() && !matches!(self.frame(), Ok(None))
    }

    pub fn next_request(&mut self) -> io::Result<Option<(u8, Vec<u8>)>> {
        if !self.accepts_requests() {
            return Ok(None);
        }
        let Some(body) = self.frame()? else {
            self.input.drain(..self.next);
            self.next = 0;
            if self.input.is_empty() && self.input.capacity() > BATCH {
                self.input = Vec::new();
            }
            return Ok(None);
        };
        self.next = body.end;
        Ok(Some((
            self.input[body.start - 1],
            self.input[body].to_vec(),
        )))
    }

    pub fn wants_write(&self, terminals: &BTreeMap<u32, Terminal>) -> bool {
        !self.deaf
            && (self.written < self.out.len()
                || self.readers.iter().any(|(id, reader)| {
                    terminals.get(id).is_some_and(|terminal| {
                        reader.sent < terminal.output.end()
                            || (terminal.ended().is_some() && !reader.told_exit)
                    })
                }))
    }

    /// Writes until the socket is full, the client has everything or its turn is over.
    pub fn send(&mut self, terminals: &BTreeMap<u32, Terminal>) -> io::Result<()> {
        let mut turn = 0;
        while turn < TURN {
            if self.deaf {
                self.out = Vec::new();
                self.written = 0;
                break;
            }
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
                Err(error) if error.kind() == ErrorKind::BrokenPipe => self.deaf = true,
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
