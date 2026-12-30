//! Machine, compiler, library, and git metadata collection for reproducible JSON reports.

use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::blood::BloodProbeReport;
use crate::corpus::Corpus;
use crate::json::Json;
use crate::sha256::sha256_short_hex;

pub const MATH_CORE_VERSION: &str = "0.9.1";

fn try_read_trim(path: &str) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn cpu_model() -> Option<String> {
    let text = fs::read_to_string("/proc/cpuinfo").ok()?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("model name") {
            if let Some((_, val)) = rest.split_once(':') {
                return Some(val.trim().to_string());
            }
        }
    }
    None
}

fn total_mem_mb() -> Option<u64> {
    let text = fs::read_to_string("/proc/meminfo").ok()?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kb / 1024);
        }
    }
    None
}

fn load_avg() -> Option<Vec<f64>> {
    let text = fs::read_to_string("/proc/loadavg").ok()?;
    let nums: Vec<f64> = text
        .split_whitespace()
        .take(3)
        .filter_map(|s| s.parse::<f64>().ok())
        .collect();
    if nums.len() == 3 { Some(nums) } else { None }
}

fn kernel_release() -> Option<String> {
    try_read_trim("/proc/sys/kernel/osrelease")
}

fn git_info(repo_root: &Path) -> Option<(String, bool)> {
    let rev = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo_root)
        .output()
        .ok()?;
    if !rev.status.success() {
        return None;
    }
    let commit = String::from_utf8(rev.stdout).ok()?.trim().to_string();
    let dirty = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(repo_root)
        .output()
        .ok()
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);
    Some((commit, dirty))
}

/// Convert UNIX epoch seconds to ISO-8601 UTC string (Howard Hinnant's civil-from-days algorithm).
fn utc_iso8601_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

fn inspect_blatex_lib(probe: Option<&BloodProbeReport>) -> Json {
    let lib_path = Path::new(env!("BLATEX_LIB_PATH"));
    let header_path = Path::new(env!("BLATEX_HEADER_PATH"));

    let (exists, size_bytes, sha256) = match fs::read(lib_path) {
        Ok(bytes) => (true, Some(bytes.len() as u64), Some(sha256_short_hex(&bytes))),
        Err(_) => (false, None, None),
    };

    let header_decl = fs::read_to_string(header_path).ok().and_then(|s| {
        s.lines()
            .find(|l| l.contains("blatex_render("))
            .map(|l| l.trim().to_string())
    });

    let probe_json = match probe {
        Some(p) => Json::obj(vec![
            ("healthy", Json::Bool(p.healthy)),
            ("isStub", Json::Bool(p.is_stub)),
            ("trapCode", Json::Int(p.trap_code as i64)),
            ("fracPreview", Json::str(&p.frac_output_preview)),
            ("supPreview", Json::str(&p.sup_output_preview)),
            ("detail", Json::str(&p.detail)),
        ]),
        None => Json::Null,
    };

    Json::obj(vec![
        ("linked", Json::Bool(cfg!(feature = "blood"))),
        ("path", Json::str(lib_path.display().to_string())),
        ("exists", Json::Bool(exists)),
        ("sizeBytes", size_bytes.map(Json::Uint).unwrap_or(Json::Null)),
        ("sha256", Json::opt_str(sha256)),
        ("headerDecl", Json::opt_str(header_decl)),
        ("probe", probe_json),
    ])
}

pub fn collect_metadata(
    argv: &[String],
    corpus_source: &str,
    corpus: &Corpus,
    probe: Option<&BloodProbeReport>,
) -> Json {
    let repo_root = Path::new(env!("BLATEX_REPO_ROOT"));
    let cpu_count = std::thread::available_parallelism()
        .map(|n| n.get() as u64)
        .unwrap_or(0);
    let git_json = match git_info(repo_root) {
        Some((commit, dirty)) => Json::obj(vec![
            ("commit", Json::str(commit)),
            ("dirty", Json::Bool(dirty)),
        ]),
        None => Json::Null,
    };

    let disclosures = vec![
        Json::str(
            "Output format difference: Blood always emits `xmlns=\"http://www.w3.org/1998/Math/MathML\"` \
             and wraps output in `<semantics><mrow>...</mrow><annotation encoding=\"application/x-tex\">...</annotation></semantics>`. \
             `math-core` default omits both `xmlns` and `<annotation>`, so `math-core-annotated` \
             (`xml_namespace: true, annotation: true`) is also measured for an annotation-matched comparison.",
        ),
        Json::str(
            "Target dialect & semantics: `math-core` targets strict MathML Core with semantic enrichment, \
             equation numbering/tagging, and macro/unicode-math tables; Blood emits MathML directly in a single pass. \
             Output trees and byte sizes differ legitimately and reflect different feature scopes, not a pure language-level comparison.",
        ),
        Json::str(
            "Memory & FFI boundary: Blood is invoked across a C FFI boundary (`blatex_render`) into a caller-reused \
             scratch buffer (internally allocating a Blood `Bytes` buffer and copying out); `math-core` is invoked \
             in-process in Rust, allocating a fresh `Arena` and returning a heap-allocated `String` per call.",
        ),
        Json::str(
            "Document workloads (`article/*`) measure Blood's native whole-document LaTeX-to-HTML renderer only \
             and are reported separately because `math-core` is a math-snippet renderer without a LaTeX article parser.",
        ),
    ];

    let reproducible = Json::obj(vec![
        (
            "exportCorpus",
            Json::str("node bench/native/scripts/export-corpus.mjs --out build/rustbench/corpus.tsv"),
        ),
        (
            "buildRelease",
            Json::str(
                "CARGO_TARGET_DIR=build/rustbench/target CARGO_BUILD_JOBS=2 cargo build --release --manifest-path bench/native/Cargo.toml",
            ),
        ),
        (
            "runFull",
            Json::str(
                "build/rustbench/target/release/blatex-native-bench --corpus build/rustbench/corpus.tsv --json build/rustbench/results.json",
            ),
        ),
        (
            "runQuick",
            Json::str(
                "build/rustbench/target/release/blatex-native-bench --quick --corpus build/rustbench/corpus.tsv --json build/rustbench/quick.json",
            ),
        ),
    ]);

    Json::obj(vec![
        ("timestamp", Json::str(utc_iso8601_now())),
        ("os", Json::str(std::env::consts::OS)),
        ("arch", Json::str(std::env::consts::ARCH)),
        ("kernel", Json::opt_str(kernel_release())),
        ("cpuModel", Json::opt_str(cpu_model())),
        ("cpuCount", Json::Uint(cpu_count)),
        (
            "cpuGovernor",
            Json::opt_str(try_read_trim(
                "/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor",
            )),
        ),
        (
            "cpuBoost",
            Json::opt_str(try_read_trim("/sys/devices/system/cpu/cpufreq/boost")),
        ),
        (
            "intelNoTurbo",
            Json::opt_str(try_read_trim(
                "/sys/devices/system/cpu/intel_pstate/no_turbo",
            )),
        ),
        (
            "totalMemMB",
            total_mem_mb().map(Json::Uint).unwrap_or(Json::Null),
        ),
        (
            "loadAvgAtStart",
            load_avg()
                .map(|v| Json::Array(v.into_iter().map(Json::Float).collect()))
                .unwrap_or(Json::Null),
        ),
        ("rustc", Json::str(env!("BENCH_RUSTC_VERSION"))),
        ("target", Json::str(env!("BENCH_TARGET"))),
        ("profile", Json::str(env!("BENCH_PROFILE"))),
        ("optLevel", Json::str(env!("BENCH_OPT_LEVEL"))),
        (
            "crates",
            Json::obj(vec![("math-core", Json::str(MATH_CORE_VERSION))]),
        ),
        ("blatexLib", inspect_blatex_lib(probe)),
        ("git", git_json),
        (
            "corpus",
            Json::obj(vec![
                ("source", Json::str(corpus_source)),
                ("sha256", Json::str(&corpus.sha256)),
                ("seed", Json::Uint(corpus.seed)),
                ("corpusFormulas", Json::Uint(corpus.corpus_formulas.len() as u64)),
                ("variableFormulas", Json::Uint(corpus.variable_formulas.len() as u64)),
                ("articles", Json::Uint(corpus.articles.len() as u64)),
            ]),
        ),
        (
            "argv",
            Json::Array(argv.iter().map(|s| Json::str(s)).collect()),
        ),
        ("disclosures", Json::Array(disclosures)),
        ("reproducibleCommands", reproducible),
    ])
}
