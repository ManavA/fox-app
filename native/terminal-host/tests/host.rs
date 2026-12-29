use serde_json::{Value, json};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(20);
const KEY: &str = "secret";

struct Host {
    directory: PathBuf,
    process: Child,
    said: String,
}

impl Host {
    fn start() -> Self {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let name = format!(
            "fox-host-{}-{}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::Relaxed)
        );
        let directory = std::env::temp_dir().join(name);
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        Self::start_in(directory)
    }

    fn start_in(directory: PathBuf) -> Self {
        Self::start_with(directory, |_| {})
    }

    fn start_with(directory: PathBuf, prepare: impl FnOnce(&mut Command)) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_fox-terminal-host"));
        command
            .arg(&directory)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare(&mut command);
        let mut process = command.spawn().unwrap();
        let mut said = String::new();
        // Not to the end: on macOS a host that starts at the same time can hold this pipe open too.
        let mut stdout = BufReader::new(process.stdout.take().unwrap());
        stdout.read_line(&mut said).unwrap();
        if said.is_empty() {
            let mut stderr = process.stderr.take().unwrap();
            stderr.read_to_string(&mut said).unwrap();
        }
        Self {
            directory,
            process,
            said,
        }
    }

    /// Connects as a server does: the one before it can need a moment to be gone.
    fn connect(&self) -> Client {
        let end = Instant::now() + WAIT;
        loop {
            let mut client = self.connect_raw();
            client.request(json!({"type": "hello", "protocol": 1}));
            let reply = client.control();
            if reply["type"] == "welcome" {
                return client;
            }
            assert!(reply["busy"] == true && Instant::now() < end, "{reply}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn connect_raw(&self) -> Client {
        let stream = UnixStream::connect(self.directory.join("v1.sock"))
            .unwrap_or_else(|error| panic!("{error}; the host said {:?}", self.said));
        stream.set_read_timeout(Some(WAIT)).unwrap();
        Client {
            stream,
            pending: VecDeque::new(),
        }
    }

    /// KiB that the host alone occupies.
    #[cfg(target_os = "linux")]
    fn memory(&self) -> u64 {
        let status = fs::read_to_string(format!("/proc/{}/status", self.process.id())).unwrap();
        let line = status
            .lines()
            .find(|line| line.starts_with("VmRSS"))
            .unwrap();
        line.split_whitespace().nth(1).unwrap().parse().unwrap()
    }

    /// KiB that the host alone occupies, as Activity Monitor counts it.
    #[cfg(target_os = "macos")]
    fn memory(&self) -> u64 {
        unsafe {
            let mut usage: libc::rusage_info_v4 = std::mem::zeroed();
            let result = libc::proc_pid_rusage(
                self.process.id() as i32,
                libc::RUSAGE_INFO_V4,
                (&raw mut usage).cast(),
            );
            assert_eq!(result, 0);
            usage.ri_phys_footprint / 1024
        }
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
        let _ = fs::remove_dir_all(&self.directory);
    }
}

enum Frame {
    Control(Value),
    Output { id: u32, offset: u64, data: Vec<u8> },
}

struct Client {
    stream: UnixStream,
    pending: VecDeque<Frame>,
}

impl Client {
    fn send(&mut self, kind: u8, body: &[u8]) {
        let mut frame = (body.len() as u32).to_le_bytes().to_vec();
        frame.push(kind);
        frame.extend_from_slice(body);
        self.stream.write_all(&frame).unwrap();
    }

    fn request(&mut self, request: Value) {
        self.send(0, request.to_string().as_bytes());
    }

    fn input(&mut self, id: u32, data: &[u8]) {
        self.send(1, &[&id.to_le_bytes(), data].concat());
    }

    fn read_frame(&mut self) -> std::io::Result<Frame> {
        let mut header = [0; 5];
        self.stream.read_exact(&mut header)?;
        let mut body = vec![0; u32::from_le_bytes(header[..4].try_into().unwrap()) as usize];
        self.stream.read_exact(&mut body)?;
        Ok(if header[4] == 0 {
            Frame::Control(serde_json::from_slice(&body).unwrap())
        } else {
            Frame::Output {
                id: u32::from_le_bytes(body[..4].try_into().unwrap()),
                offset: u64::from_le_bytes(body[4..12].try_into().unwrap()),
                data: body[12..].to_vec(),
            }
        })
    }

    fn next(&mut self) -> Frame {
        match self.pending.pop_front() {
            Some(frame) => frame,
            None => self.read_frame().unwrap(),
        }
    }

    /// The next control message; output before it stays for later.
    fn control(&mut self) -> Value {
        let mut skipped = VecDeque::new();
        loop {
            match self.next() {
                Frame::Control(value) => {
                    skipped.append(&mut self.pending);
                    self.pending = skipped;
                    return value;
                }
                output => skipped.push_back(output),
            }
        }
    }

    /// `keep` is the text for the next server; the key is always the same.
    fn spawn(&mut self, script: &str, keep: Option<&str>) -> u32 {
        let keep = keep.map(|text| json!({"label": "a name", "key": KEY, "text": text}));
        self.request(json!({
            "type": "spawn", "request": 1, "command": "/bin/sh", "args": ["-c", script],
            "env": {"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"}, "cwd": "/",
            "cols": 80, "rows": 24, "keep": keep,
        }));
        let reply = self.control();
        assert_eq!(reply["type"], "spawned", "{reply}");
        reply["id"].as_u64().unwrap() as u32
    }

    fn attach(&mut self, id: u32, from: Option<u64>) -> Value {
        self.request(json!({"type": "attach", "request": 2, "id": id, "key": KEY, "from": from}));
        self.control()
    }

    /// Output of `id` from offset `at`, checked to be without a gap, until `done` or the exit.
    fn read(&mut self, id: u32, mut at: u64, done: impl Fn(&[u8]) -> bool) -> (Vec<u8>, Value) {
        let mut all = Vec::new();
        while !done(&all) {
            match self.next() {
                Frame::Output {
                    id: from,
                    offset,
                    data,
                } if from == id => {
                    assert_eq!(offset, at);
                    at += data.len() as u64;
                    all.extend(data);
                }
                Frame::Control(value) if value["type"] == "exited" && value["id"] == id => {
                    return (all, value);
                }
                Frame::Control(value) => panic!("unexpected {value}"),
                Frame::Output { .. } => {}
            }
        }
        (all, Value::Null)
    }

    fn read_until(&mut self, id: u32, at: u64, text: &str) -> Vec<u8> {
        let (all, exit) = self.read(id, at, |all| contains(all, text));
        assert_eq!(exit, Value::Null, "{}", String::from_utf8_lossy(&all));
        all
    }

    fn read_all(&mut self, id: u32, at: u64) -> (Vec<u8>, Value) {
        self.read(id, at, |_| false)
    }

    /// Goes as a server does that stops.
    fn leave(mut self) {
        self.request(json!({"type": "bye"}));
        while self.read_frame().is_ok() {}
    }

    fn closed(&mut self) -> bool {
        matches!(self.read_frame(), Err(error)
            if matches!(error.kind(), ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset))
    }
}

fn contains(all: &[u8], text: &str) -> bool {
    all.windows(text.len()).any(|part| part == text.as_bytes())
}

fn eventually(what: &str, check: impl Fn() -> bool) {
    let end = Instant::now() + WAIT;
    while !check() {
        assert!(Instant::now() < end, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn is_alive(pid: u64) -> bool {
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

/// Lines `1..=count`. Programs print them with `stty -opost`: macOS itself repeats a carriage return
/// now and then when it adds them to a flood.
fn lines(count: u32) -> Vec<u8> {
    (1..=count)
        .flat_map(|n| format!("{n}\n").into_bytes())
        .collect()
}

/// Compares the ends of both, and says where they part instead of printing megabytes.
fn assert_ends_with(whole: &[u8], end: &[u8]) {
    let from = whole.len().saturating_sub(end.len());
    let end = &end[end.len() - (whole.len() - from)..];
    if let Some(at) = whole[from..].iter().zip(end).rposition(|(a, b)| a != b) {
        let near = |bytes: &[u8]| {
            String::from_utf8_lossy(&bytes[at.saturating_sub(40)..bytes.len().min(at + 40)])
                .into_owned()
        };
        panic!(
            "byte {at}: {:?} is not {:?}",
            near(&whole[from..]),
            near(end)
        );
    }
}

#[test]
fn reports_exit_codes_and_signals_after_the_last_output() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("printf last; exit 7", None);
    let (output, exit) = client.read_all(id, 0);
    assert_eq!(output, b"last");
    assert_eq!((&exit["code"], &exit["signal"]), (&json!(7), &json!(0)));

    let id = client.spawn("echo up; exec sleep 100", None);
    client.read_until(id, 0, "up");
    client.request(json!({"type": "kill", "id": id, "signal": libc::SIGTERM}));
    let (_, exit) = client.read_all(id, 4);
    assert_eq!((&exit["code"], &exit["signal"]), (&json!(0), &json!(15)));
}

#[test]
fn a_command_that_cannot_start_is_a_failure() {
    let host = Host::start();
    let mut client = host.connect();
    client.request(json!({
        "type": "spawn", "request": 9, "command": "/no/such/shell", "args": [], "env": {},
        "cwd": "/", "cols": 80, "rows": 24, "keep": null,
    }));
    let reply = client.control();
    assert_eq!(
        (&reply["type"], &reply["request"]),
        (&json!("failed"), &json!(9))
    );
}

#[test]
fn a_background_job_does_not_hold_the_exit_back() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("trap '' HUP; sleep 30 & echo done", None);
    let started = Instant::now();
    let (output, _) = client.read_all(id, 0);
    assert_eq!(output, b"done\r\n");
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn the_program_sees_its_terminal_and_a_resize() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn(
        "trap 'stty size; exit' WINCH; stty size; tty; while :; do sleep 0.05; done",
        None,
    );
    let first = client.read_until(id, 0, "/dev/");
    assert!(contains(&first, "24 80"));
    client.request(json!({"type": "resize", "id": id, "cols": 132, "rows": 43}));
    let (rest, _) = client.read_all(id, first.len() as u64);
    assert!(contains(&rest, "43 132"));
}

#[test]
fn passes_split_characters_and_raw_bytes_through() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("stty raw -echo; echo ready; exec cat", None);
    let start = client.read_until(id, 0, "ready\n").len() as u64;
    for byte in "🦊é".as_bytes() {
        client.input(id, &[*byte]);
    }
    client.input(id, &[0xff, 0x00, b'.']);
    let (echo, _) = client.read(id, start, |all| all.ends_with(b"."));
    assert_eq!(echo, ["🦊é".as_bytes(), &[0xff, 0x00, b'.']].concat());
}

#[test]
fn a_large_burst_and_large_input_arrive_whole() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("stty -opost; seq -f %.0f 1 1000000 | cat", None);
    let (output, _) = client.read_all(id, 0);
    assert_ends_with(&output, &lines(1_000_000));
    assert_eq!(output.len(), lines(1_000_000).len());

    let id = client.spawn("stty raw -echo; echo ready; head -c 2000000 | cksum", None);
    let start = client.read_until(id, 0, "ready\n").len() as u64;
    client.input(id, &vec![b'x'; 2_000_000]);
    let (output, _) = client.read_all(id, start);
    assert!(contains(&output, " 2000000"));
}

#[test]
fn the_only_reader_slows_the_program_down_instead_of_losing_output() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("stty -opost; seq -f %.0f 1 3000000 | cat", None);
    std::thread::sleep(Duration::from_secs(1));
    let (output, _) = client.read_all(id, 0);
    assert_ends_with(&output, &lines(3_000_000));
    assert_eq!(output.len(), lines(3_000_000).len());
}

#[test]
fn memory_stays_bounded_while_a_server_reads_and_saves() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn(
        "yes 0123456789012345678901234567890123456789 | head -c 100000000",
        Some("kept"),
    );
    let (mut end, mut saved, mut most) = (0, 0, 0);
    loop {
        match client.next() {
            Frame::Output { offset, data, .. } => {
                end = offset + data.len() as u64;
                if end > saved + 6 * 1024 * 1024 {
                    saved = end;
                    client.request(json!({"type": "saved", "id": id, "offset": saved}));
                    most = most.max(host.memory());
                }
            }
            Frame::Control(value) => {
                assert_eq!(value["type"], "exited");
                break;
            }
        }
    }
    assert!(end > 100_000_000);
    assert!(most < 16 * 1024, "{most} KiB");
    client.request(json!({"type": "saved", "id": id, "offset": end}));
    eventually("saved output is given back", || host.memory() < 6 * 1024);
}

#[test]
fn a_reader_that_never_reads_stops_the_program_only_for_a_while() {
    let host = Host::start();
    let mut stuck = host.connect();
    let marker = host.directory.join("done");
    stuck.spawn(
        &format!(
            "stty -opost; seq -f %.0f 1 2000000 | cat; touch {}",
            marker.display()
        ),
        Some("kept"),
    );
    eventually("the program finished", || marker.exists());
}

#[test]
fn a_new_server_continues_at_its_offset() {
    let host = Host::start();
    let mut first = host.connect();
    let id = first.spawn(
        "echo one; read go; echo two; read go; exit 3",
        Some("state of the server"),
    );
    let seen = first.read_until(id, 0, "one\r\n").len() as u64;
    drop(first);

    let mut second = host.connect();
    second.request(json!({"type": "list", "request": 4}));
    let listed = second.control();
    assert_eq!(
        listed["terminals"],
        json!([{"id": id, "label": "a name", "cols": 80, "rows": 24, "end": seen}])
    );
    for request in ["attach", "keep"] {
        second.request(json!({"type": request, "request": 5, "id": id, "key": "other", "from": 0}));
        assert_eq!(second.control()["type"], "failed");
    }
    // Without the key it neither types nor ends anything.
    second.input(id, b"\n");
    second.request(json!({"type": "kill", "id": id, "signal": libc::SIGKILL}));
    second.request(json!({"type": "keep", "request": 6, "id": id, "key": KEY}));
    assert_eq!(second.control()["text"], "state of the server");
    let attached = second.attach(id, Some(seen));
    assert_eq!(
        (&attached["from"], &attached["lost"]),
        (&json!(seen), &json!(false))
    );
    second.input(id, b"\n");
    let more = second.read_until(id, seen, "two\r\n");
    assert_eq!(more, b"\r\ntwo\r\n");
    drop(second);

    // It ends while nobody is there, and the next server still learns how.
    let mut third = host.connect();
    third.attach(id, Some(0));
    third.input(id, b"\n");
    third.leave();
    std::thread::sleep(Duration::from_millis(500));
    let mut fourth = host.connect();
    fourth.attach(id, Some(0));
    let (all, exit) = fourth.read_all(id, 0);
    assert_eq!(all, b"one\r\n\r\ntwo\r\n\r\n");
    assert_eq!(exit["code"], 3);
    fourth.request(json!({"type": "forget", "id": id}));
    fourth.request(json!({"type": "list", "request": 5}));
    assert_eq!(fourth.control()["terminals"], json!([]));
}

#[test]
fn terminals_end_when_no_server_comes_back() {
    let mut host = Host::start();
    let mut client = host.connect();
    let pids: Vec<u64> = ["exec sleep 100", "trap '' HUP; while :; do sleep 0.1; done"]
        .map(|script| {
            let id = client.spawn(script, Some("kept"));
            client.attach(id, None)["pid"].as_u64().unwrap()
        })
        .into();
    fs::write(host.directory.join("end-terminals"), "").unwrap();
    std::thread::sleep(Duration::from_secs(2));
    assert!(
        pids.iter().all(|pid| is_alive(*pid)),
        "a server is connected"
    );
    drop(client);
    eventually("both programs ended", || {
        !pids.iter().any(|pid| is_alive(*pid))
    });
    let end = Instant::now() + Duration::from_secs(2);
    while host.process.try_wait().unwrap().is_none() {
        assert!(Instant::now() < end, "the host stays");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_terminal_that_the_server_has_no_record_of_ends() {
    let host = Host::start();
    let mut first = host.connect();
    let id = first.spawn("exec sleep 100", Some("kept"));
    let pid = first.attach(id, None)["pid"].as_u64().unwrap();
    drop(first);
    let mut second = host.connect();
    second.request(json!({"type": "discard", "id": id}));
    eventually("the program ended", || !is_alive(pid));
}

#[test]
fn serves_one_server_at_a_time() {
    let host = Host::start();
    let first = host.connect();
    let mut second = host.connect_raw();
    second.request(json!({"type": "hello", "protocol": 1}));
    let reply = second.control();
    assert_eq!(
        (&reply["type"], &reply["busy"]),
        (&json!("refused"), &json!(true))
    );
    assert!(second.closed());
    drop(first);
    host.connect();
}

#[test]
fn a_program_runs_on_without_a_server_and_says_what_was_lost() {
    let host = Host::start();
    let mut first = host.connect();
    let marker = host.directory.join("done");
    let script = format!(
        "read go; stty -opost; seq -f %.0f 1 3000000 | cat; touch {}; exec sleep 100",
        marker.display()
    );
    let id = first.spawn(&script, Some("kept"));
    first.input(id, b"\n");
    first.read_until(id, 0, "10\n");
    drop(first);
    eventually("the program finished", || marker.exists());

    let mut second = host.connect();
    let attached = second.attach(id, Some(10));
    assert_eq!(attached["lost"], true);
    let (from, end) = (
        attached["from"].as_u64().unwrap(),
        attached["end"].as_u64().unwrap(),
    );
    assert_eq!(end - from, 8 * 1024 * 1024);
    if cfg!(feature = "screen") {
        assert!(attached["screen"].as_str().unwrap().contains("\r\n"));
    }
    let (rest, _) = second.read(id, from, |all| all.len() as u64 == end - from);
    assert_ends_with(&lines(3_000_000), &rest);

    second.request(json!({"type": "saved", "id": id, "offset": end}));
    eventually("saved output is given back", || host.memory() < 6 * 1024);
}

#[test]
fn a_terminal_without_state_ends_with_its_server() {
    let host = Host::start();
    let mut client = host.connect();
    client.request(json!({
        "type": "spawn", "request": 1, "command": "/bin/sh",
        "args": ["-c", "trap '' HUP; echo up; while :; do sleep 0.1; done"],
        "env": {"PATH": "/usr/bin:/bin"}, "cwd": "/", "cols": 80, "rows": 24, "keep": null,
    }));
    let reply = client.control();
    client.read_until(reply["id"].as_u64().unwrap() as u32, 0, "up");
    let pid = reply["pid"].as_u64().unwrap();
    assert!(is_alive(pid));
    drop(client);
    eventually("the shell is gone", || !is_alive(pid));
}

#[test]
fn a_server_killed_with_sigkill_leaves_its_terminal_running() {
    let host = Host::start();
    let socket = host.directory.join("v1.sock");
    let helper = std::env::current_exe().unwrap();
    let mut server = Command::new(helper)
        .args(["--ignored", "--exact", "server_for_sigkill", "--nocapture"])
        .env("FOX_TEST_SOCKET", &socket)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = server.stdout.take().unwrap();
    let mut seen = String::new();
    while !seen.contains("read enough") {
        let mut byte = [0];
        assert_eq!(stdout.read(&mut byte).unwrap(), 1);
        seen.push(byte[0] as char);
    }
    server.kill().unwrap();
    server.wait().unwrap();

    let mut next = host.connect();
    let attached = next.attach(1, Some(0));
    assert_eq!(attached["type"], "attached");
    let output = next.read_until(1, 0, "40\n");
    assert_eq!(output, lines(40));
}

#[test]
#[ignore = "the process that a_server_killed_with_sigkill_leaves_its_terminal_running kills"]
fn server_for_sigkill() {
    let stream = UnixStream::connect(std::env::var("FOX_TEST_SOCKET").unwrap()).unwrap();
    let mut client = Client {
        stream,
        pending: VecDeque::new(),
    };
    client.request(json!({"type": "hello", "protocol": 1}));
    client.control();
    let id = client.spawn(
        "stty -opost; for n in $(seq 1 40); do echo $n; sleep 0.02; done; exec sleep 100",
        Some("kept"),
    );
    client.read_until(id, 0, "5\n");
    println!("read enough");
    client.stream.set_read_timeout(None).unwrap();
    loop {
        client.next();
    }
}

#[test]
fn refuses_another_protocol() {
    let host = Host::start();
    let mut client = host.connect_raw();
    client.request(json!({"type": "hello", "protocol": 2}));
    let reply = client.control();
    assert_eq!(
        (&reply["type"], &reply["protocol"]),
        (&json!("refused"), &json!(1))
    );
    assert!(client.closed());

    let mut client = host.connect_raw();
    client.request(json!({"type": "list", "request": 1}));
    assert_eq!(client.control()["type"], "refused");
    assert!(client.closed());
}

#[test]
fn only_one_host_runs_and_a_stale_socket_is_replaced() {
    let host = Host::start();
    assert_eq!(host.said, "ready\n");
    let directory = host.directory.clone();
    let second = Command::new(env!("CARGO_BIN_EXE_fox-terminal-host"))
        .arg(&directory)
        .output()
        .unwrap();
    assert!(second.status.success());
    assert_eq!(second.stdout, b"running\n");
    host.connect();

    let stale = Host::start_in(new_directory("stale"));
    let socket = stale.directory.join("v1.sock");
    unsafe { libc::kill(stale.process.id() as i32, libc::SIGKILL) };
    eventually("the socket is stale", || {
        UnixStream::connect(&socket).is_err()
    });
    assert!(socket.exists());
    let fresh = Command::new(env!("CARGO_BIN_EXE_fox-terminal-host"))
        .arg(&stale.directory)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut fresh = Host {
        directory: stale.directory.clone(),
        process: fresh,
        said: String::new(),
    };
    let mut stdout = fresh.process.stdout.take().unwrap();
    stdout.read_to_string(&mut fresh.said).unwrap();
    assert_eq!(fresh.said, "ready\n");
    fresh.connect();
}

#[test]
fn refuses_a_folder_that_others_can_enter() {
    let directory = new_directory("open");
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o755)).unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_fox-terminal-host"))
        .arg(&directory)
        .output()
        .unwrap();
    fs::remove_dir_all(&directory).unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("only its user"));
}

#[test]
fn ends_by_itself_and_not_before() {
    let mut host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("read go", Some("kept"));
    drop(client);
    std::thread::sleep(Duration::from_secs(12));
    assert!(host.process.try_wait().unwrap().is_none());

    let mut client = host.connect();
    client.attach(id, Some(0));
    client.input(id, b"\n");
    client.read_all(id, 0);
    client.request(json!({"type": "forget", "id": id}));
    client.leave();
    let end = Instant::now() + WAIT;
    while host.process.try_wait().unwrap().is_none() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!host.directory.join("v1.sock").exists());
}

fn new_directory(name: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!("fox-host-{}-{name}", std::process::id()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&directory)
        .unwrap();
    directory
}

#[test]
fn a_long_path_is_an_error_and_not_a_hang() {
    let directory = new_directory(&"x".repeat(120));
    assert!(UnixListener::bind(Path::new(&directory).join("v1.sock")).is_err());
    let result = Command::new(env!("CARGO_BIN_EXE_fox-terminal-host"))
        .arg(&directory)
        .output()
        .unwrap();
    fs::remove_dir_all(&directory).unwrap();
    assert!(!result.status.success());
}

/// Runs `caller` of this file as another process, behind `wrapper`, and returns what it saw.
fn call_from(host: &Host, wrapper: &[&str], caller: &str) -> String {
    let helper = std::env::current_exe().unwrap();
    let mut command = match wrapper {
        [] => Command::new(&helper),
        [program, args @ ..] => {
            let mut command = Command::new(program);
            command.args(args).arg(&helper);
            command
        }
    };
    let output = command
        .args(["--ignored", "--exact", caller, "--nocapture"])
        .env("FOX_TEST_SOCKET", host.directory.join("v1.sock"))
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
#[ignore = "a caller that call_from starts"]
fn caller_that_says_hello() {
    let mut stream = UnixStream::connect(std::env::var("FOX_TEST_SOCKET").unwrap()).unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    let hello = br#"{"type":"hello","protocol":1}"#;
    let mut frame = (hello.len() as u32).to_le_bytes().to_vec();
    frame.push(0);
    frame.extend_from_slice(hello);
    let _ = stream.write_all(&frame);
    let mut answer = [0; 512];
    let count = stream.read(&mut answer).unwrap_or(0);
    println!("answer <{}>", String::from_utf8_lossy(&answer[..count]));
}

#[test]
fn a_caller_in_a_sandbox_gets_no_answer() {
    #[cfg(target_os = "macos")]
    let sandboxes: [&[&str]; 1] = [&["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"]];
    #[cfg(not(target_os = "macos"))]
    let sandboxes: [&[&str]; 3] = [
        &["unshare", "--user", "--map-current-user"],
        &["unshare", "--user", "--map-current-user", "--pid", "--fork"],
        &["setpriv", "--no-new-privs"],
    ];
    let host = Host::start();
    assert!(call_from(&host, &[], "caller_that_says_hello").contains("welcome"));
    for sandbox in sandboxes {
        // Some systems do not let a user make namespaces.
        let mut probe = Command::new(sandbox[0]);
        if !probe
            .args(&sandbox[1..])
            .arg("true")
            .status()
            .unwrap()
            .success()
        {
            eprintln!("skipped: {sandbox:?}");
            continue;
        }
        let seen = call_from(&host, sandbox, "caller_that_says_hello");
        assert!(seen.contains("answer <>"), "{sandbox:?}: {seen}");
    }
}

#[test]
fn a_program_that_is_slow_to_start_holds_up_nobody() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("stty raw -echo; echo ready; exec cat", None);
    let at = client.read_until(id, 0, "ready\n").len() as u64;
    // Each folder of PATH costs a walk through tens of thousands of folders.
    let folder = host.directory.join("d");
    fs::create_dir(&folder).unwrap();
    std::os::unix::fs::symlink("d/../".repeat(100), host.directory.join("s")).unwrap();
    let entry = format!("{}{}", host.directory.display(), "/s".repeat(30));
    client.request(json!({
        "type": "spawn", "request": 7, "command": "no-such-program", "args": [],
        "env": {"PATH": vec![entry; 40_000].join(":")}, "cwd": "/",
        "cols": 80, "rows": 24, "keep": null,
    }));
    let started = Instant::now();
    client.input(id, b".");
    match client.next() {
        Frame::Output { offset, data, .. } => assert_eq!((offset, &data[..]), (at, &b"."[..])),
        Frame::Control(value) => panic!("waited {:?} for {value}", started.elapsed()),
    }
    assert!(started.elapsed() < Duration::from_millis(500));
    assert_eq!(client.control()["type"], "failed");
    assert!(
        started.elapsed() > Duration::from_millis(1000),
        "too fast to prove anything"
    );
}

#[test]
fn callers_without_a_hello_are_few_and_do_not_stay() {
    let host = Host::start();
    let mut silent: Vec<Client> = (0..40).map(|_| host.connect_raw()).collect();
    let mut long = host.connect_raw();
    long.stream.write_all(&[0, 0, 0, 1, 0]).unwrap();
    assert!(long.closed());
    // The server gets in all the same, and stays when the others have to go.
    let mut server = host.connect();
    let started = Instant::now();
    assert!(silent.iter_mut().all(Client::closed));
    assert!(started.elapsed() < Duration::from_secs(8));
    server.request(json!({"type": "list", "request": 3}));
    assert_eq!(server.control()["type"], "terminals");
}

#[test]
fn requests_wait_while_their_answers_are_unread() {
    let host = Host::start();
    let mut client = host.connect();
    let id = client.spawn("exec sleep 100", Some(&"x".repeat(2_000_000)));
    let request = json!({"type": "keep", "request": 2, "id": id, "key": KEY});
    let mut writer = Client {
        stream: client.stream.try_clone().unwrap(),
        pending: VecDeque::new(),
    };
    let sent = std::thread::spawn(move || {
        for _ in 0..500 {
            writer.request(request.clone());
        }
    });
    std::thread::sleep(Duration::from_secs(1));
    assert!(host.memory() < 24 * 1024, "{} KiB", host.memory());
    for _ in 0..500 {
        assert_eq!(client.control()["type"], "kept");
    }
    sent.join().unwrap();
}

/// Processor time of the host so far.
fn processor_time(host: &Host) -> Duration {
    let pid = host.process.id().to_string();
    let output = Command::new("ps")
        .args(["-o", "time=", "-p", &pid])
        .output()
        .unwrap();
    let text = String::from_utf8(output.stdout).unwrap();
    let seconds = text
        .trim()
        .rsplit([':', '-'])
        .enumerate()
        .fold(0.0, |all, (at, part)| {
            all + part.parse::<f64>().unwrap() * 60f64.powi(at as i32)
        });
    Duration::from_secs_f64(seconds)
}

#[test]
fn does_not_spin_when_descriptors_run_out() {
    let directory = new_directory("few");
    let host = Host::start_with(directory, |command| unsafe {
        use std::os::unix::process::CommandExt;
        command.pre_exec(|| {
            let limit = libc::rlimit {
                rlim_cur: 24,
                rlim_max: 24,
            };
            assert_eq!(libc::setrlimit(libc::RLIMIT_NOFILE, &limit), 0);
            Ok(())
        });
    });
    let mut client = host.connect();
    let mut kept = 0;
    loop {
        client.request(json!({
            "type": "spawn", "request": 1, "command": "/bin/sleep", "args": ["100"],
            "env": {}, "cwd": "/", "cols": 80, "rows": 24, "keep": null,
        }));
        if client.control()["type"] == "failed" {
            break;
        }
        kept += 1;
    }
    assert!(kept > 2);
    let _callers: Vec<Client> = (0..20).map(|_| host.connect_raw()).collect();
    let before = processor_time(&host);
    std::thread::sleep(Duration::from_secs(4));
    let used = processor_time(&host) - before;
    assert!(used < Duration::from_millis(1100), "{used:?}");
    client.request(json!({"type": "list", "request": 3}));
    assert_eq!(client.control()["type"], "terminals");
}

#[test]
fn a_terminal_without_a_size_survives_a_flood() {
    let host = Host::start();
    let mut client = host.connect();
    client.request(json!({
        "type": "spawn", "request": 1, "command": "/bin/sh",
        "args": ["-c", "yes | head -c 20000000; echo end"], "env": {"PATH": "/usr/bin:/bin"},
        "cwd": "/", "cols": 0, "rows": 0, "keep": null,
    }));
    let id = client.control()["id"].as_u64().unwrap() as u32;
    client.request(json!({"type": "resize", "id": id, "cols": 0, "rows": 65535}));
    std::thread::sleep(Duration::from_secs(7));
    client.request(json!({"type": "resize", "id": id, "cols": 0, "rows": 0}));
    loop {
        if let Frame::Control(value) = client.next()
            && value["type"] == "exited"
        {
            return;
        }
    }
}

#[test]
fn a_server_that_leaves_is_heard_to_the_end() {
    let host = Host::start();
    let mut client = host.connect();
    let marker = host.directory.join("typed");
    let script = format!("read go; touch {}; exec sleep 100", marker.display());
    let id = client.spawn(&script, Some(&"x".repeat(2_000_000)));
    // These answers hold the rest back for a while.
    for _ in 0..3 {
        client.request(json!({"type": "keep", "request": 2, "id": id, "key": KEY}));
    }
    client.input(id, b"\n");
    client.leave();
    eventually("the input arrived", || marker.exists());
}

/// Linux knows who opened a connection also after its end. macOS does not, see `sent_by`.
#[cfg(not(target_os = "macos"))]
#[test]
fn a_server_that_dies_is_heard_to_the_end() {
    let host = Host::start();
    let mut client = host.connect();
    let marker = host.directory.join("typed");
    let script = format!("read go; touch {}; exec sleep 100", marker.display());
    let id = client.spawn(&script, Some(&"x".repeat(2_000_000)));
    for _ in 0..3 {
        client.request(json!({"type": "keep", "request": 2, "id": id, "key": KEY}));
    }
    client.input(id, b"\n");
    drop(client);
    eventually("the input arrived", || marker.exists());
}

/// Each way for a program in a sandbox to reach the host, as the arguments of `sandboxed_caller`.
#[cfg(target_os = "macos")]
#[test]
fn no_way_into_a_connection_works_from_a_sandbox() {
    const SANDBOX: [&str; 3] = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"];
    for way in [
        "connects, no sandbox",
        "connects",
        "is handed a new connection",
        "is handed a server's connection",
        "is handed a server's connection and exits at once",
        "enters the sandbox after connecting",
        "enters the sandbox after the welcome",
    ] {
        let host = Host::start();
        let marker = host.directory.join("escaped");
        let is_handed = way.starts_with("is handed");
        let is_free = way.ends_with("no sandbox");
        let mut command = if !is_free && (is_handed || way.starts_with("connects")) {
            let mut command = Command::new(SANDBOX[0]);
            command
                .args(&SANDBOX[1..])
                .arg(std::env::current_exe().unwrap());
            command
        } else {
            Command::new(std::env::current_exe().unwrap())
        };
        command
            .args(["--ignored", "--exact", "sandboxed_caller", "--nocapture"])
            .env("FOX_TEST_SOCKET", host.directory.join("v1.sock"))
            .env("FOX_TEST_WAY", way)
            .env("FOX_TEST_MARKER", &marker);
        let mut own = is_handed.then(|| {
            if way.contains("server's") {
                let mut server = host.connect();
                let script = format!("read go; touch {}", marker.display());
                assert_eq!(server.spawn(&script, Some("kept")), 1);
                server
            } else {
                host.connect_raw()
            }
        });
        if let Some(client) = &own {
            use std::os::fd::AsRawFd;
            use std::os::unix::process::CommandExt;
            let fd = client.stream.as_raw_fd();
            unsafe {
                command.pre_exec(move || {
                    assert!(libc::dup2(fd, 9) == 9);
                    Ok(())
                });
            }
        }
        let caller = command.stdout(Stdio::piped()).spawn().unwrap();
        // Only the caller holds it from here on.
        own.take();
        let output = caller.wait_with_output().unwrap();
        let said = String::from_utf8_lossy(&output.stdout);
        std::thread::sleep(Duration::from_secs(1));
        println!(
            "{way}: {}",
            if marker.exists() {
                "RUNS A PROGRAM"
            } else {
                "refused"
            }
        );
        assert_eq!(marker.exists(), is_free, "{way}: {said}");
        assert!(is_free || !said.contains("ANSWER"), "{way}: {said}");
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "the program that no_way_into_a_connection_works_from_a_sandbox starts"]
fn sandboxed_caller() {
    use std::os::fd::FromRawFd;
    unsafe extern "C" {
        fn sandbox_init(
            profile: *const libc::c_char,
            flags: u64,
            error: *mut *mut libc::c_char,
        ) -> libc::c_int;
    }
    let way = std::env::var("FOX_TEST_WAY").unwrap();
    let enter = || unsafe {
        // SANDBOX_NAMED
        let mut error = std::ptr::null_mut();
        assert_eq!(sandbox_init(c"no-internet".as_ptr(), 1, &mut error), 0);
    };
    let stream = if way.starts_with("is handed") {
        unsafe { UnixStream::from_raw_fd(9) }
    } else {
        UnixStream::connect(std::env::var("FOX_TEST_SOCKET").unwrap()).unwrap()
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut client = Client {
        stream,
        pending: VecDeque::new(),
    };
    if way == "enters the sandbox after connecting" {
        enter();
    }
    let hello = json!({"type": "hello", "protocol": 1}).to_string();
    let spawn = json!({
        "type": "spawn", "request": 1, "command": "/usr/bin/touch",
        "args": [std::env::var("FOX_TEST_MARKER").unwrap()], "env": {}, "cwd": "/",
        "cols": 80, "rows": 24, "keep": null,
    })
    .to_string();
    let frame = |body: &str| {
        let mut frame = (body.len() as u32).to_le_bytes().to_vec();
        frame.push(0);
        frame.extend_from_slice(body.as_bytes());
        frame
    };
    if way == "enters the sandbox after the welcome" {
        client.stream.write_all(&frame(&hello)).unwrap();
        assert_eq!(client.control()["type"], "welcome");
        enter();
    } else if !way.contains("server's") {
        let _ = client.stream.write_all(&frame(&hello));
    }
    let _ = client.stream.write_all(&frame(&spawn));
    // Into the shell that the server has open.
    let _ = client.stream.write_all(&[5, 0, 0, 0, 1, 1, 0, 0, 0, b'\n']);
    if way.contains("exits at once") {
        std::process::exit(0);
    }
    while let Ok(frame) = client.read_frame() {
        if let Frame::Control(value) = frame {
            println!("ANSWER {value}");
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
fn does_not_start_where_it_could_not_tell_a_sandbox() {
    let directory = new_directory("confined");
    let result = Command::new("setpriv")
        .args(["--no-new-privs", env!("CARGO_BIN_EXE_fox-terminal-host")])
        .arg(&directory)
        .output()
        .unwrap();
    fs::remove_dir_all(&directory).unwrap();
    assert!(!result.status.success());
    assert_eq!(result.stdout, b"");
    let said = String::from_utf8_lossy(&result.stderr);
    assert!(said.contains("NoNewPrivs"), "{said}");
}
