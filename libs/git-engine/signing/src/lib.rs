//! Signatures on Git versions, in the two OpenPGP forms of the Git persistence charter (GD5).
//!
//! No private key ever comes here. Making a signature takes two steps: this crate says which bytes to sign, the owner of
//! the key signs them (on Apple devices the Secure Enclave), and this crate puts the answer in its packet. Checking is
//! the same in reverse: [`signature::read`] says which key must have signed which bytes, and the caller's cryptography
//! says whether it did. So the same code serves a phone and a server, and each uses the best cryptography it has.
//!
//! | | A version | A seal |
//! | --- | --- | --- |
//! | OpenPGP | version 4, [RFC 9580](https://www.rfc-editor.org/rfc/rfc9580) | version 6, [RFC 9980](https://www.rfc-editor.org/rfc/rfc9980) |
//! | Algorithm | ECDSA on P-256 with SHA-256 | ML-DSA-65 and Ed25519 with SHA-512, both required |

pub mod armor;
pub mod certificate;
pub mod commit;
pub mod device;
pub mod key;
mod packet;
#[cfg(kani)]
mod proofs;
pub mod rules;
pub mod seal;
pub mod signature;

/// Why something could not be read. Nothing in this crate panics on input from outside.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// It ends too early, or a length in it is wrong.
    Damaged,
    /// Well formed, perhaps, but not one of the forms this crate makes. Another tool may have made it.
    NotOurs,
    /// The caller gave a value of the wrong size.
    WrongSize,
}

impl std::fmt::Display for Problem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Problem::Damaged => "the signature is damaged",
            Problem::NotOurs => "the signature has a form that is not known here",
            Problem::WrongSize => "a key or signature has the wrong size",
        })
    }
}

impl std::error::Error for Problem {}

/// Small letters, as Git writes names.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
