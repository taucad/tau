use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::copy("memory.x", out.join("memory.x")).unwrap();
    println!("cargo::rustc-link-search={}", out.display());
    println!("cargo::rerun-if-changed=memory.x");
    println!("cargo::rerun-if-changed=radio");
    assert!(
        env::var_os("CARGO_FEATURE_WIRE").is_some() || PathBuf::from("radio/43439A0.bin").exists(),
        "the radio's firmware is not here: run tools/fetch-radio.sh first"
    );
    for arg in ["--nmagic", "-Tlink.x", "-Tlink-rp.x"] {
        println!("cargo::rustc-link-arg-bins={arg}");
    }
}
