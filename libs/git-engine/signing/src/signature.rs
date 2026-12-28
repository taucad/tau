//! Signature packets: which bytes to sign, the packet around the answer, and the way back.

use sha2::{Digest, Sha256, Sha512};

use crate::Problem;
use crate::key::{ECDSA, Key, ML_DSA_65_ED25519, Material};
use crate::packet::{self, Reader};

pub const ED25519_SIGNATURE: usize = 64;
pub const ML_DSA_SIGNATURE: usize = 3309;
/// How much chance goes into a seal. It comes from the system's own source.
pub const SALT: usize = 32;

const SHA256: u8 = 8;
const SHA512: u8 = 10;

const CREATED: u8 = 2;
const ISSUER: u8 = 16;
const KEY_FLAGS: u8 = 27;
const FEATURES: u8 = 30;
const FINGERPRINT: u8 = 33;
/// Set on a kind of subpacket that a reader must refuse if it does not know it.
const CRITICAL: u8 = 0x80;

/// What a signature is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum About {
    /// Any bytes: a version, or a seal.
    Content = 0x00,
    /// A key and the name it goes by.
    Name = 0x13,
    /// A key on its own.
    Key = 0x1F,
}

/// A signature that lacks only the answer of the private key.
#[derive(Clone, Debug)]
pub struct Draft {
    head: Vec<u8>,
    unhashed: Vec<u8>,
    check: [u8; 2],
    salt: Option<[u8; SALT]>,
    to_sign: Vec<u8>,
}

impl Draft {
    /// For [`Material::Version`], sign with ECDSA and SHA-256 over these bytes; the hash is not made yet. For
    /// [`Material::Seal`], sign these 64 bytes as the message, once with Ed25519 and once with ML-DSA-65.
    pub fn to_sign(&self) -> &[u8] {
        &self.to_sign
    }

    /// The packet. `answer` is `r` and `s`, or the Ed25519 signature followed by the ML-DSA-65 one.
    pub fn finish(&self, answer: &[u8]) -> Result<Vec<u8>, Problem> {
        let mut body = self.head.clone();
        match self.salt {
            None => {
                let answer: &[u8; 64] = answer.try_into().map_err(|_| Problem::WrongSize)?;
                body.extend_from_slice(&(self.unhashed.len() as u16).to_be_bytes());
                body.extend_from_slice(&self.unhashed);
                body.extend_from_slice(&self.check);
                let (r, s) = answer.split_at(32);
                for half in [r, s] {
                    packet::write_number(&mut body, half.try_into().map_err(|_| Problem::WrongSize)?);
                }
            }
            Some(salt) => {
                if answer.len() != ED25519_SIGNATURE + ML_DSA_SIGNATURE {
                    return Err(Problem::WrongSize);
                }
                body.extend_from_slice(&(self.unhashed.len() as u32).to_be_bytes());
                body.extend_from_slice(&self.unhashed);
                body.extend_from_slice(&self.check);
                body.push(SALT as u8);
                body.extend_from_slice(&salt);
                body.extend_from_slice(answer);
            }
        }
        Ok(packet::write(packet::SIGNATURE, &body))
    }
}

/// Prepare a signature over some content. `salt` is used only for a seal, and must be new each time.
pub fn sign(key: &Key, content: &[u8], at: u32, salt: [u8; SALT]) -> Draft {
    draft(key, About::Content, content, at, salt)
}

pub(crate) fn draft(key: &Key, about: About, content: &[u8], at: u32, salt: [u8; SALT]) -> Draft {
    let mut hashed = Vec::new();
    subpacket(
        &mut hashed,
        FINGERPRINT,
        &[&[key.version()], &key.fingerprint()[..]].concat(),
    );
    subpacket(&mut hashed, CREATED | CRITICAL, &at.to_be_bytes());
    if about != About::Content {
        // This key names keys and signs data. And its owner's software knows the current way to encrypt, which every
        // reader expects to be told although nothing is ever encrypted to it.
        subpacket(&mut hashed, KEY_FLAGS | CRITICAL, &[0x03]);
        subpacket(&mut hashed, FEATURES, &[0x01]);
    }
    let mut unhashed = Vec::new();
    let mut head = vec![key.version(), about as u8, key.algorithm()];
    let salt = match key.material {
        Material::Version(_) => {
            // Older tools look here to find the key.
            subpacket(&mut unhashed, ISSUER, &key.fingerprint()[12..]);
            head.push(SHA256);
            head.extend_from_slice(&(hashed.len() as u16).to_be_bytes());
            None
        }
        Material::Seal { .. } => {
            head.push(SHA512);
            head.extend_from_slice(&(hashed.len() as u32).to_be_bytes());
            Some(salt)
        }
    };
    head.extend_from_slice(&hashed);
    let (to_sign, check) = covered(&head, salt.as_ref().map_or(&[], |salt| &salt[..]), content);
    Draft {
        head,
        unhashed,
        check,
        salt,
        to_sign,
    }
}

fn subpacket(out: &mut Vec<u8>, kind: u8, body: &[u8]) {
    packet::write_length(out, body.len() + 1);
    out.push(kind);
    out.extend_from_slice(body);
}

/// The bytes the key signs, and the first two of their hash, which the packet repeats.
fn covered(head: &[u8], salt: &[u8], content: &[u8]) -> (Vec<u8>, [u8; 2]) {
    let version = head.first().copied().unwrap_or(0);
    let mut bytes = Vec::with_capacity(salt.len() + content.len() + head.len() + 6);
    bytes.extend_from_slice(salt);
    bytes.extend_from_slice(content);
    bytes.extend_from_slice(head);
    bytes.extend_from_slice(&[version, 0xFF]);
    bytes.extend_from_slice(&(head.len() as u32).to_be_bytes());
    if version == 4 {
        let hash = Sha256::digest(&bytes);
        (bytes, [hash[0], hash[1]])
    } else {
        let hash = Sha512::digest(&bytes);
        (hash.to_vec(), [hash[0], hash[1]])
    }
}

/// A signature that was read. It says nothing yet: the caller finds the key and checks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claim {
    pub about: About,
    /// The fingerprint of the key that is said to have signed.
    pub key: Vec<u8>,
    /// When it says it was made. Only as true as the clock of whoever signed.
    pub at: u32,
    pub(crate) flags: Option<u8>,
    /// As [`Draft::to_sign`].
    pub signed: Vec<u8>,
    /// As the `answer` of [`Draft::finish`]. Both halves of a seal's must be right.
    pub answer: Vec<u8>,
}

/// Read one signature over `content`. Only the forms this crate makes are taken, and each in only one way: a signature
/// with anything unknown, repeated, left over or outside the part that is signed is refused.
pub fn read(bytes: &[u8], content: &[u8]) -> Result<Claim, Problem> {
    let mut reader = Reader(bytes);
    let (tag, body) = reader.packet()?;
    if !reader.is_empty() {
        return Err(Problem::NotOurs);
    }
    if tag == packet::SIGNATURE {
        read_body(body, content)
    } else {
        Err(Problem::NotOurs)
    }
}

pub(crate) fn read_body(body: &[u8], content: &[u8]) -> Result<Claim, Problem> {
    let mut reader = Reader(body);
    let [version, about, algorithm, hash] = reader.array()?;
    let is_seal = match (version, algorithm, hash) {
        (4, ECDSA, SHA256) => false,
        (6, ML_DSA_65_ED25519, SHA512) => true,
        _ => return Err(Problem::NotOurs),
    };
    let about = match about {
        0x00 => About::Content,
        0x13 => About::Name,
        0x1F => About::Key,
        _ => return Err(Problem::NotOurs),
    };
    let area = |reader: &mut Reader<'_>| {
        if is_seal {
            reader.u32().map(|n| n as usize)
        } else {
            reader.u16()
        }
    };
    let hashed_length = area(&mut reader)?;
    let hashed = reader.take(hashed_length)?;
    let head = &body[..body.len() - reader.0.len()];
    let unhashed_length = area(&mut reader)?;
    // Nobody signed this part. It only helps to find a key, and the fingerprint does that.
    reader.take(unhashed_length)?;
    let check = reader.array::<2>()?;
    let (salt, answer) = if is_seal {
        if usize::from(reader.u8()?) != SALT {
            return Err(Problem::Damaged);
        }
        (
            reader.take(SALT)?,
            reader.take(ED25519_SIGNATURE + ML_DSA_SIGNATURE)?.to_vec(),
        )
    } else {
        (&[][..], [reader.number()?, reader.number()?].concat())
    };
    if !reader.is_empty() {
        return Err(Problem::Damaged);
    }
    let facts = read_facts(hashed, version)?;
    let (signed, expected) = covered(head, salt, content);
    // The content is not what was signed. The key would say the same, more slowly.
    if check != expected {
        return Err(Problem::Damaged);
    }
    Ok(Claim {
        about,
        key: facts.key,
        at: facts.at,
        flags: facts.flags,
        signed,
        answer,
    })
}

struct Facts {
    key: Vec<u8>,
    at: u32,
    flags: Option<u8>,
}

fn read_facts(hashed: &[u8], version: u8) -> Result<Facts, Problem> {
    let (mut key, mut at, mut flags, mut features) = (None, None, None, None);
    let mut reader = Reader(hashed);
    while !reader.is_empty() {
        let length = reader.length()?;
        let mut inner = Reader(reader.take(length)?);
        let kind = inner.u8()? & !CRITICAL;
        let repeated = match kind {
            FINGERPRINT => {
                if inner.u8()? != version || inner.0.len() != if version == 4 { 20 } else { 32 } {
                    return Err(Problem::Damaged);
                }
                key.replace(inner.0.to_vec()).is_some()
            }
            CREATED => at
                .replace(u32::from_be_bytes(inner.0.try_into().map_err(|_| Problem::Damaged)?))
                .is_some(),
            KEY_FLAGS => flags.replace(*inner.0.first().ok_or(Problem::Damaged)?).is_some(),
            FEATURES => features.replace(()).is_some(),
            // Among others an end date, which would change what the signature means.
            _ => return Err(Problem::NotOurs),
        };
        if repeated {
            return Err(Problem::Damaged);
        }
    }
    Ok(Facts {
        key: key.ok_or(Problem::NotOurs)?,
        at: at.ok_or(Problem::NotOurs)?,
        flags,
    })
}
