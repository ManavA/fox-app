fn main() {
    println!("cargo:rerun-if-env-changed=GHOSTTY_VT_LIB_DIR");
    if std::env::var_os("CARGO_FEATURE_SCREEN").is_some() {
        let directory = std::env::var("GHOSTTY_VT_LIB_DIR")
            .expect("the screen feature needs GHOSTTY_VT_LIB_DIR; run build-libghostty.sh");
        println!("cargo:rerun-if-changed={directory}/libghostty-vt.a");
        println!("cargo:rustc-link-search=native={directory}");
        println!("cargo:rustc-link-lib=static=ghostty-vt");
    }
}
