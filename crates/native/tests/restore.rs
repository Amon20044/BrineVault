#![cfg(any(target_os = "macos", target_os = "linux"))]
use brinevault::{BlobStore, Codec, Error, Integrity, Manifest, Part, sha256};
use std::{
    cell::RefCell,
    io::{self, Cursor, Read},
};
const HELLO: &[u8] = &[
    31, 139, 8, 0, 0, 0, 0, 0, 0, 19, 203, 72, 205, 201, 201, 7, 0, 134, 166, 16, 54, 5, 0, 0, 0,
];
struct Source(Vec<Vec<u8>>, RefCell<Vec<u8>>);
impl BlobStore for Source {
    fn open(&self, key: &[u8; 16]) -> io::Result<Box<dyn Read + '_>> {
        self.1.borrow_mut().push(key[0]);
        let data = self.0.get(key[0] as usize).ok_or(io::ErrorKind::NotFound)?;
        Ok(Box::new(Cursor::new(data)))
    }
}
fn fixture() -> (Manifest, Source) {
    let digest = |b: &[u8]| sha256(b).unwrap();
    let first = Part {
        index: 0,
        offset: 0,
        key: [0; 16],
        codec: Codec::Gzip,
        length: 5,
        stored: 25,
        checksum: digest(HELLO),
        sha256: digest(b"hello"),
    };
    let second = Part {
        index: 1,
        offset: 5,
        key: [1; 16],
        codec: Codec::Identity,
        length: 5,
        stored: 5,
        checksum: digest(b"world"),
        sha256: digest(b"world"),
    };
    (
        Manifest {
            format: 1,
            size: 10,
            sha256: digest(b"helloworld"),
            parts: vec![first, second],
        },
        Source(vec![HELLO.to_vec(), b"world".to_vec()], RefCell::default()),
    )
}
#[test]
fn b01_b02_mixed_golden_and_ranges() {
    let (m, s) = fixture();
    let mut out = vec![];
    assert_eq!(m.read_into(&s, None, &mut out).unwrap(), Integrity::Whole);
    assert_eq!(out, b"helloworld");
    for start in 0..10 {
        for end in start + 1..=10 {
            out.clear();
            s.1.borrow_mut().clear();
            assert_eq!(
                m.read_into(&s, Some(start..end), &mut out).unwrap(),
                Integrity::Frames
            );
            assert_eq!(out, b"helloworld"[start as usize..end as usize]);
            assert_eq!(s.1.borrow().len(), if start < 5 && end > 5 { 2 } else { 1 });
        }
    }
}
#[test]
fn b03_no_unverified_frame_is_written() {
    for index in 0..HELLO.len() {
        let (mut m, mut s) = fixture();
        s.0[0][index] ^= 1;
        let mut out = vec![];
        assert!(matches!(
            m.read_into(&s, None, &mut out),
            Err(Error::StoredChecksum)
        ));
        assert!(out.is_empty());
        m.parts[0].checksum = sha256(&s.0[0]).unwrap();
        if [0, 1, 2, 17, 21].contains(&index) {
            assert!(matches!(
                m.read_into(&s, None, &mut out),
                Err(Error::Decode)
            ));
            assert!(out.is_empty());
        }
    }
}
#[test]
fn b04_validation_precedes_object_reads() {
    let (m, s) = fixture();
    for bad in [0, 6, u64::MAX] {
        let mut invalid = m.clone();
        invalid.parts[1].offset = bad;
        assert!(matches!(
            invalid.read_into(&s, None, &mut io::sink()),
            Err(Error::Manifest)
        ));
    }
    for bad in [0..0, 0..11, 11..u64::MAX, 10..10] {
        assert!(matches!(
            m.read_into(&s, Some(bad), &mut io::sink()),
            Err(Error::Range)
        ));
    }
    assert!(s.1.borrow().is_empty());
}

#[test]
fn c03_parquet_seek_only_loads_verified_header_and_footer() {
    use std::io::{Seek, SeekFrom};
    // A layout fixture, deliberately not a Thrift schema or a table.
    let parts = vec![
        b"PAR1data".to_vec(),
        b"untouched".to_vec(),
        b"footer\x06\0\0\0PAR1".to_vec(),
    ];
    let s = Source(parts, RefCell::default());
    let mut m = Manifest {
        format: 1,
        size: 0,
        sha256: sha256(&s.0.concat()).unwrap(),
        parts: vec![],
    };
    for (i, p) in s.0.iter().enumerate() {
        let digest = sha256(p).unwrap();
        m.parts.push(Part {
            index: i as u32,
            offset: m.size,
            length: p.len() as u32,
            stored: p.len() as u32,
            key: [i as u8; 16],
            codec: Codec::Identity,
            checksum: digest,
            sha256: digest,
        });
        m.size += p.len() as u64;
    }
    let mut f = m.file(&s).unwrap();
    assert_eq!(f.parquet_footer_range().unwrap(), 17..23);
    f.seek(SeekFrom::Start(17)).unwrap();
    let mut buf = [0; 6];
    f.read_exact(&mut buf).unwrap();
    assert_eq!(&buf, b"footer");
    assert_eq!(*s.1.borrow(), [0, 2]);
    assert!(f.seek(SeekFrom::Current(i64::MIN)).is_err());
    assert_eq!(f.stream_position().unwrap(), 23);
    f.seek(SeekFrom::End(2)).unwrap();
    assert_eq!(f.read(&mut buf).unwrap(), 0);
    f.seek(SeekFrom::Start(6)).unwrap();
    f.read_exact(&mut buf).unwrap();
    assert_eq!(&buf, b"taunto");
    assert!(matches!(
        fixture()
            .0
            .file(&fixture().1)
            .unwrap()
            .parquet_footer_range(),
        Err(Error::Parquet)
    ));
}

#[test]
fn b04_gzip_limits_and_trailing_data() {
    for length in [1, 4, 6, brinevault::MAX_FRAME] {
        let (mut m, s) = fixture();
        m.parts.truncate(1);
        m.parts[0].length = length;
        m.size = length.into();
        let mut out = Vec::new();
        assert!(matches!(
            m.read_into(&s, None, &mut out),
            Err(Error::Decode)
        ));
        assert!(out.is_empty());
    }
    let (mut m, mut s) = fixture();
    s.0[0].extend_from_slice(HELLO);
    m.parts[0].stored *= 2;
    m.parts[0].checksum = sha256(&s.0[0]).unwrap();
    assert!(matches!(
        m.read_into(&s, None, &mut io::sink()),
        Err(Error::Decode)
    ));
}

#[test]
fn f01_bounded_manifest_mutations_and_random_seeks() {
    use std::io::{Seek, SeekFrom};
    let (m, s) = fixture();
    let mut seed = 0x12345678_u32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed
    };
    let mut file = m.file(&s).unwrap();
    for _ in 0..10000 {
        let mut bad = m.clone();
        match next() % 6 {
            0 => bad.parts[0].offset = next() as u64 + 1,
            1 => bad.parts[0].length = next() | 0x80000000,
            2 => bad.parts[1].index = next() | 0x80000000,
            3 => bad.parts[1].stored = next() | 0x80000000,
            4 => bad.format = next() | 0x80000000,
            _ => bad.size = (next() as u64) << 32,
        }
        assert!(matches!(bad.validate(), Err(Error::Manifest)));
        let start = (next() % 13) as usize;
        let max = (next() % 12) as usize;
        file.seek(SeekFrom::Start(start as u64)).unwrap();
        let mut buf = [0; 12];
        let n = file.read(&mut buf[..max]).unwrap();
        assert!(n <= max);
        let expected = b"helloworld";
        assert_eq!(&buf[..n], &expected[start.min(10)..start.min(10) + n]);
        assert_eq!(n == 0, start >= 10 || max == 0);
    }
}
