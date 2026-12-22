use super::{
    BlobStore, Codec, Error, Integrity, MAX_PARTS, Manifest, Part, system, system::Digest,
};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    ops::Range,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

/// Compute a SHA-256 digest using the system provider, or return [`Error::Crypto`].
pub fn sha256(bytes: &[u8]) -> Result<[u8; 32], Error> {
    let mut digest = Digest::new()?;
    digest.update(bytes)?;
    digest.finish()
}

/// A directory handle pinned at open time. Object lookups refuse symlinks
/// and non-regular files, including named pipes.
pub struct LocalStore(File);
impl LocalStore {
    /// Open an existing private export's objects directory.
    pub fn new(root: impl AsRef<Path>) -> io::Result<Self> {
        system::open(None, root.as_ref(), true).map(Self)
    }
}
impl BlobStore for LocalStore {
    fn open(&self, key: &[u8; 16]) -> io::Result<Box<dyn Read + '_>> {
        let name = format!("{:032x}", u128::from_be_bytes(*key));
        Ok(Box::new(system::open(
            Some(&self.0),
            Path::new(&name),
            false,
        )?))
    }
}

impl Part {
    // Called only after the complete manifest passed structural validation.
    fn read(&self, store: &dyn BlobStore) -> Result<Vec<u8>, Error> {
        let mut data = Vec::with_capacity(self.stored as usize + 1);
        store
            .open(&self.key)?
            .take(self.stored as u64 + 1)
            .read_to_end(&mut data)?;
        if data.len() != self.stored as usize || sha256(&data)? != self.checksum {
            return Err(Error::StoredChecksum);
        }
        let plain = match self.codec {
            Codec::Identity => data,
            Codec::Gzip => system::gunzip(&data, self.length)?,
        };
        if sha256(&plain)? != self.sha256 {
            return Err(Error::FrameChecksum);
        }
        Ok(plain)
    }
}

// The temporary name is unrelated to the user's file. Failure before publication
// drops the staging file. The destination directory must be private and trusted.
struct Staged(PathBuf);
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl Manifest {
    /// Decode a bounded export with a separately obtained SHA-256. The bundled
    /// bridge uses Node's JSON parser only after the exact input bytes match.
    ///
    /// # Errors
    /// Returns an IO, trust, crypto or manifest error before reading any object.
    pub fn from_export(path: impl AsRef<Path>, trusted: [u8; 32]) -> Result<Self, Error> {
        const LIMIT: u64 = 32 << 20;
        let file = system::open(None, path.as_ref(), false)?;
        if file.metadata()?.len() > LIMIT {
            return Err(Error::Manifest);
        }
        let mut data = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut data)?;
        if data.len() as u64 > LIMIT {
            return Err(Error::Manifest);
        }
        if sha256(&data)? != trusted {
            return Err(Error::Untrusted);
        }
        let mut child = Command::new("node")
            .args([
                "--max-old-space-size=192",
                "--input-type=module",
                "--eval",
                include_str!("json-plan.mjs"),
            ])
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        // The bridge consumes stdin completely before writing its fixed records.
        let sent = child.stdin.take().ok_or(Error::Manifest)?.write_all(&data);
        drop(data);
        let output = child.wait_with_output()?;
        if !output.status.success() {
            return Err(Error::Manifest);
        }
        sent?;
        Self::from_plan(&output.stdout)
    }

    // Internal fixed-width bridge, never a wire format. It accepts only integers
    // and raw bytes so a path can never be supplied by the plan.
    fn from_plan(mut plan: &[u8]) -> Result<Self, Error> {
        fn take<const N: usize>(input: &mut &[u8]) -> Result<[u8; N], Error> {
            let mut out = [0; N];
            input.read_exact(&mut out).map_err(|_| Error::Manifest)?;
            Ok(out)
        }
        let format = u32::from_le_bytes(take(&mut plan)?);
        let size = u64::from_le_bytes(take(&mut plan)?);
        let sha256 = take(&mut plan)?;
        let count = u32::from_le_bytes(take(&mut plan)?) as usize;
        if count > MAX_PARTS || plan.len() != count * 101 {
            return Err(Error::Manifest);
        }
        let mut parts = Vec::with_capacity(count);
        for _ in 0..count {
            parts.push(Part {
                index: u32::from_le_bytes(take(&mut plan)?),
                offset: u64::from_le_bytes(take(&mut plan)?),
                length: u32::from_le_bytes(take(&mut plan)?),
                stored: u32::from_le_bytes(take(&mut plan)?),
                codec: match take::<1>(&mut plan)?[0] {
                    0 => Codec::Identity,
                    1 => Codec::Gzip,
                    _ => return Err(Error::Manifest),
                },
                checksum: take(&mut plan)?,
                sha256: take(&mut plan)?,
                key: take(&mut plan)?,
            });
        }
        let result = Self {
            format,
            size,
            sha256,
            parts,
        };
        result.validate()?;
        Ok(result)
    }

    /// Verify each intersecting frame before writing to a **private** sink.
    /// A range uses an exclusive end. `None` verifies the entire asset.
    /// The caller must discard the sink on any error, including a final digest
    /// mismatch. Use [`Self::restore`] for no-clobber file publication.
    pub fn read_into(
        &self,
        store: &dyn BlobStore,
        range: Option<Range<u64>>,
        sink: &mut dyn Write,
    ) -> Result<Integrity, Error> {
        self.validate()?;
        if range
            .as_ref()
            .is_some_and(|r| r.is_empty() || r.end > self.size)
        {
            return Err(Error::Range);
        }
        let mut digest = if range.is_none() {
            Some(Digest::new()?)
        } else {
            None
        };
        let requested = range.unwrap_or(0..self.size);
        for part in &self.parts {
            if part.offset >= requested.end {
                break;
            }
            let end = part.offset + part.length as u64; // validate checked this sum
            if end <= requested.start {
                continue;
            }
            let data = part.read(store)?;
            if let Some(hash) = &mut digest {
                hash.update(&data)?;
            }
            let start = requested.start.saturating_sub(part.offset) as usize;
            let limit = (requested.end.min(end) - part.offset) as usize;
            sink.write_all(&data[start..limit])?;
        }
        if let Some(hash) = digest {
            if hash.finish()? != self.sha256 {
                return Err(Error::WholeChecksum);
            }
            Ok(Integrity::Whole)
        } else {
            Ok(Integrity::Frames)
        }
    }

    /// Stage under a private destination directory, verify, sync, then create
    /// the destination by hard link. An existing destination is never replaced.
    /// Requires a filesystem that supports hard links.
    pub fn restore(
        &self,
        store: &dyn BlobStore,
        range: Option<Range<u64>>,
        destination: impl AsRef<Path>,
    ) -> Result<Integrity, Error> {
        let destination = destination.as_ref();
        let mut nonce = [0; 16];
        File::open("/dev/urandom")?.read_exact(&mut nonce)?;
        let path =
            destination.with_file_name(format!(".bv-{:032x}.part", u128::from_ne_bytes(nonce)));
        let mut file = OpenOptions::new()
            .write(true)
            .mode(0o600)
            .create_new(true)
            .open(&path)?;
        let stage = Staged(path);
        let integrity = self.read_into(store, range, &mut file)?;
        file.sync_all()?;
        drop(file);
        fs::hard_link(&stage.0, destination)?;
        Ok(integrity)
    }
}

/// A seekable offline snapshot. Only the current verified frame stays cached.
/// This adapter provides frame integrity, including after sequential reads.
/// Use [`Manifest::restore`] for whole-file integrity.
pub struct VerifiedFile<'a> {
    manifest: &'a Manifest,
    store: &'a dyn BlobStore,
    position: u64,
    cached: Option<(usize, Vec<u8>)>,
}
impl Manifest {
    /// Validate once and expose the snapshot to a `Read + Seek` consumer.
    /// No objects are touched until the first nonempty read.
    pub fn file<'a>(&'a self, store: &'a dyn BlobStore) -> Result<VerifiedFile<'a>, Error> {
        self.validate()?;
        Ok(VerifiedFile {
            manifest: self,
            store,
            position: 0,
            cached: None,
        })
    }
}
impl Read for VerifiedFile<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.position >= self.manifest.size || buf.is_empty() {
            return Ok(0);
        }
        let parts = &self.manifest.parts;
        // Validation guarantees full coverage and an offset of zero.
        let index = parts.partition_point(|p| p.offset <= self.position) - 1;
        let part = &parts[index];
        if self.cached.as_ref().is_none_or(|(i, _)| *i != index) {
            self.cached = None;
            let decoded = part.read(self.store).map_err(|e| match e {
                Error::Io(e) => e,
                _ => io::Error::new(io::ErrorKind::InvalidData, e),
            })?;
            self.cached = Some((index, decoded));
        }
        let (_, data) = self.cached.as_ref().ok_or(io::ErrorKind::InvalidData)?;
        let mut remaining = &data[(self.position - part.offset) as usize..];
        let n = remaining.read(buf)?;
        self.position += n as u64;
        Ok(n)
    }
}
impl io::Seek for VerifiedFile<'_> {
    fn seek(&mut self, to: io::SeekFrom) -> io::Result<u64> {
        self.position = match to {
            io::SeekFrom::Start(n) => Some(n),
            io::SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
            io::SeekFrom::End(delta) => self.manifest.size.checked_add_signed(delta),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.position)
    }
}
impl VerifiedFile<'_> {
    /// Locate a plain Parquet footer using verified leading and trailing bytes.
    /// The file position ends at EOF. No metadata or column contents are parsed.
    /// The application must enforce its own metadata allocation limit before
    /// handing the returned range to a Parquet library. Encrypted PARE is refused.
    pub fn parquet_footer_range(&mut self) -> Result<Range<u64>, Error> {
        use io::{Seek, SeekFrom};
        let size = self.manifest.size;
        if size < 13 {
            return Err(Error::Parquet);
        }
        let mut magic = [0; 4];
        self.rewind()?;
        self.read_exact(&mut magic)?;
        if &magic != b"PAR1" {
            return Err(Error::Parquet);
        }
        self.seek(SeekFrom::End(-8))?;
        let mut length = [0; 4];
        self.read_exact(&mut length)?;
        self.read_exact(&mut magic)?;
        let n = u32::from_le_bytes(length) as u64;
        if &magic != b"PAR1" || n == 0 || n > size - 12 {
            return Err(Error::Parquet);
        }
        Ok((size - 8 - n)..(size - 8))
    }
}
