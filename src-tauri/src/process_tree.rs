//! Ends a process together with everything it started. A kubectl may run credential plugins and
//! other helpers; cancelling a command, closing a window or leaving the app must not leave them
//! behind. Windows uses a job object that kills its members when closed; Unix puts the child in a
//! process group of its own and signals the group.
//!
//! On Windows the process starts suspended and is resumed only after it joined the job, so no
//! descendant can be created outside it; on Unix the child is the leader of its own group from the
//! first instruction.
//!
//! Known limit: a descendant that deliberately leaves its group (Unix `setsid`) or its job
//! (Windows breakaway) escapes.
use std::sync::{Mutex, PoisonError};

pub(crate) struct ProcessTree(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    /// Told to die: a process attached afterwards is refused, so it can be killed alone.
    killed: bool,
    #[cfg(windows)]
    job: Option<usize>,
    #[cfg(unix)]
    group: Option<i32>,
}

impl ProcessTree {
    pub(crate) fn new() -> Self {
        Self(Mutex::new(Inner::default()))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Settings every process of a tree needs: no console window and, on Windows, started
    /// suspended (`attach` resumes it); on Unix, leader of a group of its own.
    pub(crate) fn configure(command: &mut tokio::process::Command) {
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const CREATE_SUSPENDED: u32 = 0x0000_0004;
            command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        }
        #[cfg(unix)]
        command.process_group(0);
        #[cfg(not(any(windows, unix)))]
        let _ = command;
    }

    /// Puts the freshly started `child` (and so its future children) under this tree and lets it
    /// run. Fails when the tree was already killed or the system refuses, and then the caller must
    /// kill the child, which has not run.
    #[cfg(windows)]
    pub(crate) fn attach(&self, child: &tokio::process::Child) -> Result<(), ()> {
        let process = child.raw_handle().ok_or(())?;
        self.assign(process as usize, true)
    }

    /// Windows: joins a process that is already running (started by a pseudo-console) given its
    /// process handle. Its own children created before this call are not covered; the shell of a
    /// terminal starts them on demand, long after.
    #[cfg(windows)]
    pub(crate) fn attach_running(&self, handle: std::os::windows::io::RawHandle) -> Result<(), ()> {
        self.assign(handle as usize, false)
    }

    #[cfg(windows)]
    fn assign(&self, process: usize, resume_it: bool) -> Result<(), ()> {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        let mut inner = self.lock();
        if inner.killed || inner.job.is_some() {
            return Err(());
        }
        // SAFETY: plain Win32 calls with valid arguments; the job handle is closed on every path
        // that does not store it, and `process` is a live process handle owned by the caller.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(());
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) != 0;
            if !configured || AssignProcessToJobObject(job, process as HANDLE) == 0 {
                CloseHandle(job);
                return Err(());
            }
            inner.job = Some(job as usize);
            if resume_it && !resume(process as HANDLE) {
                // Closing the job ends the members: the process never ran.
                inner.job = None;
                CloseHandle(job);
                return Err(());
            }
        }
        Ok(())
    }

    #[cfg(unix)]
    pub(crate) fn attach(&self, child: &tokio::process::Child) -> Result<(), ()> {
        let mut inner = self.lock();
        if inner.killed || inner.group.is_some() {
            return Err(());
        }
        // The child was started as the leader of a group of its own (`process_group(0)`).
        let pid = child
            .id()
            .and_then(|pid| i32::try_from(pid).ok())
            .ok_or(())?;
        inner.group = Some(pid);
        Ok(())
    }

    /// Unix: a process that is the leader of a group of its own (a PTY child after `setsid`).
    #[cfg(unix)]
    pub(crate) fn attach_leader(&self, pid: u32) -> Result<(), ()> {
        let mut inner = self.lock();
        if inner.killed || inner.group.is_some() {
            return Err(());
        }
        inner.group = Some(i32::try_from(pid).map_err(|_| ())?);
        Ok(())
    }

    /// Kills every process of the tree. Safe to repeat and to call from any thread.
    pub(crate) fn kill(&self) {
        let mut inner = self.lock();
        inner.killed = true;
        #[cfg(windows)]
        if let Some(job) = inner.job {
            use windows_sys::Win32::Foundation::HANDLE;
            use windows_sys::Win32::System::JobObjects::TerminateJobObject;
            // SAFETY: the handle is a live job object owned by this tree.
            unsafe {
                TerminateJobObject(job as HANDLE, 1);
            }
        }
        #[cfg(unix)]
        if let Some(group) = inner.group {
            // SAFETY: signalling a process group is memory safe; the group id is released by
            // `finish` once the tree is known to be gone, so it cannot name an unrelated group.
            unsafe {
                libc::kill(-group, libc::SIGKILL);
            }
        }
    }

    /// Kills whatever is left and forgets the processes: afterwards nothing can be signalled.
    pub(crate) fn finish(&self) {
        self.kill();
        let mut inner = self.lock();
        #[cfg(windows)]
        if let Some(job) = inner.job.take() {
            use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
            // SAFETY: closing the job handle this tree owns, once.
            unsafe {
                CloseHandle(job as HANDLE);
            }
        }
        #[cfg(unix)]
        {
            inner.group = None;
        }
    }
}

/// Resumes a process created suspended (`NtResumeProcess`, looked up at run time; if the system
/// does not offer it the process is not started).
#[cfg(windows)]
fn resume(process: windows_sys::Win32::Foundation::HANDLE) -> bool {
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    type NtResumeProcess = unsafe extern "system" fn(windows_sys::Win32::Foundation::HANDLE) -> i32;
    let name: Vec<u16> = "ntdll.dll".encode_utf16().chain(Some(0)).collect();
    // SAFETY: ntdll is loaded in every Windows process; the function has this signature.
    unsafe {
        let module = GetModuleHandleW(name.as_ptr());
        if module.is_null() {
            return false;
        }
        let Some(function) = GetProcAddress(module, c"NtResumeProcess".as_ptr().cast()) else {
            return false;
        };
        let function: NtResumeProcess = std::mem::transmute(function);
        function(process) >= 0
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        self.finish();
    }
}

#[cfg(test)]
#[path = "tests/process_tree.rs"]
mod tests;
