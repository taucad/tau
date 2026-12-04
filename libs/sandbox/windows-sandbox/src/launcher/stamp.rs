//! The launcher's protocol number as the executable carries it: one fixed-width ASCII stamp,
//! `tau-sandbox-launcher-protocol=` and ten decimal digits, read at run time. It is always
//! [`PROTOCOL`](crate::protocol::PROTOCOL) as built. The stamp exists so the WIN-X64 conformance row C01 can make a
//! launcher one protocol ahead of, or behind, the installed component from the very build under test, by rewriting
//! those ten digits in a copy (`windows-launcher-protocol.conformance.fixture.ts`), instead of building another
//! executable. A launcher runs as the person, so what it claims grants nothing: the component checks the number again
//! when its runner starts.

use crate::protocol::PROTOCOL;

const PREFIX: &[u8] = b"tau-sandbox-launcher-protocol=";
const DIGITS: usize = 10;
const LENGTH: usize = PREFIX.len() + DIGITS;

const fn stamp() -> [u8; LENGTH] {
    let mut out = [b'0'; LENGTH];
    let mut index = 0;
    while index < PREFIX.len() {
        out[index] = PREFIX[index];
        index += 1;
    }
    let mut number = PROTOCOL;
    let mut index = LENGTH;
    while index > PREFIX.len() {
        index -= 1;
        out[index] = b'0' + (number % 10) as u8;
        number /= 10;
    }
    out
}

#[used]
static STAMP: [u8; LENGTH] = stamp();

/// The digits of a stamp; `None` for anything but ten ASCII digits that fit a `u32`.
fn digits(stamp: &[u8; LENGTH]) -> Option<u32> {
    let digits = &stamp[PREFIX.len()..];
    if !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse().ok()
}

/// This launcher's protocol, read from its stamp so that it is the executable's bytes, not a constant folded into the
/// code, that decide it. A damaged stamp reads as 0, which every component refuses as `app-outdated`.
pub fn launcher_protocol() -> u32 {
    // SAFETY: a plain read of an immutable static; volatile so the stamp in the image is what is read.
    let stamp = unsafe { std::ptr::read_volatile(&raw const STAMP) };
    digits(&stamp).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stamp_is_the_protocol_as_built() {
        assert_eq!(launcher_protocol(), PROTOCOL);
        assert_eq!(&STAMP[..PREFIX.len()], PREFIX);
        assert_eq!(STAMP.len(), 40);
        assert_eq!(&STAMP[PREFIX.len()..], format!("{PROTOCOL:010}").as_bytes());
    }

    #[test]
    fn a_damaged_stamp_has_no_protocol() {
        let mut stamp = stamp();
        stamp[LENGTH - 1] = b'x';
        assert_eq!(digits(&stamp), None);
        let mut stamp = super::stamp();
        stamp[PREFIX.len()..].copy_from_slice(b"9999999999");
        assert_eq!(digits(&stamp), None);
        stamp[PREFIX.len()..].copy_from_slice(b"0000000002");
        assert_eq!(digits(&stamp), Some(2));
    }
}
