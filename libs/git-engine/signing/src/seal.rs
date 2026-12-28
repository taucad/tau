//! A seal: a commit without files that names a version, and with it all before it, by SHA-256.
//!
//! It lives on `refs/tau/seals/<device>`. Its parents are the seal before it, if there is one, and the version, so a
//! server keeps both, and the branch only moves forwards. Git's own names in it are SHA-1; what counts is the line in the
//! message, which holds the version's name after [Git's conversion to SHA-256](https://git-scm.com/docs/hash-function-transition).

use crate::{Problem, commit, hex};

/// The name of a tree with nothing in it.
pub const NO_FILES: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const TITLE: &str = "Seal";
const COVERS: &str = "Covers-SHA256: ";

/// No change for this long is a pause, and a pause is sealed: `quiet` of `seal_due` in `../../rules`.
pub const QUIET_SECONDS: u64 = 5 * 60;
/// Work without a pause is sealed this often: `longest` of `seal_due`.
pub const LONGEST_SECONDS: u64 = 60 * 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seal {
    /// The seal before it on this device, by Git's name.
    pub before: Option<[u8; 20]>,
    /// The version, by Git's name. It only finds the version; it proves nothing.
    pub version: [u8; 20],
    /// The version's SHA-256 name.
    pub covers: [u8; 32],
}

/// The commit's content, without its signature. `who` is a name and an address, as on a version.
pub fn write(seal: &Seal, who: &str, at: u32) -> Result<Vec<u8>, Problem> {
    if who.contains(['\n', '\0']) {
        return Err(Problem::Damaged);
    }
    let mut out = format!("tree {NO_FILES}\n");
    for parent in seal.before.iter().chain([&seal.version]) {
        out += &format!("parent {}\n", hex(parent));
    }
    out += &format!(
        "author {who} {at} +0000\ncommitter {who} {at} +0000\n\n{TITLE}\n\n{COVERS}{}\n",
        hex(&seal.covers)
    );
    Ok(out.into_bytes())
}

/// Read a seal's content, as [`commit::split`] returns it. Whatever [`write`] would not have written is refused.
pub fn read(content: &[u8]) -> Result<Seal, Problem> {
    let text = std::str::from_utf8(content).map_err(|_| Problem::NotOurs)?;
    let (headers, message) = text.split_at(commit::headers_end(content)?);
    let mut lines = headers.lines();
    if lines.next().and_then(|line| line.strip_prefix("tree ")) != Some(NO_FILES) {
        return Err(Problem::NotOurs);
    }
    let mut parents = Vec::new();
    let mut next = lines.next();
    while let Some(name) = next.and_then(|line| line.strip_prefix("parent ")) {
        parents.push(unhex::<20>(name)?);
        next = lines.next();
    }
    let author = next
        .and_then(|line| line.strip_prefix("author "))
        .ok_or(Problem::NotOurs)?;
    let committer = lines
        .next()
        .and_then(|line| line.strip_prefix("committer "))
        .ok_or(Problem::NotOurs)?;
    if author != committer || lines.next().is_some() {
        return Err(Problem::NotOurs);
    }
    let covers = message
        .strip_prefix("\n")
        .and_then(|rest| rest.strip_prefix(TITLE))
        .and_then(|rest| rest.strip_prefix("\n\n"))
        .and_then(|rest| rest.strip_prefix(COVERS))
        .and_then(|rest| rest.strip_suffix("\n"))
        .ok_or(Problem::NotOurs)?;
    let (before, version) = match parents[..] {
        [version] => (None, version),
        [before, version] => (Some(before), version),
        _ => return Err(Problem::NotOurs),
    };
    Ok(Seal {
        before,
        version,
        covers: unhex(covers)?,
    })
}

/// Small letters only, as Git writes them.
fn unhex<const N: usize>(text: &str) -> Result<[u8; N], Problem> {
    let digits = text.as_bytes();
    if digits.len() != 2 * N {
        return Err(Problem::Damaged);
    }
    let digit = |letter: u8| match letter {
        b'0'..=b'9' => Ok(letter - b'0'),
        b'a'..=b'f' => Ok(letter - b'a' + 10),
        _ => Err(Problem::Damaged),
    };
    let mut out = [0; N];
    for (byte, pair) in out.iter_mut().zip(digits.as_chunks::<2>().0) {
        *byte = digit(pair[0])? << 4 | digit(pair[1])?;
    }
    Ok(out)
}
