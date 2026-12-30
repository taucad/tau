//! Compiles the interface against the MuJoCo that `scripts/build-physics.sh` prepared.

use std::path::PathBuf;
use std::{env, fs};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo::rerun-if-changed=cpp");
    let place = match env::var("TARGET")?.as_str() {
        "aarch64-apple-ios" => "device",
        "aarch64-apple-ios-sim" => "simulator",
        "aarch64-apple-darwin" => "mac",
        _ => "linux",
    };
    let native = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?).join("native").join(place);
    println!("cargo::rerun-if-changed={}", native.join("made").display());
    if !native.join("lib").is_dir() {
        return Err(format!("run scripts/build-physics.sh {place} first").into());
    }
    let mut build = cc::Build::new();
    build.cpp(true).std("c++20").opt_level(2).flag("-isystem").flag(native.join("include").to_string_lossy().as_ref());
    build.file("cpp/solver.cpp").compile("rev_zero_physics");

    println!("cargo::rustc-link-search=native={}", native.join("lib").display());
    let mut libraries: Vec<String> = fs::read_dir(native.join("lib"))?
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.strip_prefix("lib")?.strip_suffix(".a").map(str::to_owned))
        .collect();
    // MuJoCo comes first, because it calls the others.
    libraries.sort_by_key(|name| (name != "mujoco", name.clone()));
    for library in libraries {
        println!("cargo::rustc-link-lib=static:-bundle={library}");
    }
    Ok(())
}
