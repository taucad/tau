//! Names the exact code this core is built from, for `kernel::BUILD`.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;

fn main() -> std::io::Result<()> {
    println!("cargo::rerun-if-changed=Cargo.lock");
    println!("cargo::rerun-if-changed=src");
    let mut files = vec![PathBuf::from("Cargo.lock")];
    let mut folders = vec![PathBuf::from("src")];
    if std::env::var_os("CARGO_FEATURE_REPLICAD").is_some() {
        println!("cargo::rerun-if-changed=replicad");
        folders.extend(["src", "cpp", "js", "occt"].map(|folder| PathBuf::from("replicad").join(folder)));
        files.extend(["replicad.js", "font.txt"].map(|file| PathBuf::from("replicad/native").join(file)));
    }
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() { folders.push(path) } else { files.push(path) }
        }
    }
    files.sort();
    let mut hasher = DefaultHasher::new();
    for file in files {
        std::fs::read(file)?.hash(&mut hasher);
    }
    println!("cargo::rustc-env=REV_ZERO_BUILD={:016x}", hasher.finish());
    Ok(())
}
