//! Read authenticated BrineVault v1 snapshots, one bounded frame at a time.
//!
//! On macOS and Linux, use [`Manifest::from_export`] with the digest from an
//! independent trusted catalog, then [`Manifest::restore`] with a [`LocalStore`].
//! Callers constructing manifests themselves are responsible for authenticating
//! them. The library performs no online permission checks.

use std::{
    fmt,
    io::{self, Read},
};

#[cfg(bv_native)]
mod engine;
#[cfg(bv_native)]
mod reader;
#[cfg(bv_native)]
pub use engine::serve_engine;
#[cfg(bv_native)]
mod system;
#[cfg(bv_native)]
pub use reader::{LocalStore, VerifiedFile, sha256};

/// A v1 frame can decode to at most one mebibyte.
pub const MAX_FRAME: u32 = 1 << 20;
/// Gzip may expand incompressible input slightly.
pub const MAX_STORED: u32 = MAX_FRAME + 65_536;
/// Upper bound on manifest entries and seek work.
pub const MAX_PARTS: usize = 65_536;

/// A failure stops the read. Never publish a partially filled sink after an error.
#[derive(Debug)]
pub enum Error {
    /// An object, platform dependency or destination could not be accessed.
    Io(io::Error),
    /// Malformed, oversized, inconsistent or unsupported manifest.
    Manifest,
    /// Export did not match the externally supplied manifest digest.
    Untrusted,
    /// A caller requested an empty or out-of-bounds range.
    Range,
    /// Unsupported or invalid Parquet header, trailer or footer extent.
    Parquet,
    /// A physical object was truncated, extended or corrupted.
    StoredChecksum,
    /// Gzip could not produce a bounded, verified frame.
    Encode,
    /// A gzip member failed decompression or the declared size bound.
    Decode,
    /// The decoded frame did not match its SHA-256.
    FrameChecksum,
    /// The reassembled output did not match its SHA-256.
    WholeChecksum,
    /// The operating system could not complete a SHA-256 operation.
    Crypto,
}
impl Error {
    /// Stable error key. This contains no paths or content identifiers.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Io(e) if e.kind() == io::ErrorKind::AlreadyExists => "destination_exists",
            Self::Io(e) if e.kind() == io::ErrorKind::NotFound => "missing_file",
            Self::Io(_) => "io_error",
            Self::Manifest => "invalid_manifest",
            Self::Untrusted => "untrusted_manifest",
            Self::Range => "invalid_range",
            Self::Parquet => "invalid_parquet_envelope",
            Self::StoredChecksum => "stored_checksum",
            Self::Encode => "encode_error",
            Self::Decode => "decode_error",
            Self::FrameChecksum => "frame_checksum",
            Self::WholeChecksum => "whole_checksum",
            Self::Crypto => "crypto_error",
        }
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}
impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        if let Self::Io(e) = self {
            Some(e)
        } else {
            None
        }
    }
}
impl From<io::Error> for Error {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

/// A storage backend receives opaque, scoped object identifiers, never paths.
pub trait BlobStore {
    /// Open the independent encoded object, or fail if it is unavailable.
    fn open(&self, key: &[u8; 16]) -> io::Result<Box<dyn Read + '_>>;
}

/// Storage formats supported by the v1 reader.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Codec {
    /// Untransformed bytes.
    Identity = 0,
    /// A single, complete gzip member.
    Gzip = 1,
}

/// The strength of the successful check, independent of how many bytes were read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Integrity {
    /// The entire reassembled asset matched its trusted SHA-256.
    Whole,
    /// Only the frames touched by the requested range were checked.
    Frames,
}

/// An independently verified, contiguous span in an export.
#[derive(Debug, Clone)]
pub struct Part {
    /// Zero-based manifest position.
    pub index: u32,
    /// Logical beginning of this frame in the original file.
    pub offset: u64,
    /// Original frame size, in bytes.
    pub length: u32,
    /// Encoded size, in bytes.
    pub stored: u32,
    /// Scoped blob identifier, decoded from lowercase hex.
    pub key: [u8; 16],
    /// Transformation used for this frame.
    pub codec: Codec,
    /// SHA-256 of the stored bytes.
    pub checksum: [u8; 32],
    /// SHA-256 of the decoded bytes.
    pub sha256: [u8; 32],
}

/// The portable v1 decoding plan, with no implicit defaults or base dependencies.
#[derive(Debug, Clone)]
pub struct Manifest {
    /// Only version 1 is accepted.
    pub format: u32,
    /// Total original size in bytes.
    pub size: u64,
    /// SHA-256 of the original file.
    pub sha256: [u8; 32],
    /// Frames in logical order.
    pub parts: Vec<Part>,
}

/// Return the next logical offset, or -1 for an invalid frame. The WASM ABI
/// takes BigInt values for both offsets. Codec 0 is identity and 1 is gzip.
/// Callers validate the final offset against the declared asset size.
#[cfg_attr(target_arch = "wasm32", unsafe(no_mangle))]
pub extern "C" fn bv_frame_end(
    expected: u64,
    offset: u64,
    length: u32,
    stored: u32,
    codec: u32,
) -> i64 {
    if expected != offset
        || !(1..=MAX_FRAME).contains(&length)
        || !(1..=MAX_STORED).contains(&stored)
        || codec > 1
        || (codec == 0 && stored != length)
    {
        return -1;
    }
    match offset.checked_add(length as u64) {
        Some(end) if end <= MAX_PARTS as u64 * MAX_FRAME as u64 => end as i64,
        _ => -1,
    }
}

impl Manifest {
    /// Check the version, positional order, byte limits and exact coverage
    /// before opening any object. Empty assets have no frames.
    pub fn validate(&self) -> Result<(), Error> {
        if self.format != 1 || self.parts.len() > MAX_PARTS {
            return Err(Error::Manifest);
        }
        let mut next = 0;
        for (index, part) in self.parts.iter().enumerate() {
            if index != part.index as usize {
                return Err(Error::Manifest);
            }
            next = bv_frame_end(
                next,
                part.offset,
                part.length,
                part.stored,
                part.codec as u32,
            )
            .try_into()
            .map_err(|_| Error::Manifest)?;
        }
        if next != self.size {
            return Err(Error::Manifest);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn b04_offsets_and_frame_limits() {
        assert_eq!(bv_frame_end(0, 0, 1, 1, 0), 1);
        for end in [
            bv_frame_end(u64::MAX, u64::MAX, 1, 1, 0),
            bv_frame_end(0, 0, MAX_FRAME + 1, 1, 1),
            bv_frame_end(0, 0, 1, MAX_STORED + 1, 1),
            bv_frame_end(0, 0, 1, 1, 2),
            bv_frame_end(0, 0, 2, 1, 0),
            bv_frame_end(0, 1, 1, 1, 0),
            bv_frame_end(0, 0, 0, 0, 0),
        ] {
            assert_eq!(end, -1);
        }
    }
}
