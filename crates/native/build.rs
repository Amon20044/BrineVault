// Make a narrow ABI adapter against the target operating system's own headers.
use std::{env, path::PathBuf, process::Command};
fn main() {
    println!("cargo::rustc-check-cfg=cfg(bv_native)");
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    if !matches!(os.as_str(), "macos" | "linux") {
        return;
    }
    println!("cargo::rustc-cfg=bv_native");
    println!("cargo::rerun-if-changed=src/system.c");
    println!("cargo::rerun-if-env-changed=CC");
    println!("cargo::rerun-if-env-changed=AR");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = out.join("system.o");
    let cc = env::var_os("CC").unwrap_or_else(|| "cc".into());
    let ar = env::var_os("AR").unwrap_or_else(|| "ar".into());
    assert!(
        Command::new(cc)
            .args([
                "-std=c11",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-fPIC",
                "-c",
                "src/system.c",
                "-o"
            ])
            .arg(&object)
            .status()
            .expect("system C compiler required")
            .success(),
        "cannot compile zlib and SHA-256 bindings"
    );
    assert!(
        Command::new(ar)
            .arg("crs")
            .arg(out.join("libbvsystem.a"))
            .arg(object)
            .status()
            .expect("system archiver required")
            .success()
    );
    println!("cargo::rustc-link-search=native={}", out.display());
    println!("cargo::rustc-link-lib=static=bvsystem");
    println!("cargo::rustc-link-lib=z");
    if os == "linux" {
        println!("cargo::rustc-link-lib=crypto");
    }
}
