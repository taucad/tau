//! Signatures on versions and seals, for the app: which bytes a key has to sign, and what becomes of the answer.
//! The forms are `libs/git-engine/signing`'s. The keys stay in Swift, which asks the Secure Enclave.

use std::sync::Arc;

use tau_git_signing::key::Key;
use tau_git_signing::seal::{self, Seal};
use tau_git_signing::signature::{self, Draft};
use tau_git_signing::{Problem, certificate, commit, device, hex};

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum SigningError {
    #[error("The signature could not be made.")]
    Form,
}

impl From<Problem> for SigningError {
    fn from(_: Problem) -> Self {
        SigningError::Form
    }
}

/// The public halves of a device's keys.
#[derive(uniffi::Object)]
pub struct DeviceKeys {
    version: Key,
    seal: Key,
}

#[uniffi::export]
impl DeviceKeys {
    /// `made` is in seconds since 1970. `version` is P-256's two coordinates, `seal` is Ed25519 followed by ML-DSA-65.
    #[uniffi::constructor]
    pub fn new(made: u32, version: &[u8], seal: &[u8]) -> Result<Arc<Self>, SigningError> {
        if version.len() == seal.len() {
            return Err(SigningError::Form);
        }
        Ok(Arc::new(DeviceKeys { version: Key::from_raw(made, version)?, seal: Key::from_raw(made, seal)? }))
    }

    /// Names the device on the account's list, and its branch of seals.
    pub fn id(&self) -> String {
        hex(&self.seal.fingerprint())
    }

    /// What every key signs so that the device joins an account.
    pub fn statement(&self, account: &str) -> Vec<u8> {
        device::statement(account, &self.version, &self.seal)
    }

    /// The key of versions as other tools take it. `who` is a name and an address, such as `Ada <ada@example.com>`.
    pub fn certificate(&self, who: &str, at: u32) -> Arc<Unsigned> {
        Arc::new(Unsigned::Certificate(certificate::request(&self.version, who, at, [0; signature::SALT])))
    }

    /// A commit's content without a signature.
    pub fn version(&self, content: Vec<u8>, at: u32) -> Arc<Unsigned> {
        let draft = signature::sign(&self.version, &content, at, [0; signature::SALT]);
        Arc::new(Unsigned::Commit { content, draft, checksum: true })
    }

    /// A seal over the version that Git calls `version` and whose SHA-256 name is `covers`. `salt` is 32 random bytes.
    pub fn seal(&self, before: Option<Vec<u8>>, version: &[u8], covers: &[u8], who: &str, at: u32, salt: &[u8]) -> Result<Arc<Unsigned>, SigningError> {
        let seal = Seal {
            before: before.map(|name| sized(&name)).transpose()?,
            version: sized(version)?,
            covers: sized(covers)?,
        };
        let content = seal::write(&seal, who, at)?;
        let draft = signature::sign(&self.seal, &content, at, sized(salt)?);
        Ok(Arc::new(Unsigned::Commit { content, draft, checksum: false }))
    }
}

fn sized<const N: usize>(bytes: &[u8]) -> Result<[u8; N], SigningError> {
    bytes.try_into().map_err(|_| SigningError::Form)
}

/// Something that lacks only the answer of a private key.
#[derive(uniffi::Object)]
pub enum Unsigned {
    Certificate(certificate::Request),
    Commit { content: Vec<u8>, draft: Draft, checksum: bool },
}

#[uniffi::export]
impl Unsigned {
    /// The key of versions signs these with ECDSA and SHA-256. The two keys of seals each sign them as they are.
    pub fn to_sign(&self) -> Vec<u8> {
        match self {
            Unsigned::Certificate(request) => request.to_sign().to_vec(),
            Unsigned::Commit { draft, .. } => draft.to_sign().to_vec(),
        }
    }

    /// The certificate's text, or the commit with its signature.
    pub fn finish(&self, answer: &[u8]) -> Result<Vec<u8>, SigningError> {
        Ok(match self {
            Unsigned::Certificate(request) => request.finish(answer)?.into_bytes(),
            Unsigned::Commit { content, draft, checksum } => commit::attach(content, &draft.finish(answer)?, *checksum)?,
        })
    }
}

/// What a commit says about who signed it. Only a claim still has to be checked with the key it names.
#[derive(uniffi::Enum)]
pub enum SignatureFound {
    Nothing,
    /// In a form this app does not read, such as GitHub's own.
    Foreign,
    /// It does not fit the content.
    Wrong,
    /// `key` is a fingerprint. That key has to have signed `signed` with the result `answer`.
    Claim { key: String, signed: Vec<u8>, answer: Vec<u8> },
}

#[uniffi::export]
pub fn find_signature(commit: &[u8]) -> SignatureFound {
    let read = commit::split(commit)
        .and_then(|(content, packet)| packet.map(|packet| signature::read(&packet, &content)).transpose());
    match read {
        Ok(None) => SignatureFound::Nothing,
        Ok(Some(claim)) => SignatureFound::Claim { key: hex(&claim.key), signed: claim.signed, answer: claim.answer },
        Err(Problem::NotOurs) => SignatureFound::Foreign,
        Err(Problem::Damaged | Problem::WrongSize) => SignatureFound::Wrong,
    }
}
