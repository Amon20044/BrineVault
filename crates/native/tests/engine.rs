#![cfg(bv_native)]
use brinevault::{MAX_FRAME, MAX_STORED, sha256};
use std::{
    io::{Read, Write},
    process::{Child, Command, Stdio},
};

struct Process(Child);
struct Reply {
    status: u8,
    codec: u8,
    plain: [u8; 32],
    stored: [u8; 32],
    body: Vec<u8>,
}
impl Process {
    fn start() -> Self {
        Self(
            Command::new(env!("CARGO_BIN_EXE_bv-engine"))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        )
    }
    fn call(&mut self, op: u8, data: &[u8], expected: u32) -> Reply {
        let input = self.0.stdin.as_mut().unwrap();
        input.write_all(&[op]).unwrap();
        input.write_all(&(data.len() as u32).to_le_bytes()).unwrap();
        input.write_all(&expected.to_le_bytes()).unwrap();
        input.write_all(data).unwrap();
        input.flush().unwrap();
        let out = self.0.stdout.as_mut().unwrap();
        let mut header = [0; 70];
        out.read_exact(&mut header).unwrap();
        let n = u32::from_le_bytes(header[2..6].try_into().unwrap());
        assert!(n <= MAX_STORED);
        let mut body = vec![0; n as usize];
        out.read_exact(&mut body).unwrap();
        Reply {
            status: header[0],
            codec: header[1],
            plain: header[6..38].try_into().unwrap(),
            stored: header[38..].try_into().unwrap(),
            body,
        }
    }
    fn finish(mut self) {
        drop(self.0.stdin.take());
        let out = self.0.wait_with_output().unwrap();
        assert!(out.status.success());
        assert!(out.stderr.is_empty() && out.stdout.is_empty());
    }
}

#[test]
fn native_engine_stream_and_exact_hashes() {
    let mut p = Process::start();
    assert_eq!(p.call(5, &[], 0).status, 0);
    let part = vec![b'a'; MAX_FRAME as usize];
    let zipped = p.call(1, &part, 0);
    assert_eq!((zipped.status, zipped.codec), (0, 1));
    assert_eq!(zipped.plain, sha256(&part).unwrap());
    assert_eq!(zipped.stored, sha256(&zipped.body).unwrap());
    assert!(zipped.body.len() < part.len() / 10);
    let tail = p.call(1, b"tail", 0);
    assert_eq!((tail.status, tail.codec), (0, 0));
    assert_eq!(tail.body, b"tail");
    assert_eq!(tail.plain, tail.stored);
    let mut complete = part.clone();
    complete.extend(b"tail");
    let whole = p.call(4, &[], 0);
    assert!(whole.body.is_empty());
    assert_eq!(whole.plain, sha256(&complete).unwrap());
    assert_eq!(p.call(5, &[], 0).status, 0);
    let decoded = p.call(2, &zipped.body, MAX_FRAME);
    assert_eq!(decoded.body, part);
    assert_eq!((decoded.status, decoded.codec), (0, 1));
    assert_eq!(decoded.stored, zipped.stored);
    assert_eq!(decoded.plain, zipped.plain);
    assert_eq!(p.call(3, b"tail", 4).body, b"tail");
    assert_eq!(p.call(4, &[], 0).plain, whole.plain);
    let forced = p.call(0, &part, 0);
    assert_eq!(forced.codec, 0);
    assert_eq!(forced.body, part);
    p.finish();
}

#[test]
fn native_engine_invalidates_failed_hash_and_resets_between_files() {
    let mut p = Process::start();
    let gzip = include_bytes!("golden/objects/00000000000000000000000000000000");
    for (op, data, expected) in [
        (2, gzip.as_slice(), 4),
        (2, b"truncated", 5),
        (3, b"a", 2),
        (3, b"a", u32::MAX),
        (125, b"unknown", 0),
        (4, b"unexpected", 0),
    ] {
        assert_eq!(p.call(5, &[], 0).status, 0);
        let error = p.call(op, data, expected);
        assert_eq!(error.status, 1);
        assert_eq!(error.plain, [0; 32]);
        assert_eq!(error.stored, [0; 32]);
        assert!(error.body.is_empty());
        assert_eq!(p.call(4, &[], 0).status, 1);
    }
    assert_eq!(p.call(5, &[], 0).status, 0);
    assert_eq!(p.call(2, gzip, 5).body, b"hello");
    assert_eq!(p.call(5, &[], 0).status, 0);
    assert_eq!(p.call(4, &[], 0).plain, sha256(&[]).unwrap());
    p.finish();
}

#[test]
fn native_engine_refuses_oversize_without_draining_body() {
    let mut p = Process::start();
    let input = p.0.stdin.as_mut().unwrap();
    input.write_all(&[2]).unwrap();
    input.write_all(&u32::MAX.to_le_bytes()).unwrap();
    input.write_all(&1u32.to_le_bytes()).unwrap();
    let out = p.0.wait_with_output().unwrap();
    assert!(!out.status.success());
    assert!(out.stderr.is_empty());
    assert_eq!(out.stdout.len(), 70);
    assert_eq!(out.stdout[0], 1);
}

#[test]
fn native_engine_seeded_frames_alternate_without_state_leaks() {
    let mut p = Process::start();
    let mut state = 721903_u32;
    let mut next = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        (state >> 24) as u8
    };
    // The largest incompressible candidate must fit the codec scratch space
    // and select identity without returning bytes from a prior request.
    let noisy: Vec<u8> = (0..MAX_FRAME).map(|_| next()).collect();
    let fallback = p.call(1, &noisy, 0);
    assert_eq!((fallback.status, fallback.codec), (0, 0));
    assert_eq!(fallback.body, noisy);
    assert_eq!(fallback.plain, sha256(&noisy).unwrap());
    for i in 0..1000 {
        let len = 128 + usize::from(next()) * 4;
        let mut raw = vec![next(); len];
        let noise = if i % 3 == 0 { len } else { i % 32 };
        for b in &mut raw[..noise] {
            *b = next();
        }
        let expected = sha256(&raw).unwrap();
        for op in [0, 1] {
            let stored = p.call(op, &raw, 0);
            assert_eq!(stored.status, 0);
            assert_eq!(stored.plain, expected);
            assert_eq!(stored.stored, sha256(&stored.body).unwrap());
            let decode = match stored.codec {
                0 => {
                    assert_eq!(stored.body, raw);
                    3
                }
                1 => {
                    assert_eq!(op, 1);
                    assert!(raw.len() - stored.body.len() - 8 >= 32.max((len * 3).div_ceil(100)));
                    2
                }
                _ => panic!("unknown codec"),
            };
            let decoded = p.call(decode, &stored.body, len as u32);
            assert_eq!(decoded.status, 0);
            assert_eq!(decoded.body, raw);
            assert_eq!(decoded.plain, expected);
            assert_eq!(decoded.stored, stored.stored);
        }
    }
    p.finish();
}
