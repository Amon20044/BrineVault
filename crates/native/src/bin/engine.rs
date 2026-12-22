//! Private byte pump. stdout is exclusively the binary protocol, even on error.
use std::process::ExitCode;
fn main() -> ExitCode {
    #[cfg(bv_native)]
    if brinevault::serve_engine(&mut std::io::stdin().lock(), &mut std::io::stdout().lock()).is_ok()
    {
        return ExitCode::SUCCESS;
    }
    ExitCode::FAILURE
}
