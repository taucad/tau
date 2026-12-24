//! Names the exact set of dependencies this core is built from, for `kernel::BUILD`.

use std::hash::{DefaultHasher, Hash, Hasher};

fn main() -> std::io::Result<()> {
    println!("cargo::rerun-if-changed=Cargo.lock");
    let mut hasher = DefaultHasher::new();
    std::fs::read("Cargo.lock")?.hash(&mut hasher);
    println!("cargo::rustc-env=REV_ZERO_DEPENDENCIES={:016x}", hasher.finish());
    Ok(())
}
