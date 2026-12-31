//! The proof of a frame: HMAC with SHA-256 over every byte before it, cut to 16 bytes. And the sum of a program, the first 16
//! bytes of its SHA-256.
//!
//! The proofs read this file and have no `sha2`, so what calls it stands behind `cfg(not(kani))`. There a harness gives its
//! own [`Cipher`], which may answer anything.

pub type Key = [u8; 32];
/// A proof of a frame, or the sum of a program.
pub type Sum = [u8; 16];

/// The two functions that nothing here can prove. Only this crate can name one, so nobody else can hand in a false one.
pub(crate) trait Cipher {
    /// HMAC with SHA-256 over the parts, one after the other.
    fn hmac(&self, key: &Key, parts: &[&[u8]]) -> [u8; 32];
    /// The first 16 bytes of SHA-256.
    fn sum(&self, bytes: &[u8]) -> Sum;
}

pub(crate) fn cut(whole: [u8; 32]) -> Sum {
    let mut first = [0; 16];
    let mut at = 0;
    while at < 16 {
        first[at] = whole[at];
        at += 1;
    }
    first
}

/// Whether two are the same, in the same time wherever they differ.
pub(crate) fn is_same(a: &Sum, b: &Sum) -> bool {
    let mut different = 0;
    let mut at = 0;
    while at < 16 {
        different |= a[at] ^ b[at];
        at += 1;
    }
    different == 0
}

#[cfg(not(kani))]
pub(crate) struct Sha;

#[cfg(not(kani))]
impl Cipher for Sha {
    fn hmac(&self, key: &Key, parts: &[&[u8]]) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        let (mut inner, mut outer) = ([0x36u8; 64], [0x5cu8; 64]);
        for (at, byte) in key.iter().enumerate() {
            inner[at] ^= byte;
            outer[at] ^= byte;
        }
        let mut within = Sha256::new_with_prefix(inner);
        for part in parts {
            within.update(part);
        }
        Sha256::new_with_prefix(outer).chain_update(within.finalize()).finalize().into()
    }

    fn sum(&self, bytes: &[u8]) -> Sum {
        use sha2::{Digest, Sha256};
        cut(Sha256::digest(bytes).into())
    }
}

/// The sum that names a program: over the bytes that `table::write` gives.
#[cfg(not(kani))]
pub fn sum(bytes: &[u8]) -> Sum {
    Sha.sum(bytes)
}
