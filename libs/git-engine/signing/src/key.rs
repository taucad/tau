//! Public keys, and the fingerprints other tools know them by.

use sha1::Sha1;
use sha2::{Digest, Sha256};

use crate::Problem;
use crate::packet::Reader;

pub const ED25519_KEY: usize = 32;
pub const ML_DSA_KEY: usize = 1952;

/// P-256, as OpenPGP names it: the length of the identifier, then 1.2.840.10045.3.1.7.
const P256: [u8; 9] = [8, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
/// How many bits an uncompressed point on P-256 has: it always starts with the byte 4.
const POINT_BITS: [u8; 2] = 515u16.to_be_bytes();

pub(crate) const ECDSA: u8 = 19;
pub(crate) const ML_DSA_65_ED25519: u8 = 30;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Material {
    /// Signs versions. The two coordinates, 32 bytes each.
    Version([u8; 64]),
    /// Signs seals.
    Seal {
        ed25519: [u8; ED25519_KEY],
        ml_dsa: Box<[u8; ML_DSA_KEY]>,
    },
}

/// A public key and when it was made. The time is part of its fingerprint, so it is kept with the key for good.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Key {
    /// Seconds since 1970.
    pub created: u32,
    pub material: Material,
}

impl Key {
    /// From the bytes a device or an account's list has: 64 for a version's key, and Ed25519 followed by ML-DSA-65 for a seal's.
    pub fn from_raw(created: u32, raw: &[u8]) -> Result<Key, Problem> {
        let material = if let Ok(point) = <[u8; 64]>::try_from(raw) {
            Material::Version(point)
        } else {
            let (ed25519, ml_dsa) = raw.split_first_chunk().ok_or(Problem::WrongSize)?;
            Material::Seal {
                ed25519: *ed25519,
                ml_dsa: Box::new(ml_dsa.try_into().map_err(|_| Problem::WrongSize)?),
            }
        };
        Ok(Key { created, material })
    }

    pub fn raw(&self) -> Vec<u8> {
        match &self.material {
            Material::Version(point) => point.to_vec(),
            Material::Seal { ed25519, ml_dsa } => [&ed25519[..], &ml_dsa[..]].concat(),
        }
    }

    pub(crate) fn version(&self) -> u8 {
        match self.material {
            Material::Version(_) => 4,
            Material::Seal { .. } => 6,
        }
    }

    pub(crate) fn algorithm(&self) -> u8 {
        match self.material {
            Material::Version(_) => ECDSA,
            Material::Seal { .. } => ML_DSA_65_ED25519,
        }
    }

    pub(crate) fn body(&self) -> Vec<u8> {
        let mut out = vec![self.version()];
        out.extend_from_slice(&self.created.to_be_bytes());
        out.push(self.algorithm());
        match &self.material {
            Material::Version(point) => {
                out.extend_from_slice(&P256);
                out.extend_from_slice(&POINT_BITS);
                out.push(4);
                out.extend_from_slice(point);
            }
            Material::Seal { ed25519, ml_dsa } => {
                out.extend_from_slice(&((ED25519_KEY + ML_DSA_KEY) as u32).to_be_bytes());
                out.extend_from_slice(ed25519);
                out.extend_from_slice(&ml_dsa[..]);
            }
        }
        out
    }

    pub(crate) fn read(body: &[u8]) -> Result<Key, Problem> {
        let mut reader = Reader(body);
        let version = reader.u8()?;
        let created = reader.u32()?;
        let material = match (version, reader.u8()?) {
            (4, ECDSA) => {
                if reader.array::<9>()? != P256 {
                    return Err(Problem::NotOurs);
                }
                if reader.array::<2>()? != POINT_BITS || reader.u8()? != 4 {
                    return Err(Problem::Damaged);
                }
                Material::Version(reader.array()?)
            }
            (6, ML_DSA_65_ED25519) => {
                if reader.u32()? as usize != ED25519_KEY + ML_DSA_KEY {
                    return Err(Problem::Damaged);
                }
                Material::Seal {
                    ed25519: reader.array()?,
                    ml_dsa: Box::new(reader.array()?),
                }
            }
            _ => return Err(Problem::NotOurs),
        };
        if reader.is_empty() {
            Ok(Key { created, material })
        } else {
            Err(Problem::Damaged)
        }
    }

    /// What a signature about this key covers of it, which is also what its fingerprint is made from.
    pub(crate) fn hashed(&self) -> Vec<u8> {
        let body = self.body();
        let mut out = Vec::with_capacity(body.len() + 5);
        match self.material {
            Material::Version(_) => {
                out.push(0x99);
                out.extend_from_slice(&(body.len() as u16).to_be_bytes());
            }
            Material::Seal { .. } => {
                out.push(0x9B);
                out.extend_from_slice(&(body.len() as u32).to_be_bytes());
            }
        }
        out.extend_from_slice(&body);
        out
    }

    /// 20 bytes for a version's key and 32 for a seal's.
    pub fn fingerprint(&self) -> Vec<u8> {
        match self.material {
            Material::Version(_) => Sha1::digest(self.hashed()).to_vec(),
            Material::Seal { .. } => Sha256::digest(self.hashed()).to_vec(),
        }
    }
}
