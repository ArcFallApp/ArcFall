//! Graceful-quit signal: the installer sets a named Windows event; the running app waits on it,
//! stops its downloads and exits.

/// `Local\` = this user's session only.
pub const QUIT_EVENT_NAME: &str = r"Local\ArcFall-Quit";

use std::io;

use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_FILE_NOT_FOUND, HANDLE};
use windows_sys::Win32::System::Threading::{
    CreateEventW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE,
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The app side: a manual-reset named event.
pub struct QuitEvent(HANDLE);

// The handle is a process-wide kernel object; waiting on it from another thread is fine.
unsafe impl Send for QuitEvent {}

impl QuitEvent {
    pub fn create(name: &str) -> io::Result<QuitEvent> {
        let name = wide(name);
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(QuitEvent(handle))
    }

    /// Blocks until the event is signalled.
    pub fn wait(&self) {
        unsafe { WaitForSingleObject(self.0, INFINITE) };
    }
}

impl Drop for QuitEvent {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

/// The installer side. `Ok(true)`: an app was listening and has been told to quit;
/// `Ok(false)`: no event exists (no app running, or an old version without the listener).
pub fn signal_quit(name: &str) -> io::Result<bool> {
    let name = wide(name);
    let handle = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
    if handle.is_null() {
        if unsafe { GetLastError() } == ERROR_FILE_NOT_FOUND {
            return Ok(false);
        }
        return Err(io::Error::last_os_error());
    }
    let ok = unsafe { SetEvent(handle) } != 0;
    let err = io::Error::last_os_error();
    unsafe { CloseHandle(handle) };
    if ok {
        Ok(true)
    } else {
        Err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn unique() -> String {
        format!(r"Local\ArcFallTest-{}", uuid::Uuid::new_v4())
    }

    #[test]
    fn signal_reaches_waiter() {
        let name = unique();
        let event = QuitEvent::create(&name).unwrap();
        let flag = Arc::new(AtomicBool::new(false));
        let seen = flag.clone();
        std::thread::spawn(move || {
            event.wait();
            seen.store(true, Ordering::SeqCst);
        });
        assert!(signal_quit(&name).unwrap());
        let deadline = Instant::now() + Duration::from_secs(2);
        while !flag.load(Ordering::SeqCst) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(flag.load(Ordering::SeqCst), "the waiter was not woken");
    }

    #[test]
    fn signal_without_listener_is_false() {
        assert!(!signal_quit(&unique()).unwrap());
    }
}
