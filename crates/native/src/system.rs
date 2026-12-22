//! Keep the C ABI in one place. Each pointer here is owned or borrowed for a
//! single synchronous call. The native layer retains no caller buffers.
use super::Error;
use std::{
    ffi::{CString, c_char, c_int, c_void},
    fs::File,
    io,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::ffi::OsStrExt,
    },
    path::Path,
    ptr::NonNull,
};

unsafe extern "C" {
    fn bv_new() -> *mut c_void;
    fn bv_update(context: *mut c_void, input: *const u8, size: usize) -> c_int;
    fn bv_final(context: *mut c_void, out: *mut u8) -> c_int;
    fn bv_free(context: *mut c_void);
    fn bv_gunzip(input: *const u8, size: u32, out: *mut u8, capacity: u32) -> c_int;
    fn bv_gzip(input: *const u8, size: u32, out: *mut u8, capacity: u32) -> u32;
    fn bv_open(directory: c_int, name: *const c_char, is_dir: c_int) -> c_int;
}

pub(crate) struct Digest(NonNull<c_void>);
impl Digest {
    pub(crate) fn new() -> Result<Self, Error> {
        // SAFETY: bv_new takes no arguments and transfers the context to us.
        NonNull::new(unsafe { bv_new() })
            .map(Self)
            .ok_or(Error::Crypto)
    }
    pub(crate) fn update(&mut self, data: &[u8]) -> Result<(), Error> {
        for piece in data.chunks(1 << 20) {
            // SAFETY: the initialized context and slice live through this call.
            if unsafe { bv_update(self.0.as_ptr(), piece.as_ptr(), piece.len()) } != 1 {
                return Err(Error::Crypto);
            }
        }
        Ok(())
    }
    pub(crate) fn finish(self) -> Result<[u8; 32], Error> {
        let mut out = [0; 32];
        // SAFETY: bv_new selected SHA-256. The output is exactly 32 bytes.
        if unsafe { bv_final(self.0.as_ptr(), out.as_mut_ptr()) } == 1 {
            Ok(out)
        } else {
            Err(Error::Crypto)
        }
    }
}
impl Drop for Digest {
    fn drop(&mut self) {
        // SAFETY: this context was allocated by bv_new and has one owner.
        unsafe { bv_free(self.0.as_ptr()) }
    }
}

pub(crate) fn gunzip(encoded: &[u8], length: u32) -> Result<Vec<u8>, Error> {
    if length > super::MAX_FRAME {
        return Err(Error::Manifest);
    }
    let mut out = vec![0; length as usize + 1];
    gunzip_into(encoded, &mut out)?;
    out.pop();
    Ok(out)
}

pub(crate) fn gunzip_into(encoded: &[u8], out: &mut [u8]) -> Result<(), Error> {
    if encoded.len() > super::MAX_STORED as usize
        || out.is_empty()
        || out.len() > super::MAX_FRAME as usize + 1
    {
        return Err(Error::Manifest);
    }
    // SAFETY: all sizes fit in 32 bits and the independent buffers are live.
    if unsafe {
        bv_gunzip(
            encoded.as_ptr(),
            encoded.len() as u32,
            out.as_mut_ptr(),
            out.len() as u32,
        )
    } != 1
    {
        return Err(Error::Decode);
    }
    Ok(())
}

pub(crate) fn gzip_into(raw: &[u8], out: &mut [u8]) -> Result<usize, Error> {
    if raw.len() > super::MAX_FRAME as usize || out.len() != super::MAX_STORED as usize {
        return Err(Error::Manifest);
    }
    // SAFETY: both buffers remain live for this call, cannot alias and fit u32.
    // The C adapter checks deflateBound against the given destination capacity.
    let written = unsafe {
        bv_gzip(
            raw.as_ptr(),
            raw.len() as u32,
            out.as_mut_ptr(),
            out.len() as u32,
        )
    } as usize;
    if written == 0 || written > out.len() {
        return Err(Error::Encode);
    }
    Ok(written)
}

pub(crate) fn open(parent: Option<&File>, path: &Path, dir: bool) -> io::Result<File> {
    let name = CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: name is terminated, parent remains open, and a successful call
    // returns an owned descriptor which is immediately transferred to File.
    let fd = unsafe {
        bv_open(
            parent.map_or(-1, AsRawFd::as_raw_fd),
            name.as_ptr(),
            dir.into(),
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a non-negative descriptor from openat now belongs only to file.
    let file = unsafe { File::from_raw_fd(fd) };
    if !dir && !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "regular file required",
        ));
    }
    Ok(file)
}
