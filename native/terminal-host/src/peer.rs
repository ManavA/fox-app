//! Who is at the other end of a connection. Every program of the user can reach the socket, also one
//! that an agent runs in a sandbox, and the user id tells them not apart.

use std::io;
use std::os::fd::RawFd;

#[cfg(target_os = "macos")]
use crate::pty::check;

fn option<T: Copy>(fd: RawFd, level: libc::c_int, name: libc::c_int) -> io::Result<T> {
    let mut value = std::mem::MaybeUninit::<T>::zeroed();
    let mut size = size_of::<T>() as libc::socklen_t;
    let got = unsafe { libc::getsockopt(fd, level, name, value.as_mut_ptr().cast(), &mut size) };
    if got != 0 {
        return Err(io::Error::last_os_error());
    }
    if size as usize != size_of::<T>() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // Every bit pattern is valid for the plain C types that are asked for.
    Ok(unsafe { value.assume_init() })
}

#[cfg(not(target_os = "macos"))]
mod system {
    use super::*;
    use std::fs;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::net::UnixStream;

    #[derive(PartialEq)]
    pub struct Peer;

    /// The namespaces and the seccomp state of a process. Sandboxes for agents change one of them.
    fn confinement(process: &str) -> io::Result<Vec<String>> {
        let mut found = Vec::new();
        for kind in ["user", "pid", "mnt"] {
            let link = fs::read_link(format!("/proc/{process}/ns/{kind}"))?;
            found.push(link.to_string_lossy().into_owned());
        }
        let status = fs::read_to_string(format!("/proc/{process}/status"))?;
        found.extend(
            status
                .lines()
                .filter(|line| line.starts_with("NoNewPrivs:") || line.starts_with("Seccomp:"))
                .map(str::to_owned),
        );
        Ok(found)
    }

    /// The process that connected. The descriptor stands for it even when its number is used again.
    fn process(fd: RawFd) -> io::Result<OwnedFd> {
        let process: RawFd = option(fd, libc::SOL_SOCKET, libc::SO_PEERPIDFD)?;
        Ok(unsafe { OwnedFd::from_raw_fd(process) })
    }

    pub fn identify(fd: RawFd) -> io::Result<Option<Peer>> {
        let peer: libc::ucred = option(fd, libc::SOL_SOCKET, libc::SO_PEERCRED)?;
        let process = process(fd)?;
        let info = fs::read_to_string(format!("/proc/self/fdinfo/{}", process.as_raw_fd()))?;
        let pid = info
            .lines()
            .find_map(|line| line.strip_prefix("Pid:"))
            .map(str::trim)
            .unwrap_or_default();
        let same = confinement(pid)? == confinement("self")?;
        // Only while the process lives was its number its own.
        let lives = unsafe {
            libc::syscall(
                libc::SYS_pidfd_send_signal,
                process.as_raw_fd(),
                0,
                std::ptr::null::<libc::siginfo_t>(),
                0,
            )
        } == 0;
        Ok((peer.uid == unsafe { libc::geteuid() } && same && lives).then_some(Peer))
    }

    /// Before Linux 6.5 there is no way to name the peer that a new process cannot take over.
    pub fn is_supported() -> io::Result<()> {
        let (one, _other) = UnixStream::pair()?;
        process(one.as_raw_fd()).map(drop)
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use std::ffi::{c_char, c_int};

    /// The kernel's name for a process; it is never used for another one.
    #[repr(C)]
    #[derive(Clone, Copy, PartialEq)]
    pub struct Peer([u32; 8]);

    unsafe extern "C" {
        // From libsystem_sandbox. Without an operation it says whether the process is in a sandbox.
        fn sandbox_check_by_audit_token(
            token: Peer,
            operation: *const c_char,
            filter: c_int,
            ...
        ) -> c_int;
    }

    pub fn identify(fd: RawFd) -> io::Result<Option<Peer>> {
        let (mut uid, mut gid) = (0, 0);
        check(unsafe { libc::getpeereid(fd, &mut uid, &mut gid) })?;
        let peer: Peer = option(fd, libc::SOL_LOCAL, libc::LOCAL_PEERTOKEN)?;
        let free = unsafe { sandbox_check_by_audit_token(peer, std::ptr::null(), 0) } == 0;
        Ok((uid == unsafe { libc::geteuid() } && free).then_some(peer))
    }

    pub fn is_supported() -> io::Result<()> {
        Ok(())
    }
}

pub use system::{Peer, is_supported};

/// The peer, unless it belongs to another user or is confined in a way that this host is not.
pub fn admit(fd: RawFd) -> Option<Peer> {
    system::identify(fd).ok().flatten()
}

/// Whether what just arrived came from `peer`. macOS names the process that used the connection
/// last, not the one that opened it, and nobody once the connection is closed.
pub fn sent_by(peer: &Peer, fd: RawFd) -> bool {
    !cfg!(target_os = "macos")
        || system::identify(fd).map_or(true, |sender| sender.as_ref() == Some(peer))
}
