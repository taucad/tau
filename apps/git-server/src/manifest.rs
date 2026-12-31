//! The one file that says what a repository is: its branches and its packs. Format 1, as
//! `apps/libs/api-git-core/src/store/manifest.ts` writes it. Everything else in the folder is only stored bytes.

use crate::artifact::Artifact;
use crate::{clock, limits};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tau_git_engine::ObjectId;

const FORMAT: u32 = 1;
/// The most the log of pushes may take in the manifest. Older ones move to a file of their own.
const LOG_BYTES: usize = 16 * 1024;
const REFS_PER_RECORD: usize = 64;
/// Whom a manifest names when the server itself wrote it to join packs.
pub const JOINER: &str = "compaction";
/// Whom it names while a repository moves between stores.
const FENCE: &str = "migration-fence";

pub type Refs = BTreeMap<String, Ref>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ref {
    #[serde(with = "hex_id")]
    pub oid: ObjectId,
    /// What an annotated tag finally stands for.
    #[serde(with = "hex_id_option", default, skip_serializing_if = "Option::is_none")]
    pub peeled: Option<ObjectId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedPack {
    pub key: String,
    pub bytes: u64,
    pub index_stored: bool,
    /// How many large files its objects point to. Their names are in a file beside it, unless there are none. Absent
    /// when the older server wrote the manifest, which ignores this field; the pack is then read to find out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointers: Option<u32>,
    /// The pack itself, for as long as nobody knows that its file is stored. The older server keeps this field and does
    /// not read it.
    #[serde(with = "base64_option", default, skip_serializing_if = "Option::is_none")]
    pub carried: Option<Bytes>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRecord {
    pub generation: u64,
    pub committed_at: String,
    pub committed_by: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via_device: Option<String>,
    pub refs: Vec<MovedTip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub omitted: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anonymous: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MovedTip {
    #[serde(rename = "ref")]
    pub name: String,
    #[serde(with = "hex_id_option", default, skip_serializing_if = "Option::is_none")]
    pub tip: Option<ObjectId>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tombstone {
    pub tombstoned_at: String,
    pub purge_after: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    format: u32,
    /// Random for each repository that ever had this name, so that no two manifests are the same bytes.
    pub incarnation: String,
    pub generation: u64,
    committed_at: String,
    committed_by: String,
    pub refs: Refs,
    pub packs: Vec<ListedPack>,
    pushes: Vec<PushRecord>,
    earlier_pushes: Option<String>,
    encryption: String,
    #[serde(default)]
    pub tombstone: Option<Tombstone>,
    /// What is shown to others. The older server keeps this field and does not read it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<Artifact>,
}

/// What the next manifest is to say.
pub struct Draft {
    pub refs: Refs,
    pub packs: Vec<ListedPack>,
    pub committed_by: String,
    pub via_device: Option<String>,
    pub anonymous: bool,
    pub tombstone: Option<Tombstone>,
}

/// A manifest to be written, and the older part of its log if that has to be stored first.
pub struct Next {
    pub manifest: Manifest,
    pub log: Option<(String, Vec<u8>)>,
}

#[derive(Serialize)]
struct Log<'a> {
    previous: &'a Option<String>,
    pushes: &'a [PushRecord],
}

/// Whether a manifest can hold this name, and every Git can store it.
pub fn is_ref_name(name: &str) -> bool {
    name.len() <= 1024
        && name.starts_with("refs/")
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-' | b'/'))
        && !name.contains("..")
        && !name.ends_with('.')
        && name.split('/').all(|part| !part.is_empty() && !part.starts_with('.') && !part.ends_with(".lock"))
}

/// `<folder>/<word characters, dots and dashes><ending>`
fn is_file(key: &str, folder: &str, ending: &str) -> bool {
    let name = key.strip_prefix(folder).and_then(|rest| rest.strip_suffix(ending)).unwrap_or("");
    let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-');
    !name.is_empty() && name.bytes().all(is_plain) && !key.contains("..")
}

/// 16 random bytes in hex.
pub fn random_hex<const N: usize>() -> String {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).expect("the system has random numbers");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Manifest {
    /// Reads stored bytes. Every name is checked: they decide which files are read and deleted.
    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        let manifest: Self = serde_json::from_slice(bytes).map_err(|error| format!("not a manifest: {error}"))?;
        let is_ref = |name: &String| name.starts_with("refs/") && !name.contains("..");
        let is_whole = manifest.format == FORMAT
            && manifest.encryption == "none"
            && manifest.incarnation.len() == 32
            && manifest.incarnation.bytes().all(|byte| byte.is_ascii_hexdigit())
            && manifest.generation > 0
            && clock::is_time(&manifest.committed_at)
            && manifest.refs.keys().all(is_ref)
            && manifest.packs.iter().all(|pack| is_file(&pack.key, "packs/", ".pack"))
            && manifest.earlier_pushes.as_ref().is_none_or(|key| is_file(key, "pushes/", ".json"))
            && manifest.artifacts.iter().all(Artifact::is_well_formed);
        if is_whole { Ok(manifest) } else { Err("a manifest with a field that is not in its form".into()) }
    }

    pub fn encode(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("a manifest is plain data")
    }

    pub fn is_fence(&self) -> bool {
        self.committed_by == FENCE
    }

    pub fn pack_bytes(&self) -> u64 {
        self.packs.iter().map(|pack| pack.bytes).sum()
    }

    /// The manifest after `base`, or the first one. Always adds who did it to the log.
    pub fn after(base: Option<&Self>, draft: Draft, at: u64) -> Next {
        let generation = base.map_or(0, |base| base.generation) + 1;
        let committed_at = clock::text(at);
        let none = Refs::new();
        let moved = moved(base.map_or(&none, |base| &base.refs), &draft.refs);
        let omitted = moved.len().saturating_sub(REFS_PER_RECORD) as u64;
        let record = PushRecord {
            generation,
            committed_at: committed_at.clone(),
            committed_by: draft.committed_by.clone(),
            via_device: draft.via_device,
            refs: moved
                .into_iter()
                .take(REFS_PER_RECORD)
                .map(|moved| MovedTip { name: moved.name, tip: moved.after })
                .collect(),
            omitted: (omitted > 0).then_some(omitted),
            anonymous: draft.anonymous.then_some(true),
        };
        let mut pushes = base.map_or_else(Vec::new, |base| base.pushes.clone());
        let mut earlier_pushes = base.and_then(|base| base.earlier_pushes.clone());
        let mut log = None;
        let length = |records: &[PushRecord]| serde_json::to_vec(records).map_or(0, |text| text.len());
        // The comma between them, and one pair of brackets less.
        if let (Some(first), Some(last)) = (pushes.first(), pushes.last())
            && length(&pushes) + length(std::slice::from_ref(&record)) - 1 > LOG_BYTES
        {
            let key = format!("pushes/{}-{}-{}.json", first.generation, last.generation, random_hex::<8>());
            let bytes = serde_json::to_vec(&Log { previous: &earlier_pushes, pushes: &pushes });
            log = Some((key.clone(), bytes.expect("a log is plain data")));
            earlier_pushes = Some(key);
            pushes.clear();
        }
        pushes.push(record);
        let manifest = Self {
            format: FORMAT,
            incarnation: base.map_or_else(random_hex::<16>, |base| base.incarnation.clone()),
            generation,
            committed_at,
            committed_by: draft.committed_by,
            refs: draft.refs,
            packs: draft.packs,
            pushes,
            earlier_pushes,
            encryption: "none".into(),
            // A deleted project shows nothing, also if somebody brings it back.
            artifacts: base.filter(|_| draft.tombstone.is_none()).map_or_else(Vec::new, |base| base.artifacts.clone()),
            tombstone: draft.tombstone,
        };
        Next { manifest, log }
    }

    /// The mark of a deleted project. What it held stays listed, so that the purge knows what to remove.
    pub fn tombstone(base: Option<&Self>, committed_by: &str, at: u64) -> Next {
        let draft = Draft {
            refs: base.map_or_else(Refs::new, |base| base.refs.clone()),
            packs: base.map_or_else(Vec::new, |base| base.packs.clone()),
            committed_by: committed_by.into(),
            via_device: None,
            anonymous: false,
            tombstone: Some(Tombstone {
                tombstoned_at: clock::text(at),
                purge_after: clock::text(at + limits::RETENTION_MS),
            }),
        };
        Self::after(base, draft, at)
    }
}

/// A branch that is not where it was.
pub struct Moved {
    pub name: String,
    pub before: Option<ObjectId>,
    pub after: Option<ObjectId>,
}

/// In order of names.
pub fn moved(before: &Refs, after: &Refs) -> Vec<Moved> {
    let mut names: Vec<&String> = before.keys().chain(after.keys()).collect();
    names.sort_unstable();
    names.dedup();
    let tip = |refs: &Refs, name: &String| refs.get(name).map(|held| held.oid);
    names
        .into_iter()
        .map(|name| Moved { name: name.clone(), before: tip(before, name), after: tip(after, name) })
        .filter(|moved| moved.before != moved.after)
        .collect()
}

mod hex_id {
    use serde::{Deserialize, Deserializer, Serializer, de::Error};
    use tau_git_engine::ObjectId;

    pub fn serialize<S: Serializer>(id: &ObjectId, to: S) -> Result<S::Ok, S::Error> {
        to.collect_str(id)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<ObjectId, D::Error> {
        let text = std::borrow::Cow::<str>::deserialize(from)?;
        ObjectId::from_hex(text.as_bytes()).ok_or_else(|| D::Error::custom("not an object name"))
    }
}

mod base64_option {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use bytes::Bytes;
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    pub fn serialize<S: Serializer>(bytes: &Option<Bytes>, to: S) -> Result<S::Ok, S::Error> {
        match bytes {
            Some(bytes) => to.serialize_str(&STANDARD.encode(bytes)),
            None => to.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Bytes>, D::Error> {
        let text = std::borrow::Cow::<str>::deserialize(from)?;
        STANDARD.decode(text.as_bytes()).map(|bytes| Some(bytes.into())).map_err(D::Error::custom)
    }
}

mod hex_id_option {
    use serde::{Deserializer, Serializer};
    use tau_git_engine::ObjectId;

    pub fn serialize<S: Serializer>(id: &Option<ObjectId>, to: S) -> Result<S::Ok, S::Error> {
        match id {
            Some(id) => super::hex_id::serialize(id, to),
            None => to.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<Option<ObjectId>, D::Error> {
        super::hex_id::deserialize(from).map(Some)
    }
}
