//! Makes a version and a seal with keys in memory, and asks other people's software about them.
//!
//! `cargo run -- [<folder>]`. Needs `git` and `gpg`. With a folder, the repository and the public keys stay there.

use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use ed25519_dalek::Verifier as _;
use ml_dsa::signature::{Keypair as _, Signer as _};
use ml_dsa::{EncodedVerifyingKey, MlDsa65};
use pgp::composed::{Deserializable, DetachedSignature, SignedPublicKey};
use tau_git_signing::key::{Key, Material};
use tau_git_signing::seal::{self, Seal};
use tau_git_signing::signature::{self, Claim};
use tau_git_signing::{armor, certificate, commit, hex};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const WHO: &str = "Rev0 Check <rev0-check@example.com>";

/// What the Secure Enclave and the Keychain hold on a phone.
struct Device {
    version: p256::ecdsa::SigningKey,
    curve: ed25519_dalek::SigningKey,
    lattice: ml_dsa::SigningKey<MlDsa65>,
    version_key: Key,
    seal_key: Key,
}

impl Device {
    fn new(at: u32) -> Result<Device> {
        let version = p256::ecdsa::SigningKey::from_slice(&random::<32>()?)?;
        let curve = ed25519_dalek::SigningKey::from_bytes(&random()?);
        let lattice = ml_dsa::SigningKey::<MlDsa65>::from_seed(&random::<32>()?.into());
        let point = version.verifying_key().to_sec1_point(false);
        let version_key = Key::from_raw(at, &point.as_bytes()[1..])?;
        let raw = [&curve.verifying_key().to_bytes()[..], &lattice.verifying_key().encode()].concat();
        Ok(Device {
            version,
            curve,
            lattice,
            version_key,
            seal_key: Key::from_raw(at, &raw)?,
        })
    }

    fn sign_version(&self, bytes: &[u8]) -> Vec<u8> {
        let answer: p256::ecdsa::Signature = self.version.sign(bytes);
        answer.to_bytes().to_vec()
    }

    fn sign_seal(&self, digest: &[u8]) -> Vec<u8> {
        [
            &self.curve.sign(digest).to_bytes()[..],
            &self.lattice.sign(digest).encode(),
        ]
        .concat()
    }
}

/// What a phone or a server does with a [`Claim`].
fn holds(key: &Key, claim: &Claim) -> Result<bool> {
    if claim.key != key.fingerprint() {
        return Ok(false);
    }
    Ok(match &key.material {
        Material::Version(point) => {
            let key = p256::ecdsa::VerifyingKey::from_sec1_bytes(&[&[4], &point[..]].concat())?;
            key.verify(&claim.signed, &p256::ecdsa::Signature::from_slice(&claim.answer)?)
                .is_ok()
        }
        Material::Seal { ed25519, ml_dsa } => {
            let (curve, lattice) = claim.answer.split_at(signature::ED25519_SIGNATURE);
            let curve_key = ed25519_dalek::VerifyingKey::from_bytes(ed25519)?;
            let lattice_key =
                ml_dsa::VerifyingKey::<MlDsa65>::decode(&EncodedVerifyingKey::<MlDsa65>::try_from(&ml_dsa[..])?);
            let curve = curve_key
                .verify_strict(&claim.signed, &ed25519_dalek::Signature::from_slice(curve)?)
                .is_ok();
            let lattice = ml_dsa::Signature::<MlDsa65>::try_from(lattice)
                .is_ok_and(|answer| ml_dsa::signature::Verifier::verify(&lattice_key, &claim.signed, &answer).is_ok());
            curve && lattice
        }
    })
}

fn main() -> Result<()> {
    let kept = std::env::args().nth(1).map(PathBuf::from);
    let folder = kept
        .clone()
        .unwrap_or(std::env::temp_dir().join(format!("tau-git-signing-{}", std::process::id())));
    std::fs::create_dir_all(&folder)?;
    let folder = folder.canonicalize()?;
    let result = check(&folder);
    if kept.is_none() {
        std::fs::remove_dir_all(&folder)?;
    }
    result
}

fn check(folder: &Path) -> Result<()> {
    let at = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() as u32;
    let device = Device::new(at)?;
    let git = |arguments: &[&str], input: &[u8]| run(folder, "git", arguments, input);
    git(&["init", "--quiet", "--initial-branch=main", "."], b"")?;
    let home = folder.join("gnupg");
    std::fs::create_dir_all(&home)?;
    run(folder, "chmod", &["700", "gnupg"], b"")?;

    // The certificates, and what others make of them.
    let request = certificate::request(&device.version_key, WHO, at, random()?);
    let version_certificate = request.finish(&device.sign_version(request.to_sign()))?;
    let request = certificate::request(&device.seal_key, "", at, random()?);
    let seal_certificate = request.finish(&device.sign_seal(request.to_sign()))?;
    std::fs::write(folder.join("version-key.asc"), &version_certificate)?;
    std::fs::write(folder.join("seal-key.asc"), &seal_certificate)?;
    for (text, key) in [
        (&version_certificate, &device.version_key),
        (&seal_certificate, &device.seal_key),
    ] {
        let read = certificate::read(text)?;
        ensure(
            read.key == *key && holds(key, &read.claim)?,
            "we read our own certificate",
        )?;
    }
    let imported = run(folder, "gpg", &["--import", "version-key.asc"], b"")?;
    ensure(imported.contains("imported: 1"), "GnuPG imports the key of versions")?;
    let shown = run(folder, "gpg", &["--with-colons", "--list-keys"], b"")?;
    ensure(
        shown.contains(&hex(&device.version_key.fingerprint()).to_uppercase()),
        "GnuPG finds the same fingerprint",
    )?;
    let (theirs, _) = SignedPublicKey::from_string(&seal_certificate)?;
    theirs.verify_bindings()?;
    ensure(true, "rPGP accepts the key of seals")?;
    let theirs_fingerprint = pgp::types::KeyDetails::fingerprint(&theirs.primary_key).to_string();
    ensure(
        theirs_fingerprint == hex(&device.seal_key.fingerprint()),
        "rPGP finds the same fingerprint",
    )?;

    // A version, as Rev0 will make it.
    std::fs::write(folder.join("main.scad"), "cube(10);\n")?;
    git(&["add", "main.scad"], b"")?;
    let tree = git(&["write-tree"], b"")?;
    let unsigned = format!(
        "tree {}\nauthor {WHO} {at} +0100\ncommitter {WHO} {at} +0100\n\nMake a cube\n",
        tree.trim()
    );
    let draft = signature::sign(&device.version_key, unsigned.as_bytes(), at, random()?);
    let packet = draft.finish(&device.sign_version(draft.to_sign()))?;
    let version = commit::attach(unsigned.as_bytes(), &packet, true)?;
    let version_name = git(&["hash-object", "-t", "commit", "-w", "--stdin"], &version)?
        .trim()
        .to_owned();
    git(&["update-ref", "refs/heads/main", &version_name], b"")?;
    let word = git(&["verify-commit", "--raw", "main"], b"")?;
    ensure(
        word.contains("GOODSIG") && word.contains("VALIDSIG"),
        "Git and GnuPG accept a version",
    )?;

    // One byte of the version changed.
    let changed = String::from_utf8(version.clone())?.replace("Make a cube", "Make a cone");
    let name = git(&["hash-object", "-t", "commit", "-w", "--stdin"], changed.as_bytes())?;
    ensure(
        git(&["verify-commit", name.trim()], b"").is_err(),
        "Git and GnuPG refuse a changed version",
    )?;

    // The seal over it. The SHA-256 name is the same version in a repository that uses such names.
    let other = folder.join("sha256");
    std::fs::create_dir_all(&other)?;
    run(&other, "git", &["init", "--quiet", "--object-format=sha256", "."], b"")?;
    std::fs::write(other.join("main.scad"), "cube(10);\n")?;
    run(&other, "git", &["add", "main.scad"], b"")?;
    let other_tree = run(&other, "git", &["write-tree"], b"")?;
    let converted = String::from_utf8(version)?.replacen(tree.trim(), other_tree.trim(), 1);
    let covers = run(
        &other,
        "git",
        &["hash-object", "-t", "commit", "-w", "--stdin"],
        converted.as_bytes(),
    )?;
    let sealed = Seal {
        before: None,
        version: unhex(&version_name)?,
        covers: unhex(covers.trim())?,
    };
    let content = seal::write(&sealed, WHO, at)?;
    let started = Instant::now();
    let draft = signature::sign(&device.seal_key, &content, at, random()?);
    let packet = draft.finish(&device.sign_seal(draft.to_sign()))?;
    let took = started.elapsed();
    let object = commit::attach(&content, &packet, false)?;
    // An empty tree exists only once somebody writes it.
    git(&["hash-object", "-t", "tree", "-w", "--stdin"], b"")?;
    let seal_name = git(&["hash-object", "-t", "commit", "-w", "--stdin"], &object)?;
    git(&["update-ref", "refs/tau/seals/check", seal_name.trim()], b"")?;
    let complaints = git(&["fsck", "--strict", "--no-dangling"], b"")?;
    ensure(
        complaints.trim().is_empty(),
        "Git finds nothing wrong with the repository",
    )?;
    git(&["merge-base", "--is-ancestor", "main", "refs/tau/seals/check"], b"")?;

    // Read it back from Git, as another device would.
    let stored = Command::new("git")
        .current_dir(folder)
        .args(["cat-file", "commit", "refs/tau/seals/check"])
        .output()?
        .stdout;
    let (content, packet) = commit::split(&stored)?;
    let packet = packet.ok_or("the seal lost its signature")?;
    ensure(seal::read(&content)? == sealed, "we read our own seal")?;
    let theirs_signature = DetachedSignature::from_string(&armor::write(armor::Label::Signature, &packet, false))?.0;
    theirs_signature.verify(&theirs.primary_key, &content)?;
    ensure(true, "rPGP accepts the seal")?;
    ensure(
        holds(&device.seal_key, &signature::read(&packet, &content)?)?,
        "we accept the seal",
    )?;
    let mut changed = content.clone();
    let last = changed.len() - 2;
    changed[last] ^= 1;
    ensure(
        theirs_signature.verify(&theirs.primary_key, &changed[..]).is_err(),
        "rPGP refuses a changed seal",
    )?;
    ensure(signature::read(&packet, &changed).is_err(), "we refuse a changed seal")?;

    // Each half on its own is not enough, and no byte of the packet can change.
    let answer = packet.len() - signature::ED25519_SIGNATURE - signature::ML_DSA_SIGNATURE;
    for (at, what) in [
        (answer, "without the curve's half"),
        (packet.len() - 100, "without the lattice's half"),
    ] {
        let mut broken = packet.clone();
        broken[at] ^= 1;
        ensure(
            !holds(&device.seal_key, &signature::read(&broken, &content)?)?,
            &format!("we refuse a seal {what}"),
        )?;
        let theirs_view = DetachedSignature::from_string(&armor::write(armor::Label::Signature, &broken, false))?.0;
        ensure(
            theirs_view.verify(&theirs.primary_key, &content[..]).is_err(),
            &format!("rPGP refuses a seal {what}"),
        )?;
    }
    let mut missed = Vec::new();
    for at in 0..packet.len() {
        let mut broken = packet.clone();
        broken[at] ^= 1;
        if signature::read(&broken, &content).is_ok_and(|claim| holds(&device.seal_key, &claim).unwrap_or(false)) {
            missed.push(at);
        }
    }
    ensure(missed.is_empty(), "we refuse a seal with any one byte changed")?;

    let packed = |name: &str| -> Result<usize> {
        Ok(git(
            &["cat-file", "--batch-check=%(objectsize) %(objectsize:disk)"],
            name.as_bytes(),
        )?
        .split_whitespace()
        .nth(1)
        .ok_or("no size")?
        .parse()?)
    };
    println!(
        "\na version takes {} bytes in the repository and a seal {}",
        packed("main\n")?,
        packed("refs/tau/seals/check\n")?
    );
    println!("a seal took {took:.1?} to sign in software; build with --release for a fair figure");
    Ok(())
}

fn ensure(holds: bool, what: &str) -> Result<()> {
    println!("{} {what}", if holds { "yes" } else { "NO " });
    if holds { Ok(()) } else { Err(what.into()) }
}

/// Everything the tool said.
fn run(folder: &Path, tool: &str, arguments: &[&str], input: &[u8]) -> Result<String> {
    let home = folder.join("gnupg");
    let mut child = Command::new(tool)
        .current_dir(folder)
        .args(arguments)
        .env("GNUPGHOME", &home)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child.stdin.take().ok_or("no input")?.write_all(input)?;
    let output = child.wait_with_output()?;
    let said = String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr);
    if output.status.success() {
        Ok(said)
    } else {
        Err(format!("{tool} {arguments:?}: {said}").into())
    }
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut out = [0; N];
    getrandom::fill(&mut out).map_err(|problem| problem.to_string())?;
    Ok(out)
}

fn unhex<const N: usize>(text: &str) -> Result<[u8; N]> {
    let bytes = (0..text.len() / 2)
        .map(|at| u8::from_str_radix(&text[2 * at..2 * at + 2], 16))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(bytes.try_into().map_err(|_| "wrong length")?)
}
