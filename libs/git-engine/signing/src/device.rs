//! How a device joins an account's list of signing devices (`/v1/account/signing-devices`).

use crate::key::Key;

/// The bytes each private key signs, so that nobody can pass off another person's public keys as their own. The key of
/// versions signs them with ECDSA and SHA-256; Ed25519 and ML-DSA-65 sign them as they are.
///
/// They can be mistaken for no signature of this crate: what is signed for a version ends in a binary trailer, and what
/// is signed for a seal is 64 bytes long.
pub fn statement(account: &str, version: &Key, seal: &Key) -> Vec<u8> {
    let (version, seal) = (crate::hex(&version.fingerprint()), crate::hex(&seal.fingerprint()));
    format!("Tau signing device 1\naccount {account}\nversion-key {version}\nseal-key {seal}\n").into_bytes()
}
