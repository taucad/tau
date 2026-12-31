//! A public key in the form other tools take: GitHub's page of keys, `gpg --import`, and tools for RFC 9980.

use crate::key::{Key, Material};
use crate::packet::{self, Reader};
use crate::signature::{self, About, Claim, Draft, SALT};
use crate::{Problem, armor};

/// A certificate that lacks only the key's signature on itself.
pub struct Request {
    front: Vec<u8>,
    draft: Draft,
    is_seal: bool,
}

/// Prepare it. A version's key carries `name`, such as `Ada <ada@example.com>`: GitHub compares the address with the
/// account's. A seal's key carries none, so it says nothing about the person.
pub fn request(key: &Key, name: &str, at: u32, salt: [u8; SALT]) -> Request {
    let mut front = packet::write(packet::PUBLIC_KEY, &key.body());
    let is_seal = matches!(key.material, Material::Seal { .. });
    let draft = if is_seal {
        signature::draft(key, About::Key, &key.hashed(), at, salt)
    } else {
        front.extend_from_slice(&packet::write(packet::USER_ID, name.as_bytes()));
        signature::draft(key, About::Name, &named(key, name.as_bytes()), at, salt)
    };
    Request { front, draft, is_seal }
}

impl Request {
    pub fn to_sign(&self) -> &[u8] {
        self.draft.to_sign()
    }

    /// The certificate as text.
    pub fn finish(&self, answer: &[u8]) -> Result<String, Problem> {
        let signature = self.draft.finish(answer)?;
        let bytes = [&self.front[..], &signature].concat();
        Ok(armor::write(armor::Label::PublicKey, &bytes, !self.is_seal))
    }
}

fn named(key: &Key, name: &[u8]) -> Vec<u8> {
    [&key.hashed()[..], &[0xB4], &(name.len() as u32).to_be_bytes(), name].concat()
}

/// A certificate that was read. The key is its own only if `claim` holds for it.
pub struct Certificate {
    pub key: Key,
    pub name: Option<String>,
    pub claim: Claim,
}

/// Read a certificate of the form [`request`] makes.
pub fn read(text: &str) -> Result<Certificate, Problem> {
    let bytes = armor::read(armor::Label::PublicKey, text)?;
    let mut reader = Reader(&bytes);
    let (packet::PUBLIC_KEY, body) = reader.packet()? else {
        return Err(Problem::NotOurs);
    };
    let key = Key::read(body)?;
    let (name, about, content) = match key.material {
        Material::Version(_) => {
            let (packet::USER_ID, name) = reader.packet()? else {
                return Err(Problem::NotOurs);
            };
            let text = String::from_utf8(name.to_vec()).map_err(|_| Problem::Damaged)?;
            (Some(text), About::Name, named(&key, name))
        }
        Material::Seal { .. } => (None, About::Key, key.hashed()),
    };
    let (packet::SIGNATURE, body) = reader.packet()? else {
        return Err(Problem::NotOurs);
    };
    let claim = signature::read_body(body, &content)?;
    // It must be this key that speaks, about this, and it must say that it may sign.
    let may_sign = claim.flags.is_some_and(|flags| flags & 0x02 != 0);
    if !reader.is_empty() || claim.about != about || claim.key != key.fingerprint() || !may_sign {
        return Err(Problem::NotOurs);
    }
    Ok(Certificate { key, name, claim })
}
