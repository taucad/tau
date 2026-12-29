//! Names the exact code this core is built from, for `kernel::BUILD`, and lists the OpenSCAD
//! libraries it carries, for `libraries.rs`.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

fn main() -> std::io::Result<()> {
    println!("cargo::rerun-if-changed=Cargo.lock");
    println!("cargo::rerun-if-changed=src");
    println!("cargo::rerun-if-changed=libraries");
    println!("cargo::rerun-if-changed=surfaces");
    println!("cargo::rerun-if-changed=workshop");
    let libraries = files_in(vec![PathBuf::from("libraries")])?;
    list(&libraries)?;
    let mut files = vec![PathBuf::from("Cargo.lock")];
    let mut folders = vec![PathBuf::from("src"), PathBuf::from("surfaces"), PathBuf::from("workshop")];
    if std::env::var_os("CARGO_FEATURE_REPLICAD").is_some() {
        println!("cargo::rerun-if-changed=replicad");
        folders.extend(["src", "cpp", "js", "occt"].map(|folder| PathBuf::from("replicad").join(folder)));
        files.extend(["replicad.js", "font.txt"].map(|file| PathBuf::from("replicad/native").join(file)));
    }
    files.extend(files_in(folders)?);
    files.extend(libraries);
    files.sort();
    let mut hasher = DefaultHasher::new();
    for file in files {
        std::fs::read(file)?.hash(&mut hasher);
    }
    println!("cargo::rustc-env=REV_ZERO_BUILD={:016x}", hasher.finish());
    Ok(())
}

fn files_in(mut folders: Vec<PathBuf>) -> std::io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() { folders.push(path) } else { files.push(path) }
        }
    }
    Ok(files)
}

/// Write the libraries as an array of names and texts, in order of name.
fn list(files: &[PathBuf]) -> std::io::Result<()> {
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap_or_default());
    let mut entries: Vec<(String, PathBuf)> = files
        .iter()
        .filter(|file| file.extension().is_some_and(|ending| ending == "scad"))
        .filter_map(|file| {
            let name = file.strip_prefix("libraries").ok()?.to_string_lossy().replace('\\', "/");
            Some((name, root.join(file)))
        })
        .collect();
    entries.sort();
    let entries: Vec<String> =
        entries.iter().map(|(name, file)| format!("({name:?}, include_str!({:?}))", file.display().to_string())).collect();
    let out = std::env::var_os("OUT_DIR").unwrap_or_default();
    std::fs::write(Path::new(&out).join("libraries.rs"), format!("&[{}]", entries.join(",\n")))
}
