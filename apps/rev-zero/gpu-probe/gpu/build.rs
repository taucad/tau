fn main(){let o=std::env::var("OUT_DIR").unwrap();for f in ["shim.cpp","body.inc","Field.h"]{println!("cargo:rerun-if-changed={f}")}
 assert!(std::process::Command::new("clang++").args(["-std=c++20","-O2","-march=native","-ffp-contract=fast","-w","-c","shim.cpp","-o"]).arg(format!("{o}/shim.o")).status().unwrap().success());
 assert!(std::process::Command::new("ar").args(["rcs"]).arg(format!("{o}/libshim.a")).arg(format!("{o}/shim.o")).status().unwrap().success());
 println!("cargo:rustc-link-search={o}\ncargo:rustc-link-lib=static=shim\ncargo:rustc-link-lib={}",if cfg!(target_os="macos"){"c++"}else{"stdc++"});}
