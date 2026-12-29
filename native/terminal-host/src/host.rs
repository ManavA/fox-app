use crate::client::Client;
use crate::output::CAPACITY;
use crate::protocol::{CONTROL, DATA, Listed, PROTOCOL, Reply, Request};
use crate::pty::{self, Launch, check};
use crate::terminal::Terminal;
use crate::wait::{Interest, can_watch, wait};
use std::collections::BTreeMap;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Output the fastest reader may have left before the terminal waits for it.
const WINDOW: u64 = 1024 * 1024;
/// A reader that takes nothing for this long no longer holds its terminal back.
const STUCK: Duration = Duration::from_secs(5);
/// How long the host stays without a server when no terminal runs.
const LINGER: Duration = Duration::from_secs(10);
/// The same while a terminal ended and no server has seen how.
const LINGER_FOR_EXIT: Duration = Duration::from_secs(600);

static CHILD_SIGNAL: AtomicI32 = AtomicI32::new(-1);

extern "C" fn on_child(_: libc::c_int) {
    unsafe {
        let saved = *errno();
        libc::write(
            CHILD_SIGNAL.load(Ordering::Relaxed),
            [0u8].as_ptr().cast(),
            1,
        );
        *errno() = saved;
    }
}

unsafe fn errno() -> *mut libc::c_int {
    #[cfg(target_os = "macos")]
    unsafe {
        libc::__error()
    }
    #[cfg(not(target_os = "macos"))]
    unsafe {
        libc::__errno_location()
    }
}

pub fn run(directory: &Path) -> io::Result<()> {
    private_directory(directory)?;
    let directory = directory.canonicalize()?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(directory.join(format!("v{PROTOCOL}.lock")))?;
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        let error = io::Error::last_os_error();
        if error.kind() != ErrorKind::WouldBlock {
            return Err(error);
        }
        println!("running");
        return Ok(());
    }
    let socket = directory.join(format!("v{PROTOCOL}.sock"));
    // Only the holder of the lock gets here, so a socket that exists has no owner.
    if let Err(error) = fs::remove_file(&socket)
        && error.kind() != ErrorKind::NotFound
    {
        return Err(error);
    }
    let listener = UnixListener::bind(&socket)?;
    listener.set_nonblocking(true)?;
    let children = watch_children()?;
    unsafe { libc::setsid() };
    std::env::set_current_dir("/")?;
    println!("ready");
    io::stdout().flush()?;
    let null = OpenOptions::new()
        .read(true)
        .write(true)
        .open("/dev/null")?;
    for fd in 0..3 {
        check(unsafe { libc::dup2(null.as_raw_fd(), fd) })?;
    }
    let started = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    Host {
        name: format!("{:x}-{:x}", started.as_micros(), std::process::id()),
        uid: unsafe { libc::geteuid() },
        socket,
        listener,
        children,
        clients: BTreeMap::new(),
        terminals: BTreeMap::new(),
        next_client: 0,
        next_terminal: 1,
        unused_since: Instant::now(),
    }
    .serve()
}

fn private_directory(directory: &Path) -> io::Result<()> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)?;
    let found = fs::symlink_metadata(directory)?;
    if !found.is_dir() || found.uid() != unsafe { libc::geteuid() } || found.mode() & 0o077 != 0 {
        return Err(io::Error::other(format!(
            "{} must be a folder that only its user can enter",
            directory.display()
        )));
    }
    Ok(())
}

fn watch_children() -> io::Result<File> {
    let mut ends = [0; 2];
    check(unsafe { libc::pipe(ends.as_mut_ptr()) })?;
    for fd in ends {
        pty::nonblocking(fd)?;
        check(unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) })?;
    }
    CHILD_SIGNAL.store(ends[1], Ordering::Relaxed);
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = on_child as extern "C" fn(libc::c_int) as usize;
        action.sa_flags = libc::SA_RESTART | libc::SA_NOCLDSTOP;
        check(libc::sigaction(
            libc::SIGCHLD,
            &action,
            std::ptr::null_mut(),
        ))?;
        Ok(File::from_raw_fd(ends[0]))
    }
}

#[cfg(target_os = "macos")]
fn peer_uid(fd: RawFd) -> io::Result<libc::uid_t> {
    let (mut uid, mut gid) = (0, 0);
    check(unsafe { libc::getpeereid(fd, &mut uid, &mut gid) })?;
    Ok(uid)
}

#[cfg(not(target_os = "macos"))]
fn peer_uid(fd: RawFd) -> io::Result<libc::uid_t> {
    unsafe {
        let mut peer: libc::ucred = std::mem::zeroed();
        let mut size = size_of::<libc::ucred>() as libc::socklen_t;
        check(libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut peer).cast(),
            &mut size,
        ))?;
        Ok(peer.uid)
    }
}

struct Host {
    name: String,
    uid: libc::uid_t,
    socket: PathBuf,
    listener: UnixListener,
    children: File,
    clients: BTreeMap<u64, Client>,
    terminals: BTreeMap<u32, Terminal>,
    next_client: u64,
    next_terminal: u32,
    unused_since: Instant,
}

enum Source {
    Listener,
    Children,
    Client(u64),
    Terminal(u32),
}

impl Host {
    fn serve(mut self) -> io::Result<()> {
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let now = Instant::now();
            let Some((timeout, paused)) = self.tick(now) else {
                fs::remove_file(&self.socket)?;
                return Ok(());
            };
            let (sources, mut interests) = self.interests(&paused);
            match wait(&mut interests, timeout) {
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                result => result?,
            }
            for (source, ready) in sources.iter().zip(&interests) {
                match source {
                    Source::Listener if ready.read => self.accept(),
                    Source::Children if ready.read => {
                        while self.children.read(&mut buffer).is_ok_and(|count| count > 0) {}
                        for terminal in self.terminals.values_mut() {
                            terminal.reap();
                        }
                    }
                    Source::Client(id) if ready.read => self.receive(*id, &mut buffer),
                    Source::Terminal(id) => {
                        if let Some(terminal) = self.terminals.get_mut(id) {
                            if ready.write {
                                terminal.flush_input();
                            }
                            if ready.read {
                                terminal.read(&mut buffer);
                            }
                        }
                    }
                    _ => {}
                }
            }
            self.send();
        }
    }

    /// What is due now: the longest wait and the terminals that wait for a reader, or `None` when
    /// nobody needs this host any more.
    fn tick(&mut self, now: Instant) -> Option<(Option<Duration>, Vec<u32>)> {
        let mut next: Option<Instant> = None;
        let mut due = |at: Instant| next = Some(next.map_or(at, |next| next.min(at)));
        let mut paused = Vec::new();
        for (id, terminal) in &mut self.terminals {
            for client in self.clients.values_mut() {
                if let Some(reader) = client.readers.get_mut(id)
                    && reader.sent == terminal.output.end()
                {
                    reader.moved = now;
                }
            }
            let until = held_until(&self.clients, *id, terminal.output.end(), now);
            if let Some(until) = until {
                due(until);
                paused.push(*id);
            }
            if let Some(at) = terminal.tick(now, until.is_some()) {
                due(at);
            }
        }
        // A terminal that ends with its server has nobody left to tell.
        self.terminals.retain(|id, terminal| {
            terminal.keep.is_some()
                || terminal.ended().is_none()
                || self
                    .clients
                    .values()
                    .any(|client| client.readers.contains_key(id))
        });
        let used = self.clients.values().any(|client| client.greeted)
            || self.terminals.values().any(Terminal::is_running);
        if used {
            self.unused_since = now;
        } else {
            let linger = if self.terminals.is_empty() {
                LINGER
            } else {
                LINGER_FOR_EXIT
            };
            let end = self.unused_since + linger;
            if now >= end {
                return None;
            }
            due(end);
        }
        // `tick` can end a terminal whose readers have everything; they still have to hear of it.
        let timeout = next.map(|next| next.saturating_duration_since(now));
        Some((timeout, paused))
    }

    fn interests(&self, paused: &[u32]) -> (Vec<Source>, Vec<Interest>) {
        let mut sources = vec![Source::Listener, Source::Children];
        let mut interests: Vec<Interest> = [self.listener.as_raw_fd(), self.children.as_raw_fd()]
            .map(|fd| Interest {
                fd,
                read: true,
                write: false,
            })
            .into();
        for (id, client) in &self.clients {
            sources.push(Source::Client(*id));
            interests.push(Interest {
                fd: client.stream.as_raw_fd(),
                read: client.accepts_requests(),
                write: client.wants_write(&self.terminals),
            });
        }
        for (id, terminal) in &self.terminals {
            let read = terminal.is_open() && !paused.contains(id);
            let write = terminal.is_open() && terminal.has_input();
            if let Some(master) = terminal.master().filter(|_| read || write) {
                sources.push(Source::Terminal(*id));
                interests.push(Interest {
                    fd: master.as_raw_fd(),
                    read,
                    write,
                });
            }
        }
        (sources, interests)
    }

    fn accept(&mut self) {
        while let Ok((stream, _)) = self.listener.accept() {
            let fd = stream.as_raw_fd();
            if can_watch(fd)
                && peer_uid(fd).is_ok_and(|uid| uid == self.uid)
                && stream.set_nonblocking(true).is_ok()
            {
                self.clients.insert(self.next_client, Client::new(stream));
                self.next_client += 1;
            }
        }
    }

    fn receive(&mut self, id: u64, buffer: &mut [u8]) {
        let Some(mut client) = self.clients.remove(&id) else {
            return;
        };
        let frames = client
            .receive(buffer)
            .and_then(|()| client.next_frames())
            .and_then(|frames| {
                frames
                    .into_iter()
                    .try_for_each(|(kind, body)| self.handle(&mut client, kind, &body))
            });
        if frames.is_ok() {
            self.clients.insert(id, client);
        } else {
            let _ = client.send(&self.terminals);
            self.leave(&client);
        }
    }

    /// A terminal that nobody can adopt ends with the server that showed it.
    fn leave(&mut self, client: &Client) {
        for id in client.readers.keys() {
            let shown = self
                .clients
                .values()
                .any(|other| other.readers.contains_key(id));
            if let Some(terminal) = self.terminals.get_mut(id)
                && terminal.keep.is_none()
                && !shown
            {
                terminal.hang_up();
            }
        }
    }

    fn handle(&mut self, client: &mut Client, kind: u8, body: &[u8]) -> io::Result<()> {
        if kind == DATA && client.greeted {
            let (id, data) = body
                .split_first_chunk::<4>()
                .ok_or(ErrorKind::InvalidData)?;
            if let Some(terminal) = self.terminals.get_mut(&u32::from_le_bytes(*id)) {
                terminal.write(data);
            }
            return Ok(());
        }
        if kind != CONTROL {
            return Err(ErrorKind::InvalidData.into());
        }
        let request = serde_json::from_slice(body)?;
        if !client.greeted {
            if !matches!(request, Request::Hello { protocol } if protocol == PROTOCOL) {
                client.reply(&Reply::Refused { protocol: PROTOCOL });
                return Err(ErrorKind::Unsupported.into());
            }
            client.greeted = true;
            client.reply(&Reply::Welcome {
                protocol: PROTOCOL,
                host: &self.name,
                pid: std::process::id(),
            });
            return Ok(());
        }
        self.answer(client, request);
        Ok(())
    }

    fn answer(&mut self, client: &mut Client, request: Request) {
        match request {
            Request::Hello { .. } => {}
            Request::Spawn {
                request,
                command,
                args,
                env,
                cwd,
                cols,
                rows,
                keep,
            } => {
                let launch = Launch {
                    command: &command,
                    args: &args,
                    env: &env,
                    cwd: &cwd,
                    cols,
                    rows,
                };
                match pty::spawn(&launch) {
                    Ok(spawned) => {
                        let id = self.next_terminal;
                        self.next_terminal += 1;
                        let terminal = Terminal::new(spawned, cols, rows, keep, CAPACITY);
                        client.reply(&Reply::Spawned {
                            request,
                            id,
                            pid: terminal.pid,
                            device: &terminal.device,
                        });
                        client.attach(id, 0);
                        self.terminals.insert(id, terminal);
                    }
                    Err(error) => client.reply(&Reply::Failed {
                        request,
                        message: format!("{command}: {error}"),
                    }),
                }
            }
            Request::List { request } => {
                let terminals = self
                    .terminals
                    .iter()
                    .map(|(id, terminal)| Listed {
                        id: *id,
                        pid: terminal.pid,
                        device: &terminal.device,
                        cols: terminal.cols,
                        rows: terminal.rows,
                        keep: terminal.keep.as_deref(),
                        end: terminal.output.end(),
                    })
                    .collect();
                client.reply(&Reply::Terminals { request, terminals });
            }
            Request::Attach { request, id, from } => {
                let Some(terminal) = self.terminals.get(&id) else {
                    client.reply(&Reply::Failed {
                        request,
                        message: format!("no terminal {id}"),
                    });
                    return;
                };
                let output = &terminal.output;
                let kept = from.filter(|from| (output.start()..=output.end()).contains(from));
                let lost = kept.is_none() && from.is_some();
                let start = kept.unwrap_or(output.start());
                client.reply(&Reply::Attached {
                    request,
                    id,
                    from: start,
                    end: output.end(),
                    lost,
                    screen: if kept.is_none() {
                        output.screen()
                    } else {
                        None
                    },
                });
                client.attach(id, start);
            }
            Request::Detach { id } => {
                client.readers.remove(&id);
            }
            Request::Resize { id, cols, rows } => {
                if let Some(terminal) = self.terminals.get_mut(&id) {
                    terminal.resize(cols, rows);
                }
            }
            Request::Kill { id, signal } => {
                if let Some(terminal) = self.terminals.get(&id) {
                    terminal.kill(signal);
                }
            }
            Request::Saved { id, offset } => {
                let needed = self
                    .clients
                    .values()
                    .chain([&*client])
                    .filter_map(|client| Some(client.readers.get(&id)?.sent))
                    .min()
                    .unwrap_or(u64::MAX);
                if let Some(terminal) = self.terminals.get_mut(&id) {
                    terminal.output.save(offset, needed);
                }
            }
            Request::End => {
                for terminal in self.terminals.values_mut() {
                    terminal.keep = None;
                    terminal.hang_up();
                }
            }
            Request::Forget { id } => {
                client.readers.remove(&id);
                if self
                    .terminals
                    .get(&id)
                    .is_some_and(|terminal| terminal.ended().is_some())
                {
                    self.terminals.remove(&id);
                }
            }
        }
    }

    fn send(&mut self) {
        let failed: Vec<u64> = self
            .clients
            .iter_mut()
            .filter_map(|(id, client)| client.send(&self.terminals).err().map(|_| *id))
            .collect();
        for id in failed {
            if let Some(client) = self.clients.remove(&id) {
                self.leave(&client);
            }
        }
    }
}

/// Until when a terminal waits, if even its fastest reader has too much left to read.
fn held_until(clients: &BTreeMap<u64, Client>, id: u32, end: u64, now: Instant) -> Option<Instant> {
    clients
        .values()
        .filter_map(|client| client.readers.get(&id))
        .filter(|reader| now < reader.moved + STUCK)
        .map(|reader| (end.saturating_sub(reader.sent), reader.moved + STUCK))
        .min()
        .filter(|(left, _)| *left >= WINDOW)
        .map(|(_, until)| until)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixStream;

    #[test]
    fn a_caller_of_another_user_is_turned_away() {
        let directory = std::env::temp_dir().join(format!("fox-host-uid-{}", std::process::id()));
        private_directory(&directory).unwrap();
        let socket = directory.join("test.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        listener.set_nonblocking(true).unwrap();
        let own = unsafe { libc::geteuid() };
        let mut host = Host {
            name: String::new(),
            uid: own + 1,
            socket: socket.clone(),
            listener,
            children: File::open("/dev/null").unwrap(),
            clients: BTreeMap::new(),
            terminals: BTreeMap::new(),
            next_client: 0,
            next_terminal: 1,
            unused_since: Instant::now(),
        };
        let mut caller = UnixStream::connect(&socket).unwrap();
        host.accept();
        assert!(host.clients.is_empty());
        assert_eq!(caller.read(&mut [0; 8]).unwrap(), 0);

        host.uid = own;
        let _caller = UnixStream::connect(&socket).unwrap();
        host.accept();
        assert_eq!(host.clients.len(), 1);
        fs::remove_dir_all(&directory).unwrap();
    }
}
