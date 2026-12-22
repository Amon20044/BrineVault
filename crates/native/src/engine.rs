//! A sequential, backpressured codec session. The owner must serialize callers
//! across a file's reset, frames and finish operations.
use crate::{
    Codec, Error, MAX_FRAME, MAX_STORED, sha256,
    system::{self, Digest},
};
use std::io::{self, Read, Write};

const HEADER: usize = 70;
const FAILED: [u8; HEADER] = {
    let mut header = [0; HEADER];
    header[0] = 1;
    header
};

struct Engine {
    compressed: Vec<u8>,
    decoded: Vec<u8>,
    file: Option<Digest>,
}

fn worth_storing(raw: usize, stored: usize) -> bool {
    // Integer ceiling implements savings >= max(32 bytes, 3%), after overhead.
    raw >= stored + 8 + 32.max((raw * 3).div_ceil(100))
}

impl Engine {
    fn new() -> Self {
        Self {
            compressed: vec![0; MAX_STORED as usize],
            decoded: vec![0; MAX_FRAME as usize + 1],
            file: None,
        }
    }

    fn process<'a>(
        &'a mut self,
        op: u8,
        input: &'a [u8],
        expected: u32,
    ) -> Result<([u8; HEADER], &'a [u8]), Error> {
        let mut header = [0; HEADER];
        if op == 4 || op == 5 {
            if !input.is_empty() || expected != 0 {
                return Err(Error::Manifest);
            }
            if op == 5 {
                self.file = Some(Digest::new()?);
            } else {
                let hash = self.file.take().ok_or(Error::Manifest)?.finish()?;
                header[6..38].copy_from_slice(&hash);
            }
            return Ok((header, &[]));
        }
        if input.is_empty() {
            return Err(Error::Manifest);
        }
        let (codec, raw, stored) = match op {
            0 | 1 if input.len() <= MAX_FRAME as usize => {
                // No valid gzip member can meet this policy below 40 bytes.
                let candidate = if op == 1 && input.len() > 40 {
                    let n = system::gzip_into(input, &mut self.compressed)?;
                    worth_storing(input.len(), n).then_some(&self.compressed[..n])
                } else {
                    None
                };
                if let Some(encoded) = candidate {
                    system::gunzip_into(encoded, &mut self.decoded[..input.len() + 1])?;
                    if &self.decoded[..input.len()] != input {
                        return Err(Error::Encode);
                    }
                    (Codec::Gzip, input, encoded)
                } else {
                    (Codec::Identity, input, input)
                }
            }
            2 if (1..=MAX_FRAME).contains(&expected) => {
                let n = expected as usize;
                system::gunzip_into(input, &mut self.decoded[..n + 1])?;
                (Codec::Gzip, &self.decoded[..n], input)
            }
            3 if (1..=MAX_FRAME).contains(&expected) && input.len() == expected as usize => {
                (Codec::Identity, input, input)
            }
            _ => return Err(Error::Manifest),
        };
        let raw_digest = sha256(raw)?;
        let stored_digest = if codec == Codec::Identity {
            raw_digest
        } else {
            sha256(stored)?
        };
        if let Some(file) = &mut self.file {
            file.update(raw)?;
        }
        let body = if op < 2 { stored } else { raw };
        header[1] = codec as u8;
        header[2..6].copy_from_slice(&(body.len() as u32).to_le_bytes());
        header[6..38].copy_from_slice(&raw_digest);
        header[38..70].copy_from_slice(&stored_digest);
        Ok((header, body))
    }
}

fn fail(output: &mut dyn Write) -> io::Result<()> {
    output.write_all(&FAILED)?;
    output.flush()
}

/// Run a private binary frame session until clean EOF. See `docs/native.md`
/// for the transport contract. A bad frame cancels any active file digest.
/// A truncated or oversized message also ends the session with an I/O error.
/// No frame processing starts until the complete request has arrived.
pub fn serve_engine(input: &mut dyn Read, output: &mut dyn Write) -> io::Result<()> {
    let mut engine = Engine::new();
    let mut buffer = vec![0; MAX_STORED as usize];
    let mut header = [0; 9];
    loop {
        match input.read_exact(&mut header[..1]) {
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            other => other?,
        }
        if let Err(error) = input.read_exact(&mut header[1..]) {
            fail(output)?;
            return Err(error);
        }
        let [op, a, b, c, d, e, f, g, h] = header;
        let n = u32::from_le_bytes([a, b, c, d]) as usize;
        let expected = u32::from_le_bytes([e, f, g, h]);
        let Some(frame) = buffer.get_mut(..n) else {
            fail(output)?;
            return Err(io::ErrorKind::InvalidData.into());
        };
        if let Err(error) = input.read_exact(frame) {
            fail(output)?;
            return Err(error);
        }
        match engine.process(op, frame, expected) {
            Ok((reply, body)) => {
                output.write_all(&reply)?;
                output.write_all(body)?;
                output.flush()?;
            }
            Err(_) => {
                engine.file = None;
                fail(output)?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn savings_include_eight_bytes_and_round_up_fractional_thresholds() {
        assert!(worth_storing(100, 60));
        assert!(!worth_storing(100, 61));
        assert!(worth_storing(2000, 1932));
        assert!(!worth_storing(2001, 1933));
        assert!(worth_storing(2001, 1932));
        assert!(!worth_storing(41, 100));
    }
    #[test]
    fn partial_request_fails_with_only_a_zeroed_error_header() {
        for bytes in [&[1, 2, 3][..], &[0, 2, 0, 0, 0, 0, 0, 0, 0, 1][..]] {
            let mut out = vec![];
            assert!(serve_engine(&mut &bytes[..], &mut out).is_err());
            assert_eq!(out, FAILED);
        }
    }
}
