//! Operator CLI. Only the native-restore command consumes offline snapshots.
use std::{
    env,
    ffi::OsString,
    path::PathBuf,
    process::{Command, ExitCode},
};

const USAGE: &str = "bv native-restore MANIFEST --objects DIR --manifest-sha256 TRUSTED_HEX --out NEW_FILE [--range START:END] [--json]\nSTART is inclusive. END is exclusive. Keep the manifest digest separate from the snapshot.";

#[cfg(bv_native)]
fn native(args: &[OsString], json: bool) -> Result<(), &'static str> {
    use brinevault::{Integrity, LocalStore, Manifest};
    let usage = "invalid_arguments";
    let manifest = args.first().ok_or(usage)?;
    let (mut objects, mut out, mut trusted, mut range) = (None, None, None, None);
    let mut rest = args[1..].iter();
    while let Some(arg) = rest.next() {
        match arg.to_str() {
            Some("--json") => (),
            Some("--objects") if objects.is_none() => objects = Some(rest.next().ok_or(usage)?),
            Some("--out") if out.is_none() => out = Some(rest.next().ok_or(usage)?),
            Some("--manifest-sha256") if trusted.is_none() => {
                let hex = rest.next().and_then(|s| s.to_str()).ok_or(usage)?;
                if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(usage);
                }
                let mut digest = [0; 32];
                for (i, b) in digest.iter_mut().enumerate() {
                    *b = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|_| usage)?;
                }
                trusted = Some(digest);
            }
            Some("--range") if range.is_none() => {
                let (a, b) = rest
                    .next()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.split_once(':'))
                    .ok_or(usage)?;
                range = Some(
                    a.parse::<u64>().map_err(|_| usage)?..b.parse::<u64>().map_err(|_| usage)?,
                );
            }
            _ => return Err(usage),
        }
    }
    let objects = objects.ok_or(usage)?;
    let out = out.ok_or(usage)?;
    let plan = Manifest::from_export(manifest, trusted.ok_or(usage)?).map_err(|e| e.code())?;
    let store = LocalStore::new(objects).map_err(|e| brinevault::Error::Io(e).code())?;
    let bytes = range
        .as_ref()
        .map_or(plan.size, |r| r.end.saturating_sub(r.start));
    let integrity = plan.restore(&store, range, out).map_err(|e| e.code())?;
    let scope = match integrity {
        Integrity::Whole => "whole",
        Integrity::Frames => "frames",
    };
    if json {
        println!("{{\"bytes\":{bytes},\"integrity\":\"{scope}\"}}");
    } else {
        println!("Restored {bytes} bytes. Verified {scope}.");
    }
    Ok(())
}

#[cfg(not(bv_native))]
fn native(_args: &[OsString], _json: bool) -> Result<(), &'static str> {
    Err("native_restore_unsupported_platform")
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.first().is_some_and(|s| s == "native-restore") {
        if args.get(1).is_some_and(|s| s == "--help") {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        let json = args.iter().any(|s| s == "--json");
        if let Err(code) = native(&args[1..], json) {
            if json {
                eprintln!("{{\"error\":\"{code}\"}}");
            } else if code == "invalid_arguments" {
                eprintln!("{USAGE}");
            } else {
                eprintln!("bv native-restore failed ({code})");
            }
            return ExitCode::from(if code == "invalid_arguments" { 2 } else { 1 });
        }
        return ExitCode::SUCCESS;
    }
    // Resolve the application from this build or an explicit trusted path.
    // No search for code in the working directory and no shell interpretation.
    let home = env::var_os("BV_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let mut command = Command::new("node");
    command.arg(home.join("src/cli.mjs")).args(args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let _ = command.exec(); // Returns only if exec itself failed.
    }
    #[cfg(not(unix))]
    if let Ok(status) = command.status() {
        return ExitCode::from(status.code().unwrap_or(1) as u8);
    }
    eprintln!("bv requires Node.js 24 on PATH for this command");
    ExitCode::from(1)
}
