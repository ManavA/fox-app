use std::io;
use std::os::fd::RawFd;
use std::time::Duration;

#[derive(Clone, Copy)]
pub struct Interest {
    pub fd: RawFd,
    pub read: bool,
    pub write: bool,
}

/// Blocks until a descriptor is ready, then leaves only the ready directions set.
/// A closed peer counts as readable.
#[cfg(not(any(target_os = "macos", feature = "select")))]
pub fn wait(interests: &mut [Interest], timeout: Option<Duration>) -> io::Result<()> {
    let mut fds: Vec<libc::pollfd> = interests
        .iter()
        .map(|interest| libc::pollfd {
            fd: interest.fd,
            events: if interest.read { libc::POLLIN } else { 0 }
                | if interest.write { libc::POLLOUT } else { 0 },
            revents: 0,
        })
        .collect();
    let milliseconds = timeout.map_or(-1, |timeout| timeout.as_millis() as i32 + 1);
    let ready = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, milliseconds) };
    if ready < 0 {
        return Err(io::Error::last_os_error());
    }
    let ended = libc::POLLHUP | libc::POLLERR | libc::POLLNVAL;
    for (interest, fd) in interests.iter_mut().zip(&fds) {
        interest.read &= fd.revents & (libc::POLLIN | ended) != 0;
        interest.write &= fd.revents & (libc::POLLOUT | ended) != 0;
    }
    Ok(())
}

/// poll(2) and kqueue do not report terminals reliably on macOS; select(2) does.
#[cfg(any(target_os = "macos", feature = "select"))]
pub fn wait(interests: &mut [Interest], timeout: Option<Duration>) -> io::Result<()> {
    unsafe {
        let mut readable: libc::fd_set = std::mem::zeroed();
        let mut writable: libc::fd_set = std::mem::zeroed();
        let mut highest = -1;
        for interest in interests.iter() {
            if interest.read {
                libc::FD_SET(interest.fd, &mut readable);
            }
            if interest.write {
                libc::FD_SET(interest.fd, &mut writable);
            }
            highest = highest.max(interest.fd);
        }
        let mut limit = timeout.map(|timeout| libc::timeval {
            tv_sec: timeout.as_secs() as _,
            tv_usec: timeout.subsec_micros() as _,
        });
        let limit = limit
            .as_mut()
            .map_or(std::ptr::null_mut(), std::ptr::from_mut);
        let ready = libc::select(
            highest + 1,
            &mut readable,
            &mut writable,
            std::ptr::null_mut(),
            limit,
        );
        if ready < 0 {
            return Err(io::Error::last_os_error());
        }
        for interest in interests {
            interest.read &= libc::FD_ISSET(interest.fd, &readable);
            interest.write &= libc::FD_ISSET(interest.fd, &writable);
        }
    }
    Ok(())
}

/// Whether `wait` can watch this descriptor.
pub fn can_watch(fd: RawFd) -> bool {
    !cfg!(any(target_os = "macos", feature = "select")) || (fd as usize) < libc::FD_SETSIZE
}
