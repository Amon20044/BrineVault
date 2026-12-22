fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var("TARGET").as_deref() == Ok("wasm32-unknown-unknown") {
        // Eight MiB for the stack, fixed frame buffers, gzip state and allocator.
        println!("cargo::rustc-link-arg-cdylib=--max-memory=8388608");
    }
}
