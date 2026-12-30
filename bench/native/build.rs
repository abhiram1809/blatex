use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .expect("bench/native should live two levels under repo root")
        .to_path_buf();

    let lib_dir = env::var("BLATEX_LIB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| repo_root.join("build"));
    let staticlib_path = lib_dir.join("libblatex.a");
    let header_path = lib_dir.join("blatex.h");

    println!("cargo:rerun-if-env-changed=BLATEX_LIB_DIR");
    println!("cargo:rerun-if-changed={}", staticlib_path.display());
    println!("cargo:rerun-if-changed={}", header_path.display());

    println!("cargo:rustc-env=BLATEX_REPO_ROOT={}", repo_root.display());
    println!("cargo:rustc-env=BLATEX_LIB_PATH={}", staticlib_path.display());
    println!("cargo:rustc-env=BLATEX_HEADER_PATH={}", header_path.display());
    println!(
        "cargo:rustc-env=BENCH_PROFILE={}",
        env::var("PROFILE").unwrap_or_else(|_| "unknown".into())
    );
    println!(
        "cargo:rustc-env=BENCH_OPT_LEVEL={}",
        env::var("OPT_LEVEL").unwrap_or_else(|_| "unknown".into())
    );
    println!(
        "cargo:rustc-env=BENCH_TARGET={}",
        env::var("TARGET").unwrap_or_else(|_| "unknown".into())
    );

    let rustc = env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
    let rustc_version = Command::new(&rustc)
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=BENCH_RUSTC_VERSION={rustc_version}");

    if env::var_os("CARGO_FEATURE_BLOOD").is_some() {
        if !staticlib_path.exists() {
            panic!(
                "Feature `blood` is enabled but static library was not found at {}. \
                 Build it with `sh scripts/build.sh native` or build with `--no-default-features` \
                 to test math-core independently.",
                staticlib_path.display()
            );
        }
        println!("cargo:rustc-link-search=native={}", lib_dir.display());
        println!("cargo:rustc-link-lib=static=blatex");
    }
}
