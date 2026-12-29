use crate::client::Client;
use crate::output::CAPACITY;
use crate::peer;
use crate::protocol::{CONTROL, DATA, Kept, Listed, PROTOCOL, Reply, Request};
use crate::pty::{self, Launch, Launched, check, errno};
use crate::terminal::Terminal;
use crate::wait::{Interest, can_watch, wait};
use std::collections::BTreeMap;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, IntoRawFd};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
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
/// Callers that have not said who they are: how many, and for how long.
const MAX_STRANGERS: usize = 16;
const HELLO_WITHIN: Duration = Duration::from_secs(5);
/// Until a program has to be running. The server waits a little longer for the answer.
const LAUNCH_WITHIN: Duration = Duration::from_secs(8);
/// Lies in the host's folder when no server comes back. Every version of the host must obey it,
/// because the server speaks only to its own.
const END_NOTE: &str = "end-terminals";
const NOTE_CHECK: Duration = Duration::from_secs(1);
/// How long new callers wait when there is no descriptor left for them.
const ACCEPT_PAUSE: Duration = Duration::from_secs(1);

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

pub fn run(directory: &Path) -> io::Result<()> {
    peer::is_supported()?;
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
        note: directory.join(END_NOTE),
        socket,
        listener,
        children,
        clients: BTreeMap::new(),
        launches: BTreeMap::new(),
        terminals: BTreeMap::new(),
        next_client: 0,
        next_terminal: 1,
        unused_since: Instant::now(),
        accept_from: None,
        note_checked: Instant::now(),
        ending: false,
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
    let (read, write) = pty::pipe()?;
    pty::nonblocking(read.as_raw_fd())?;
    pty::nonblocking(write.as_raw_fd())?;
    CHILD_SIGNAL.store(write.into_raw_fd(), Ordering::Relaxed);
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = on_child as extern "C" fn(libc::c_int) as usize;
        action.sa_flags = libc::SA_RESTART | libc::SA_NOCLDSTOP;
        check(libc::sigaction(
            libc::SIGCHLD,
            &action,
            std::ptr::null_mut(),
        ))?;
    }
    Ok(read)
}

/// A terminal whose program does not run yet.
struct Starting {
    client: u64,
    request: u64,
    /// What to name when it fails.
    what: String,
    launched: Launched,
    cols: u16,
    rows: u16,
    keep: Option<Kept>,
    until: Instant,
    ended: Option<libc::c_int>,
}

impl Starting {
    /// The process is not reaped before `ended` is set, so the id is still its own.
    fn abandon(&self) {
        if self.ended.is_none() {
            unsafe { libc::kill(self.launched.pid, libc::SIGKILL) };
        }
    }
}

struct Host {
    name: String,
    note: PathBuf,
    socket: PathBuf,
    listener: UnixListener,
    children: File,
    /// At most one of them is a server that said hello.
    clients: BTreeMap<u64, Client>,
    launches: BTreeMap<u32, Starting>,
    terminals: BTreeMap<u32, Terminal>,
    next_client: u64,
    next_terminal: u32,
    unused_since: Instant,
    /// Set while there is no descriptor for a new caller.
    accept_from: Option<Instant>,
    note_checked: Instant,
    /// No server comes back.
    ending: bool,
}

enum Source {
    Listener,
    Children,
    Client(u64),
    Launch(u32),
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
            let timeout = if self.clients.values().any(Client::has_request) {
                Some(Duration::ZERO)
            } else {
                timeout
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
                        self.reap();
                    }
                    Source::Client(id) if ready.read => self.receive(*id, &mut buffer),
                    Source::Launch(id) if ready.read => self.launched(*id),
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
            for id in self.clients.keys().copied().collect::<Vec<_>>() {
                self.answer_waiting(id);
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
        if self.accept_from.is_some_and(|from| from <= now) {
            self.accept_from = None;
        }
        self.accept_from.into_iter().for_each(&mut due);
        self.clients.retain(|_, client| {
            let until = client.since + HELLO_WITHIN;
            if !client.greeted {
                due(until);
            }
            client.greeted || now < until
        });
        let served = self.clients.values().any(|client| client.greeted);
        if served {
            self.ending = false;
        } else if !self.ending {
            if now >= self.note_checked + NOTE_CHECK {
                self.note_checked = now;
                self.ending = self.note.exists();
            }
            if self.ending {
                for terminal in self.terminals.values_mut() {
                    terminal.keep = None;
                    terminal.hang_up();
                }
            } else {
                due(self.note_checked + NOTE_CHECK);
            }
        }
        for starting in self.launches.values() {
            due(starting.until);
        }
        let late = self
            .launches
            .iter()
            .filter(|(_, starting)| starting.until <= now);
        for id in late.map(|(id, _)| *id).collect::<Vec<_>>() {
            let error = io::Error::other("it did not start in time");
            self.fail_launch(id, &error);
        }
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
        if served || self.terminals.values().any(Terminal::is_running) {
            self.unused_since = now;
        } else {
            let linger = if self.ending {
                Duration::ZERO
            } else if self.terminals.is_empty() {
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
        let mut interests = vec![
            Interest {
                fd: self.listener.as_raw_fd(),
                read: self.accept_from.is_none(),
                write: false,
            },
            Interest {
                fd: self.children.as_raw_fd(),
                read: true,
                write: false,
            },
        ];
        for (id, client) in &self.clients {
            sources.push(Source::Client(*id));
            interests.push(Interest {
                fd: client.stream.as_raw_fd(),
                // The end of the connection must not overtake what came before it.
                read: client.accepts_requests() && !client.has_request(),
                write: client.wants_write(&self.terminals),
            });
        }
        for (id, starting) in &self.launches {
            sources.push(Source::Launch(*id));
            interests.push(Interest {
                fd: starting.launched.result.as_raw_fd(),
                read: true,
                write: false,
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
        loop {
            match self.listener.accept() {
                Ok((stream, _)) => self.admit(stream),
                Err(error) => match error.kind() {
                    ErrorKind::WouldBlock => return,
                    ErrorKind::Interrupted | ErrorKind::ConnectionAborted => {}
                    // The caller stays in the queue, so the listener would wake us at once.
                    _ => {
                        self.accept_from = Some(Instant::now() + ACCEPT_PAUSE);
                        return;
                    }
                },
            }
        }
    }

    fn admit(&mut self, stream: UnixStream) {
        let fd = stream.as_raw_fd();
        let Some(peer) = peer::admit(fd).filter(|_| can_watch(fd)) else {
            return;
        };
        if stream.set_nonblocking(true).is_err() {
            return;
        }
        // The oldest makes room, so that silent callers cannot keep the server out.
        let mut strangers = self.clients.iter().filter(|(_, client)| !client.greeted);
        if let Some((oldest, _)) = strangers.next()
            && strangers.count() + 1 >= MAX_STRANGERS
        {
            let oldest = *oldest;
            self.clients.remove(&oldest);
        }
        self.clients
            .insert(self.next_client, Client::new(stream, peer));
        self.next_client += 1;
    }

    fn receive(&mut self, id: u64, buffer: &mut [u8]) {
        if let Some(client) = self.clients.get_mut(&id)
            && client.receive(buffer).is_err()
            && let Some(client) = self.clients.remove(&id)
        {
            self.leave(id, &client);
        }
    }

    /// Answers what the client has asked, as long as it takes the answers.
    fn answer_waiting(&mut self, id: u64) {
        let Some(mut client) = self.clients.remove(&id) else {
            return;
        };
        let answered = loop {
            match client.next_request() {
                Ok(Some((kind, body))) => {
                    if let Err(error) = self.handle(id, &mut client, kind, &body) {
                        break Err(error);
                    }
                }
                Ok(None) => break Ok(()),
                Err(error) => break Err(error),
            }
        };
        if answered.is_ok() {
            self.clients.insert(id, client);
        } else {
            let _ = client.send(&self.terminals);
            self.leave(id, &client);
        }
    }

    fn reap(&mut self) {
        let mut status = 0;
        loop {
            let pid = unsafe { libc::waitpid(-1, &mut status, libc::WNOHANG) };
            if pid <= 0 {
                return;
            }
            let mut running = self.terminals.values_mut();
            if let Some(terminal) =
                running.find(|terminal| terminal.pid == pid && terminal.is_running())
            {
                terminal.finish(status);
            }
            let mut launches = self.launches.values_mut();
            if let Some(starting) = launches.find(|starting| starting.launched.pid == pid) {
                starting.ended = Some(status);
            }
        }
    }

    fn launched(&mut self, id: u32) {
        let outcome = self
            .launches
            .get_mut(&id)
            .and_then(|starting| starting.launched.outcome());
        match outcome {
            None => {}
            Some(Err(error)) => self.fail_launch(id, &error),
            Some(Ok(())) => {
                let Some(starting) = self.launches.remove(&id) else {
                    return;
                };
                let (cols, rows) = (starting.cols, starting.rows);
                let mut terminal =
                    Terminal::new(starting.launched, cols, rows, starting.keep, CAPACITY);
                if let Some(status) = starting.ended {
                    terminal.finish(status);
                }
                if let Some(client) = self.clients.get_mut(&starting.client) {
                    client.reply(&Reply::Spawned {
                        request: starting.request,
                        id,
                        pid: terminal.pid,
                        device: &terminal.device,
                    });
                    client.attach(id, 0);
                }
                self.terminals.insert(id, terminal);
            }
        }
    }

    fn fail_launch(&mut self, id: u32, error: &io::Error) {
        let Some(starting) = self.launches.remove(&id) else {
            return;
        };
        starting.abandon();
        if let Some(client) = self.clients.get_mut(&starting.client) {
            client.reply(&Reply::Failed {
                request: starting.request,
                message: format!("{}: {error}", starting.what),
            });
        }
    }

    /// A terminal that nobody can adopt ends with the server that showed it.
    fn leave(&mut self, id: u64, client: &Client) {
        self.launches.retain(|_, starting| {
            let stays = starting.client != id;
            if !stays {
                starting.abandon();
            }
            stays
        });
        for id in client.readers.keys() {
            if let Some(terminal) = self.terminals.get_mut(id)
                && terminal.keep.is_none()
            {
                terminal.hang_up();
            }
        }
    }

    fn handle(&mut self, id: u64, client: &mut Client, kind: u8, body: &[u8]) -> io::Result<()> {
        if kind == DATA && client.greeted {
            let (id, data) = body
                .split_first_chunk::<4>()
                .ok_or(ErrorKind::InvalidData)?;
            let id = u32::from_le_bytes(*id);
            if client.readers.contains_key(&id)
                && let Some(terminal) = self.terminals.get_mut(&id)
            {
                terminal.write(data);
            }
            return Ok(());
        }
        if kind != CONTROL {
            return Err(ErrorKind::InvalidData.into());
        }
        let request = serde_json::from_slice(body)?;
        if !client.greeted {
            let speaks = matches!(request, Request::Hello { protocol } if protocol == PROTOCOL);
            // `client` is not among them while it is answered.
            let busy = self.clients.values().any(|other| other.greeted);
            if !speaks || busy {
                client.reply(&Reply::Refused {
                    protocol: PROTOCOL,
                    busy,
                });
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
        if matches!(request, Request::Bye) {
            return Err(ErrorKind::ConnectionAborted.into());
        }
        self.answer(id, client, request);
        Ok(())
    }

    fn answer(&mut self, from: u64, client: &mut Client, request: Request) {
        match request {
            Request::Hello { .. } | Request::Bye => {}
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
                let what = format!("{command} in {cwd}");
                match pty::launch(&launch) {
                    Ok(launched) => {
                        let starting = Starting {
                            client: from,
                            request,
                            what,
                            launched,
                            cols,
                            rows,
                            keep,
                            until: Instant::now() + LAUNCH_WITHIN,
                            ended: None,
                        };
                        self.launches.insert(self.next_terminal, starting);
                        self.next_terminal += 1;
                    }
                    Err(error) => client.reply(&Reply::Failed {
                        request,
                        message: format!("{what}: {error}"),
                    }),
                }
            }
            Request::List { request } => {
                let terminals = self
                    .terminals
                    .iter()
                    .filter_map(|(id, terminal)| {
                        Some(Listed {
                            id: *id,
                            label: &terminal.keep.as_ref()?.label,
                            cols: terminal.cols,
                            rows: terminal.rows,
                            end: terminal.output.end(),
                        })
                    })
                    .collect();
                client.reply(&Reply::Terminals { request, terminals });
            }
            Request::Attach {
                request,
                id,
                key,
                from,
            } => {
                let Some((terminal, _)) = self.kept(id, &key) else {
                    client.reply(&no_terminal(request, id));
                    return;
                };
                let output = &terminal.output;
                let known = from.filter(|from| (output.start()..=output.end()).contains(from));
                let start = known.unwrap_or(output.start());
                client.reply(&Reply::Attached {
                    request,
                    id,
                    pid: terminal.pid,
                    device: &terminal.device,
                    from: start,
                    end: output.end(),
                    lost: known.is_none() && from.is_some(),
                    screen: if known.is_none() {
                        output.screen()
                    } else {
                        None
                    },
                });
                client.attach(id, start);
            }
            Request::Keep { request, id, key } => match self.kept(id, &key) {
                Some((_, Kept { text, .. })) => client.reply(&Reply::Kept { request, text }),
                None => client.reply(&no_terminal(request, id)),
            },
            Request::Detach { id } => {
                client.readers.remove(&id);
            }
            Request::Discard { id } => {
                if let Some(terminal) = self.terminals.get_mut(&id) {
                    terminal.keep = None;
                    terminal.hang_up();
                }
            }
            // The rest is only for a terminal that this server opened or has the key of.
            Request::Resize { id, .. }
            | Request::Kill { id, .. }
            | Request::Saved { id, .. }
            | Request::Forget { id }
                if !client.readers.contains_key(&id) => {}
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
                if let (Some(terminal), Some(reader)) =
                    (self.terminals.get_mut(&id), client.readers.get(&id))
                {
                    terminal.output.save(offset, reader.sent);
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

    fn kept(&self, id: u32, key: &str) -> Option<(&Terminal, &Kept)> {
        let terminal = self.terminals.get(&id)?;
        let kept = terminal.keep.as_ref().filter(|kept| kept.key == key)?;
        Some((terminal, kept))
    }

    fn send(&mut self) {
        let failed: Vec<u64> = self
            .clients
            .iter_mut()
            .filter_map(|(id, client)| client.send(&self.terminals).err().map(|_| *id))
            .collect();
        for id in failed {
            if let Some(client) = self.clients.remove(&id) {
                self.leave(id, &client);
            }
        }
    }
}

fn no_terminal(request: u64, id: u32) -> Reply<'static> {
    Reply::Failed {
        request,
        message: format!("no terminal {id} for this key"),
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
