//! Compiles the bindings against the OpenCascade that `scripts/build-replicad.sh` prepared.

use std::path::{Path, PathBuf};
use std::{env, fs};

type Error = Box<dyn std::error::Error>;

fn main() -> Result<(), Error> {
    println!("cargo::rerun-if-changed=build.rs");
    let is_apple = env::var("CARGO_CFG_TARGET_VENDOR")? == "apple";
    if is_apple {
        println!("cargo::rustc-link-lib=framework=JavaScriptCore");
    }
    // Everything below is for Replicad. A circuit needs JavaScriptCore alone.
    if env::var_os("CARGO_FEATURE_OCCT").is_none() {
        return if is_apple { Ok(()) } else { pkg_config::Config::new().probe("javascriptcoregtk-4.1").map(drop).map_err(Into::into) };
    }
    println!("cargo::rerun-if-changed=cpp");
    println!("cargo::rerun-if-changed=native/replicad.js");
    println!("cargo::rerun-if-changed=native/solidgrad.js");
    println!("cargo::rerun-if-changed=native/font.txt");
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?).join("native");
    let place = match env::var("TARGET")?.as_str() {
        "aarch64-apple-ios" => "device",
        "aarch64-apple-ios-sim" => "simulator",
        "aarch64-apple-darwin" => "mac",
        _ => "linux",
    };
    let native = root.join(place);
    if !native.join("lib").is_dir() || !root.join("replicad.js").is_file() {
        return Err(format!("run scripts/build-replicad.sh {place} first").into());
    }
    let headers = headers(&native.join("include"))?;
    let mut build = cc::Build::new();
    build.cpp(true).std("c++20").warnings(false).opt_level(2);
    build.flag("-isystem").flag(headers.to_string_lossy().as_ref());
    if place == "linux" {
        for include in pkg_config::Config::new().probe("javascriptcoregtk-4.1")?.include_paths {
            build.include(include);
        }
    }
    build.file("cpp/bindings.cpp").file("cpp/gaps.cpp").file("cpp/kernel.cpp").file("cpp/shapes.cpp").compile("rev_zero_replicad");

    println!("cargo::rustc-link-search=native={}", native.join("lib").display());
    let mut libraries: Vec<String> = fs::read_dir(native.join("lib"))?
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.strip_prefix("lib")?.strip_suffix(".a").map(str::to_owned))
        .collect();
    libraries.sort();
    // OpenCascade's libraries refer to each other in both directions.
    if place == "linux" {
        println!("cargo::rustc-link-arg=-Wl,--start-group");
    }
    for library in libraries {
        println!("cargo::rustc-link-lib=static:-bundle={library}");
    }
    Ok(())
}

fn headers(include: &Path) -> Result<PathBuf, Error> {
    let mut folders = vec![include.to_owned()];
    while let Some(folder) = folders.pop() {
        if folder.join("TopoDS_Shape.hxx").is_file() {
            return Ok(folder);
        }
        for entry in fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                folders.push(path);
            }
        }
    }
    Err("OpenCascade's headers are missing".into())
}
