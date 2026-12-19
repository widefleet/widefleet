fn main() {
    // Limit this optional analysis within the builder's shared Worker isolate.
    if std::env::var("CARGO_CFG_TARGET_FAMILY").as_deref() == Ok("wasm") {
        println!("cargo:rustc-link-arg=--max-memory=33554432");
    }
}
