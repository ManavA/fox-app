use std::collections::BTreeMap;
use std::ffi::{CStr, CString};
use std::fs::File;
use std::io::{self, ErrorKind, Read};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

pub struct Launch<'a> {
    pub command: &'a str,
    pub args: &'a [String],
    pub env: &'a BTreeMap<String, String>,
    pub cwd: &'a str,
    pub cols: u16,
    pub rows: u16,
}

/// A process on its way to its program. It enters the folder and looks the program up by itself: on
/// a network drive that no longer answers, both can take forever.
pub struct Launched {
    pub pid: libc::pid_t,
    pub master: File,
    pub device: String,
    /// Closes when the program starts and carries the error number when it does not.
    pub result: File,
}

impl Launched {
    /// `None` while the process is still on its way.
    pub fn outcome(&mut self) -> Option<io::Result<()>> {
        let mut number = [0; 4];
        match self.result.read(&mut number) {
            Ok(4) => Some(Err(io::Error::from_raw_os_error(i32::from_ne_bytes(
                number,
            )))),
            Ok(_) => Some(Ok(())),
            Err(error) if error.kind() == ErrorKind::WouldBlock => None,
            Err(error) => Some(Err(error)),
        }
    }
}

pub fn launch(launch: &Launch) -> io::Result<Launched> {
    let folder = CString::new(launch.cwd)?;
    let programs = programs(launch.command, launch.env)?;
    let arguments = c_strings(
        [launch.command]
            .into_iter()
            .chain(launch.args.iter().map(|arg| &**arg)),
    )?;
    let variables: Vec<String> = launch
        .env
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    let variables = c_strings(variables.iter().map(|variable| &**variable))?;
    let (arguments, variables) = (pointers(&arguments), pointers(&variables));

    let (master, slave, device) = open_terminal(launch.cols, launch.rows)?;
    let (result, report) = pipe()?;
    for fd in [master.as_raw_fd(), result.as_raw_fd()] {
        if !crate::wait::can_watch(fd) {
            return Err(io::Error::other("too many terminals"));
        }
        nonblocking(fd)?;
    }
    for fd in [master.as_raw_fd(), slave.as_raw_fd()] {
        close_on_exec(fd)?;
    }
    set_modes(slave.as_raw_fd())?;

    let pid = check(unsafe { libc::fork() })?;
    if pid == 0 {
        unsafe {
            let number = become_program(
                slave.as_raw_fd(),
                &folder,
                &programs,
                &arguments,
                &variables,
            );
            libc::write(report.as_raw_fd(), (&raw const number).cast(), 4);
            libc::_exit(127);
        }
    }
    Ok(Launched {
        pid,
        master,
        device,
        result,
    })
}

/// The kernel's own "open it again", which macOS lets through when terminals open at the same time.
const OPEN_AGAIN: i32 = -6;

fn open_terminal(cols: u16, rows: u16) -> io::Result<(File, OwnedFd, String)> {
    let mut size = window(cols, rows);
    let (mut master, mut slave) = (-1, -1);
    let mut name = [0 as libc::c_char; 1024];
    for tries in 1.. {
        let opened = check(unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                name.as_mut_ptr(),
                std::ptr::null_mut(),
                &raw mut size,
            )
        });
        match opened {
            Err(error) if error.raw_os_error() == Some(OPEN_AGAIN) && tries < 10 => {}
            opened => {
                opened?;
                break;
            }
        }
    }
    let name = unsafe { CStr::from_ptr(name.as_ptr()) };
    Ok(unsafe {
        (
            File::from_raw_fd(master),
            OwnedFd::from_raw_fd(slave),
            name.to_string_lossy().into_owned(),
        )
    })
}

/// Runs between fork and exec and returns the error number. It must not allocate.
unsafe fn become_program(
    terminal: RawFd,
    folder: &CStr,
    programs: &[CString],
    arguments: &[*const libc::c_char],
    variables: &[*const libc::c_char],
) -> libc::c_int {
    unsafe {
        let mut none: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut none);
        libc::sigprocmask(libc::SIG_SETMASK, &none, std::ptr::null_mut());
        // Rust's runtime ignores it, and programs would inherit that.
        libc::signal(libc::SIGPIPE, libc::SIG_DFL);
        if libc::setsid() < 0
            || libc::ioctl(terminal, libc::TIOCSCTTY as _, 0) < 0
            || (0..3).any(|fd| libc::dup2(terminal, fd) < 0)
            || libc::chdir(folder.as_ptr()) < 0
        {
            return *errno();
        }
        let mut denied = false;
        for program in programs {
            libc::execve(program.as_ptr(), arguments.as_ptr(), variables.as_ptr());
            match *errno() {
                libc::EACCES => denied = true,
                libc::ENOENT | libc::ENOTDIR | libc::ELOOP | libc::ENAMETOOLONG => {}
                number => return number,
            }
        }
        if denied { libc::EACCES } else { libc::ENOENT }
    }
}

/// Where the program can be, in the order in which a shell looks.
fn programs(command: &str, env: &BTreeMap<String, String>) -> io::Result<Vec<CString>> {
    if command.contains('/') {
        return c_strings([command]);
    }
    let path = env.get("PATH").map_or("/usr/bin:/bin", |path| path);
    let programs: Vec<String> = path
        .split(':')
        .filter(|folder| folder.starts_with('/'))
        .map(|folder| format!("{folder}/{command}"))
        .collect();
    c_strings(programs.iter().map(|program| &**program))
}

fn c_strings<'a>(texts: impl IntoIterator<Item = &'a str>) -> io::Result<Vec<CString>> {
    Ok(texts
        .into_iter()
        .map(CString::new)
        .collect::<Result<_, _>>()?)
}

fn pointers(texts: &[CString]) -> Vec<*const libc::c_char> {
    texts
        .iter()
        .map(|text| text.as_ptr())
        .chain([std::ptr::null()])
        .collect()
}

pub unsafe fn errno() -> *mut libc::c_int {
    #[cfg(target_os = "macos")]
    unsafe {
        libc::__error()
    }
    #[cfg(not(target_os = "macos"))]
    unsafe {
        libc::__errno_location()
    }
}

/// The reading and the writing end; programs inherit neither.
pub fn pipe() -> io::Result<(File, File)> {
    let mut ends = [0; 2];
    check(unsafe { libc::pipe(ends.as_mut_ptr()) })?;
    let ends = ends.map(|fd| unsafe { File::from_raw_fd(fd) });
    for end in &ends {
        close_on_exec(end.as_raw_fd())?;
    }
    let [read, write] = ends;
    Ok((read, write))
}

fn close_on_exec(fd: RawFd) -> io::Result<()> {
    check(unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) }).map(drop)
}

pub fn resize(master: &File, cols: u16, rows: u16) {
    let size = window(cols, rows);
    unsafe { libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ, &raw const size) };
}

pub fn nonblocking(fd: RawFd) -> io::Result<()> {
    let flags = check(unsafe { libc::fcntl(fd, libc::F_GETFL) })?;
    check(unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) })?;
    Ok(())
}

pub fn check(result: libc::c_int) -> io::Result<libc::c_int> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result)
    }
}

/// The modes terminals had under node-pty; a system's own defaults differ.
fn set_modes(fd: RawFd) -> io::Result<()> {
    unsafe {
        let mut modes: libc::termios = std::mem::zeroed();
        check(libc::tcgetattr(fd, &mut modes))?;
        modes.c_iflag =
            libc::ICRNL | libc::IXON | libc::IXANY | libc::IMAXBEL | libc::BRKINT | libc::IUTF8;
        modes.c_oflag = libc::OPOST | libc::ONLCR;
        modes.c_lflag = libc::ICANON
            | libc::ISIG
            | libc::IEXTEN
            | libc::ECHO
            | libc::ECHOE
            | libc::ECHOK
            | libc::ECHOKE
            | libc::ECHOCTL;
        check(libc::tcsetattr(fd, libc::TCSANOW, &modes))?;
    }
    Ok(())
}

fn window(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}
