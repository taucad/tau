//! What Tau's API and this server say to each other: a signed grant for each request, and a signed receipt for what a
//! request changed. The same words as `apps/libs/api-git-core/src/forwarding/contract`, which is the other side.

use crate::clock;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use ed25519_dalek::pkcs8::{DecodePrivateKey, DecodePublicKey};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;

pub const GRANT_HEADER: &str = "tau-storage-grant";
const VERSION: u64 = 1;
const CLOCK_SKEW_SECONDS: f64 = 30.0;
/// Longer than any grant lives, clock skew included.
const REPLAY_WINDOW_MS: u64 = 120_000;

pub struct Keys {
    grants: HashMap<String, VerifyingKey>,
    receipt: SigningKey,
    receipt_kid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicKeyText {
    kid: String,
    alg: String,
    public_key_pem: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivateKeyText {
    kid: String,
    alg: String,
    private_key_pem: String,
}

/// The keys every development machine shares. They sign nothing a deployed server accepts.
fn development_key(name: &str) -> SigningKey {
    SigningKey::from_bytes(&Sha256::digest(format!("tau-storage development {name} key")).into())
}

impl Keys {
    pub fn read(grants: Option<&str>, receipt: Option<&str>, is_production: bool) -> Result<Self, String> {
        let bad = |name: &str| format!("{name} is not in the expected form");
        let grants = match grants {
            Some(text) => {
                let bad = || bad("TAU_STORAGE_GRANT_PUBLIC_KEYS");
                let keys: Vec<PublicKeyText> = serde_json::from_str(text).map_err(|_| bad())?;
                if keys.is_empty() || keys.len() > 2 || keys.iter().any(|key| key.alg != "Ed25519") {
                    return Err(bad());
                }
                keys.into_iter()
                    .map(|key| {
                        Ok((key.kid, VerifyingKey::from_public_key_pem(&key.public_key_pem).map_err(|_| bad())?))
                    })
                    .collect::<Result<_, String>>()?
            }
            None if is_production => return Err("TAU_STORAGE_GRANT_PUBLIC_KEYS is missing".into()),
            None => HashMap::from([("grant-development".into(), development_key("grant").verifying_key())]),
        };
        let (receipt_kid, receipt) = match receipt {
            Some(text) => {
                let bad = || bad("TAU_STORAGE_RECEIPT_SIGNING_KEY");
                let key: PrivateKeyText = serde_json::from_str(text).map_err(|_| bad())?;
                if key.alg != "Ed25519" {
                    return Err(bad());
                }
                (key.kid, SigningKey::from_pkcs8_pem(&key.private_key_pem).map_err(|_| bad())?)
            }
            None if is_production => return Err("TAU_STORAGE_RECEIPT_SIGNING_KEY is missing".into()),
            None => ("receipt-development".into(), development_key("receipt")),
        };
        Ok(Self { grants, receipt, receipt_kid })
    }

    /// Checks a grant before anything of the request's body is read. The error is the label it is counted under.
    pub fn open_grant(
        &self,
        token: Option<&str>,
        method: &str,
        path: &str,
        seen: &Replays,
    ) -> Result<Grant, &'static str> {
        const BAD: &str = "malformed";
        let token = token.ok_or(BAD)?;
        let (head, signature) = token.rsplit_once('.').ok_or(BAD)?;
        let mut parts = head.split('.');
        let (Some(version_text), Some(kid), Some(payload), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(BAD);
        };
        if [version_text, kid, payload, signature].contains(&"")
            || version_text.len() > 4
            || !version_text.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err(BAD);
        }
        let version: u64 = version_text.parse().map_err(|_| BAD)?;
        if version != VERSION && version + 1 != VERSION {
            return Err("version");
        }
        let key = self.grants.get(kid).ok_or("unknown_kid")?;
        let signature = BASE64.decode(signature).ok().and_then(|bytes| Signature::from_slice(&bytes).ok());
        key.verify_strict(head.as_bytes(), &signature.ok_or("signature")?).map_err(|_| "signature")?;
        let payload = BASE64.decode(payload).map_err(|_| BAD)?;
        let grant: Grant = serde_json::from_slice(&payload).map_err(|_| BAD)?;
        if grant.v != version || grant.kid != kid || !grant.is_well_formed() {
            return Err(BAD);
        }
        let now = clock::now_ms() as f64 / 1000.0;
        if (now - grant.iat as f64).abs() > CLOCK_SKEW_SECONDS {
            return Err("iat_skew");
        }
        if now > grant.exp as f64 {
            return Err("expired");
        }
        if method != "POST" || grant.method != method {
            return Err("method");
        }
        if grant.path != path {
            return Err("path");
        }
        if seen.claim(&grant.rid) { Ok(grant) } else { Err("replay") }
    }

    pub fn sign_receipt(&self, facts: &ReceiptFacts) -> String {
        let receipt = Signed { facts, v: VERSION, kid: &self.receipt_kid, iat: clock::now_ms() / 1000 };
        // Through a `Value`, whose keys are sorted: the contract's canonical form.
        let value = serde_json::to_value(&receipt).expect("a receipt is plain data");
        let head = format!("{VERSION}.{}.{}", self.receipt_kid, BASE64.encode(value.to_string()));
        let signature = BASE64.encode(self.receipt.sign(head.as_bytes()).to_bytes());
        format!("{head}.{signature}")
    }
}

/// Request ids already used, oldest first.
#[derive(Default)]
pub struct Replays(Mutex<Used>);

#[derive(Default)]
struct Used {
    ids: HashSet<String>,
    order: VecDeque<(u64, String)>,
}

impl Replays {
    fn claim(&self, id: &str) -> bool {
        let now = clock::now_ms();
        let mut held = self.0.lock().unwrap_or_else(|poison| poison.into_inner());
        let Used { ids, order } = &mut *held;
        while order.front().is_some_and(|(at, _)| now.saturating_sub(*at) >= REPLAY_WINDOW_MS) {
            if let Some((_, id)) = order.pop_front() {
                ids.remove(&id);
            }
        }
        if !ids.insert(id.into()) {
            return false;
        }
        order.push_back((now, id.into()));
        true
    }
}

/// What the API has decided about one request. Fields this server has no use for are left out.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    v: u64,
    kid: String,
    iat: u64,
    exp: u64,
    pub rid: String,
    method: String,
    path: String,
    pub owner: String,
    pub project: String,
    pub account: Option<String>,
    pub committed_by: String,
    pub via_device: Option<String>,
    pub remaining_bytes: u64,
    pub quota_sentence: Option<String>,
    pub recorded_generation: u64,
    pub route: Route,
    pub body_sha256: Option<String>,
    pub create_only: Option<bool>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub tip: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub store: String,
    pub frozen_until: Option<f64>,
    pub authoritative: bool,
}

/// An owner or project, as part of a storage key: nothing in it can leave the tenant's folder.
fn is_key_part(text: &str) -> bool {
    text.len() <= 64
        && text.bytes().next().is_some_and(|byte| byte.is_ascii_alphanumeric())
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn is_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

impl Grant {
    fn is_well_formed(&self) -> bool {
        let is_identifier = |text: &String| !text.is_empty() && text.len() <= 256;
        is_key_part(&self.owner)
            && is_key_part(&self.project)
            && is_hex(&self.rid, 32)
            && is_identifier(&self.committed_by)
            && self.via_device.as_ref().is_none_or(is_identifier)
            && self.body_sha256.as_ref().is_none_or(|hash| is_hex(hash, 64))
            && self.tip.as_ref().is_none_or(|tip| is_hex(tip, 40))
    }

    /// The folder of the repository in the bucket.
    pub fn folder(&self) -> String {
        format!("tenants/{}/repos/{}/", self.owner, self.project)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReceiptKind {
    /// A push moved something.
    Commit,
    /// The API had missed something.
    Repair,
    /// A sweep has measured what is kept beyond the listed packs.
    Retained,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptFacts {
    pub rid: String,
    pub kind: ReceiptKind,
    pub owner: String,
    pub project: String,
    pub generation: u64,
    pub incarnation: String,
    pub manifest_sha256: String,
    pub moved_refs: Vec<MovedRef>,
    pub materialized_tags: [(); 0],
    pub reachable_lfs_oids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retained_bytes: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct MovedRef {
    #[serde(rename = "ref")]
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}

#[derive(Serialize)]
struct Signed<'a> {
    #[serde(flatten)]
    facts: &'a ReceiptFacts,
    v: u64,
    kid: &'a str,
    iat: u64,
}
