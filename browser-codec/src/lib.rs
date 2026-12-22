//! Single-member gzip frames for the BrineVault v1 worker.
//! The host supplies only lengths, never pointers or allocation sizes.
use flate2::bufread::GzDecoder;
use std::cell::RefCell;
use std::io::Read;

const OUTPUT_LIMIT: usize = 1 << 20;
const INPUT_LIMIT: usize = OUTPUT_LIMIT + 65536;
const INVALID: i32 = -1;
const EXPANSION: i32 = -2;
const LIMIT: i32 = -3;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = RefCell::new(vec![0; INPUT_LIMIT]);
    static OUTPUT: RefCell<Vec<u8>> = RefCell::new(vec![0; OUTPUT_LIMIT]);
}

/// Offset of input scratch space. The worker copies one compressed member here.
#[unsafe(no_mangle)]
pub extern "C" fn bv_input() -> *mut u8 {
    INPUT.with_borrow_mut(|bytes| bytes.as_mut_ptr())
}

/// Offset of output scratch space. Read only after a successful bv_gzip call.
#[unsafe(no_mangle)]
pub extern "C" fn bv_output() -> *const u8 {
    OUTPUT.with_borrow(|bytes| bytes.as_ptr())
}

fn member(input: &[u8], output: &mut [u8]) -> i32 {
    let mut decoder = GzDecoder::new(input);
    if decoder.read_exact(output).is_err() {
        return INVALID;
    }
    // Force CRC32 and ISIZE validation at EOF. One extra byte proves an
    // expansion violation, even for a member with a dishonest trailer.
    match decoder.read(&mut [0]) {
        Ok(0) if decoder.into_inner().is_empty() => output.len() as i32,
        Ok(0) | Err(_) => INVALID,
        Ok(_) => EXPANSION,
    }
}

/// Decode one member into a fixed buffer. Return the exact length or a negative error.
#[unsafe(no_mangle)]
pub extern "C" fn bv_gzip(stored: usize, expected: usize) -> i32 {
    if stored == 0 || stored > INPUT_LIMIT || expected > OUTPUT_LIMIT {
        return LIMIT;
    }
    INPUT.with_borrow(|src| {
        OUTPUT.with_borrow_mut(|dst| member(&src[..stored], &mut dst[..expected]))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;

    #[test]
    fn bounded_complete_member() -> std::io::Result<()> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(b"vault")?;
        let mut frame = encoder.finish()?;
        let mut out = [0; 5];
        assert_eq!(member(&frame, &mut out), 5);
        assert_eq!(&out, b"vault");
        assert_eq!(member(&frame, &mut out[..4]), EXPANSION);
        assert_eq!(member(&frame, &mut [0; 6]), INVALID);
        frame.push(0);
        assert_eq!(member(&frame, &mut out), INVALID);
        frame.truncate(frame.len() - 2);
        assert_eq!(member(&frame, &mut out), INVALID);
        assert_eq!(bv_gzip(INPUT_LIMIT + 1, 5), LIMIT);
        assert_eq!(bv_gzip(10, OUTPUT_LIMIT + 1), LIMIT);
        Ok(())
    }
}
