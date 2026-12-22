#![cfg(bv_native)]

use brinevault::sha256;
use std::{
    env, fs,
    io::Write,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicUsize, Ordering},
};
const GOLDEN: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden");
const ROOT: &str = "9fb55b6f2492df018a2010e1567058eccc82f87bff580cae2b28e7c101edf847";
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let path = env::temp_dir().join(format!(
            "bv-native-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn run(&self, manifest: &Path, root: &str, objects: &Path, extra: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_bv"))
            .arg("native-restore")
            .arg(manifest)
            .arg("--objects")
            .arg(objects)
            .arg("--manifest-sha256")
            .arg(root)
            .arg("--out")
            .arg(self.0.join("restored"))
            .arg("--json")
            .args(extra)
            .output()
            .unwrap()
    }
    fn check_no_output(&self) {
        assert!(!self.0.join("restored").exists());
        assert!(
            !fs::read_dir(&self.0).unwrap().any(|p| p
                .unwrap()
                .path()
                .extension()
                .is_some_and(|e| e == "part"))
        );
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn hash(data: &[u8]) -> String {
    sha256(data)
        .unwrap()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn golden() -> (PathBuf, PathBuf) {
    (
        Path::new(GOLDEN).join("manifest.json"),
        Path::new(GOLDEN).join("objects"),
    )
}
#[test]
fn b02_golden_cli_json_range_and_no_clobber() {
    let (plan, objects) = golden();
    let temp = Temp::new();
    for (extra, data, kind) in [
        (&[][..], &b"helloworld"[..], "whole"),
        (&["--range", "3:7"][..], &b"lowo"[..], "frames"),
    ] {
        let out = temp.run(&plan, ROOT, &objects, extra);
        assert!(out.status.success(), "{:?}", out);
        assert!(String::from_utf8_lossy(&out.stdout).contains(kind));
        let path = temp.0.join("restored");
        assert_eq!(fs::read(&path).unwrap(), data);
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        let again = temp.run(&plan, ROOT, &objects, &[]);
        assert!(!again.status.success());
        assert!(String::from_utf8_lossy(&again.stderr).contains("destination_exists"));
        assert_eq!(fs::read(&path).unwrap(), data);
        fs::remove_file(path).unwrap();
    }
}
#[test]
fn b03_untrusted_wrong_whole_and_unsupported_manifests() {
    let (plan, objects) = golden();
    let temp = Temp::new();
    let bad = temp.run(&plan, &"0".repeat(64), &objects, &[]);
    assert!(String::from_utf8_lossy(&bad.stderr).contains("untrusted_manifest"));
    let text = fs::read_to_string(&plan).unwrap();
    let malformed = temp.0.join("altered.json");
    for (case, error) in [
        (text.replace("936a185c", "036a185c"), "whole_checksum"),
        (text.replace("2cf24dba", "0cf24dba"), "frame_checksum"),
        (
            text.replacen("\"format\": 1", "\"format\": 1, \"base\": 0", 1),
            "invalid_manifest",
        ),
        (text.replace("\"gzip\"", "\"unknown\""), "invalid_manifest"),
        (
            text.replace("\"format\": 1", "\"format\": 2"),
            "invalid_manifest",
        ),
        (
            text.replace(&"1".repeat(32), "../../../../../../etc/passwd"),
            "invalid_manifest",
        ),
        (
            text.replace("\"length\": 5", "\"length\": -1"),
            "invalid_manifest",
        ),
        (
            text.replace("\"offset\": 5", "\"offset\": 1e100"),
            "invalid_manifest",
        ),
        (
            text.replace("\"index\": 1", "\"index\": 0"),
            "invalid_manifest",
        ),
        (
            text.replace("\"stored\": 25", "\"stored\": 24"),
            "stored_checksum",
        ),
        ("[".repeat(5000) + &"]".repeat(5000), "invalid_manifest"),
    ] {
        fs::write(&malformed, &case).unwrap();
        let output = temp.run(&malformed, &hash(case.as_bytes()), &objects, &[]);
        assert!(!output.status.success());
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(error),
            "{:?}",
            output
        );
        temp.check_no_output();
    }
}
#[test]
fn b03_object_symlink_missing_and_torn_write() {
    let (plan, objects) = golden();
    let temp = Temp::new();
    let key = "0".repeat(32);
    let path = temp.0.join(&key);
    symlink(objects.join(&key), &path).unwrap();
    let denied = temp.run(&plan, ROOT, &temp.0, &["--range", "0:1"]);
    assert!(!denied.status.success());
    temp.check_no_output();
    fs::remove_file(&path).unwrap();
    fs::copy(objects.join(&key), &path).unwrap();
    let missing = temp.run(&plan, ROOT, &temp.0, &[]);
    assert!(!missing.status.success());
    temp.check_no_output();
    fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(&[0])
        .unwrap();
    let torn = temp.run(&plan, ROOT, &temp.0, &[]);
    assert!(String::from_utf8_lossy(&torn.stderr).contains("stored_checksum"));
    temp.check_no_output();
}
