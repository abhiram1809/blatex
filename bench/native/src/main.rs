mod blood;
mod corpus;
mod json;
mod math_core_engine;
mod meta;
mod sha256;
mod stats;
mod validate;

use std::env;
use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use blood::{BloodProbeReport, BloodRenderer};
use corpus::{Article, Corpus, MathItem, Workload, WorkloadKind, build_workloads, parse_corpus};
use json::Json;
use math_core_engine::{MathCoreEngine, MathCoreVariant};
use sha256::Sha256;
use stats::{PairedRatio, Summary, paired_speedup, summarize};
use validate::{validate_document_output, validate_math_output};

const HELP: &str = "\
Usage: blatex-native-bench [options]

  --quick                 Dry-run / smoke mode (5 rounds, 5ms target, 15ms warmup, skips formula/*)
  --json <path>           Write full JSON results (metadata, stats, raw per-round timings)
  --corpus <path>         Path to length-prefixed corpus from export-corpus.mjs
                          (omit to generate on the fly via node)
  --engines <list>        Comma list from: blood, math-core, math-core-annotated
                          (default: all compiled engines)
  --workloads <list>      Comma list of groups (suite,category,variable,formula,article)
                          or id prefixes (e.g. suite/mixed,variable/generated)
  --include-formulas      Include all 40 single-formula workloads (default: full yes, quick no)
  --no-formulas           Exclude single-formula workloads
  --with-documents        Include Blood-only native article/* workloads (default when blood enabled)
  --no-documents          Exclude Blood-only native article/* workloads
  --rounds <n>            Measured rounds per workload (default 15, quick 5)
  --target-ms <n>         Target duration per sample in ms (default 30, quick 5)
  --warmup-ms <n>         Warmup time per engine per workload in ms (default 150, quick 15)
  --seed <n>              Seed when auto-generating corpus (default 1)
  --variable-count <n>    Variable formula count when auto-generating corpus (default 500)
  --lenient-blocks        Do not require exact display=\"block\" count in document validation
  --validate-only         Validate all outputs and determinism without timing
  --allow-debug           Allow timing a non-release build (for testing only)
  --list                  List selected workloads and exit
  --quiet                 Less console output
  -h, --help              Show this help
";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EngineId {
    Blood,
    MathCoreDefault,
    MathCoreAnnotated,
}

impl EngineId {
    fn as_str(self) -> &'static str {
        match self {
            EngineId::Blood => "blood",
            EngineId::MathCoreDefault => "math-core",
            EngineId::MathCoreAnnotated => "math-core-annotated",
        }
    }

    fn label(self) -> &'static str {
        match self {
            EngineId::Blood => "Blood (FFI)",
            EngineId::MathCoreDefault => MathCoreVariant::Default.label(),
            EngineId::MathCoreAnnotated => MathCoreVariant::Annotated.label(),
        }
    }

    fn parse(s: &str) -> Result<Self, String> {
        match s {
            "blood" => Ok(EngineId::Blood),
            "math-core" => Ok(EngineId::MathCoreDefault),
            "math-core-annotated" => Ok(EngineId::MathCoreAnnotated),
            other => Err(format!(
                "unknown engine {other:?} (expected one of: blood, math-core, math-core-annotated)"
            )),
        }
    }
}

struct Options {
    quick: bool,
    json: Option<PathBuf>,
    corpus: Option<PathBuf>,
    engines: Vec<EngineId>,
    workloads: Option<Vec<String>>,
    include_formulas: Option<bool>,
    include_documents: Option<bool>,
    rounds: usize,
    target_ms: u64,
    warmup_ms: u64,
    seed: u64,
    variable_count: usize,
    strict_blocks: bool,
    validate_only: bool,
    allow_debug: bool,
    list: bool,
    quiet: bool,
}

fn parse_args(args: &[String]) -> Result<Option<Options>, String> {
    let mut quick = false;
    let mut json = None;
    let mut corpus = None;
    let mut engines_raw: Option<Vec<EngineId>> = None;
    let mut workloads = None;
    let mut include_formulas = None;
    let mut include_documents = None;
    let mut rounds = None;
    let mut target_ms = None;
    let mut warmup_ms = None;
    let mut seed = 1u64;
    let mut variable_count = 500usize;
    let mut strict_blocks = true;
    let mut validate_only = false;
    let mut allow_debug = false;
    let mut list = false;
    let mut quiet = false;

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let need = |idx: usize, flag: &str| -> Result<&str, String> {
            args.get(idx + 1)
                .map(|s| s.as_str())
                .ok_or_else(|| format!("{flag} requires a value"))
        };
        match a {
            "--quick" => quick = true,
            "--json" => {
                json = Some(PathBuf::from(need(i, a)?));
                i += 1;
            }
            "--corpus" => {
                corpus = Some(PathBuf::from(need(i, a)?));
                i += 1;
            }
            "--engines" => {
                let raw = need(i, a)?;
                i += 1;
                let mut list_e = Vec::new();
                for part in raw.split(',').filter(|s| !s.is_empty()) {
                    let id = EngineId::parse(part)?;
                    if !list_e.contains(&id) {
                        list_e.push(id);
                    }
                }
                if list_e.is_empty() {
                    return Err("--engines must specify at least one engine".into());
                }
                engines_raw = Some(list_e);
            }
            "--workloads" => {
                let raw = need(i, a)?;
                i += 1;
                workloads = Some(
                    raw.split(',')
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                        .collect(),
                );
            }
            "--include-formulas" => include_formulas = Some(true),
            "--no-formulas" => include_formulas = Some(false),
            "--with-documents" => include_documents = Some(true),
            "--no-documents" => include_documents = Some(false),
            "--rounds" => {
                let v = need(i, a)?;
                i += 1;
                rounds = Some(
                    v.parse::<usize>()
                        .map_err(|_| format!("--rounds expects a positive integer, got {v:?}"))?,
                );
            }
            "--target-ms" => {
                let v = need(i, a)?;
                i += 1;
                target_ms = Some(
                    v.parse::<u64>()
                        .map_err(|_| format!("--target-ms expects a non-negative integer, got {v:?}"))?,
                );
            }
            "--warmup-ms" => {
                let v = need(i, a)?;
                i += 1;
                warmup_ms = Some(
                    v.parse::<u64>()
                        .map_err(|_| format!("--warmup-ms expects a non-negative integer, got {v:?}"))?,
                );
            }
            "--seed" => {
                let v = need(i, a)?;
                i += 1;
                seed = v
                    .parse::<u64>()
                    .map_err(|_| format!("--seed expects a non-negative integer, got {v:?}"))?;
            }
            "--variable-count" => {
                let v = need(i, a)?;
                i += 1;
                variable_count = v
                    .parse::<usize>()
                    .map_err(|_| format!("--variable-count expects a non-negative integer, got {v:?}"))?;
            }
            "--lenient-blocks" => strict_blocks = false,
            "--validate-only" => validate_only = true,
            "--allow-debug" => allow_debug = true,
            "--list" => list = true,
            "--quiet" => quiet = true,
            "-h" | "--help" => {
                print!("{HELP}");
                return Ok(None);
            }
            other => return Err(format!("unknown option: {other}\n\n{HELP}")),
        }
        i += 1;
    }

    let engines = engines_raw.unwrap_or_else(|| {
        if cfg!(feature = "blood") {
            vec![
                EngineId::Blood,
                EngineId::MathCoreDefault,
                EngineId::MathCoreAnnotated,
            ]
        } else {
            vec![EngineId::MathCoreDefault, EngineId::MathCoreAnnotated]
        }
    });

    let rounds = rounds.unwrap_or(if quick { 5 } else { 15 });
    if rounds < 1 {
        return Err("--rounds must be >= 1".into());
    }
    let target_ms = target_ms.unwrap_or(if quick { 5 } else { 30 });
    let warmup_ms = warmup_ms.unwrap_or(if quick { 15 } else { 150 });

    Ok(Some(Options {
        quick,
        json,
        corpus,
        engines,
        workloads,
        include_formulas,
        include_documents,
        rounds,
        target_ms,
        warmup_ms,
        seed,
        variable_count,
        strict_blocks,
        validate_only,
        allow_debug,
        list,
        quiet,
    }))
}

fn load_corpus(opts: &Options) -> Result<(Corpus, String), String> {
    if let Some(path) = &opts.corpus {
        let bytes = fs::read(path)
            .map_err(|e| format!("failed to read corpus file {}: {e}", path.display()))?;
        let corpus = parse_corpus(&bytes)?;
        return Ok((corpus, path.display().to_string()));
    }

    let script = Path::new(env!("BLATEX_REPO_ROOT"))
        .join("bench")
        .join("native")
        .join("scripts")
        .join("export-corpus.mjs");
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .arg("--seed")
        .arg(opts.seed.to_string())
        .arg("--variable-count")
        .arg(opts.variable_count.to_string());
    if opts.quick {
        cmd.args(["--articles", "small,medium"]);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("failed to invoke node {}: {e}", script.display()))?;
    if !output.status.success() {
        return Err(format!(
            "export-corpus.mjs failed (status {}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let corpus = parse_corpus(&output.stdout)?;
    Ok((
        corpus,
        format!("generated via {} (seed={}, variable={})", script.display(), opts.seed, opts.variable_count),
    ))
}

fn filter_workloads(all: Vec<Workload>, specs: Option<&[String]>) -> Result<Vec<Workload>, String> {
    let Some(specs) = specs else {
        return Ok(all);
    };
    let mut out = Vec::new();
    for w in all {
        let matched = specs.iter().any(|s| {
            w.id == *s || w.group == *s || w.id.starts_with(&format!("{s}/"))
        });
        if matched {
            out.push(w);
        }
    }
    if out.is_empty() {
        return Err(format!("--workloads matched nothing: {specs:?}"));
    }
    Ok(out)
}

struct Engines {
    blood: Option<BloodRenderer>,
    blood_probe: Option<BloodProbeReport>,
    math_core_default: Option<MathCoreEngine>,
    math_core_annotated: Option<MathCoreEngine>,
}

#[derive(Debug, Clone)]
struct ValidationInfo {
    output_bytes_per_op: usize,
    checksum: String,
    expected_mix_per_op: u64,
    warnings: usize,
}

#[derive(Debug, Clone)]
struct EngineResult {
    engine: EngineId,
    validation: ValidationInfo,
    iters_per_sample: usize,
    samples_us_per_op: Vec<f64>,
    stats: Option<Summary>,
    ops_per_sec: Option<f64>,
    equations_per_sec: Option<f64>,
    documents_per_sec: Option<f64>,
    input_mb_per_sec: Option<f64>,
    output_mb_per_sec: Option<f64>,
}

#[derive(Debug, Clone)]
struct ArticleStatsJson {
    sections: usize,
    subsections: usize,
    paragraphs: usize,
    inline: usize,
    display: usize,
}

#[derive(Debug, Clone)]
struct WorkloadResult {
    id: String,
    group: String,
    kind: &'static str,
    comparable: bool,
    description: String,
    input_bytes: usize,
    equations_per_op: usize,
    article_stats: Option<ArticleStatsJson>,
    round_order: Vec<Vec<String>>,
    engines: Vec<EngineResult>,
    blood_speedup_vs: Vec<(String, PairedRatio)>,
}

impl Engines {
    fn validate_math_workload(
        &mut self,
        engine: EngineId,
        items: &[MathItem],
    ) -> Result<ValidationInfo, String> {
        let run_once = |engines: &mut Engines| -> Result<(Vec<Vec<u8>>, usize, String, u64, usize), String> {
            let mut outputs = Vec::with_capacity(items.len());
            let mut total_bytes = 0usize;
            let mut hasher = Sha256::new();
            let mut mix = 0u64;
            let mut warning_count = 0usize;

            for item in items {
                let bytes: Vec<u8> = match engine {
                    EngineId::Blood => {
                        let b = engines
                            .blood
                            .as_mut()
                            .ok_or_else(|| "Blood engine not initialized".to_string())?;
                        let out = b
                            .render(item.tex.as_bytes(), item.blood_mode())
                            .map_err(|e| format!("blood failed on {}: {e}", item.id))?;
                        let v = out.to_vec();
                        b.check_no_trap()
                            .map_err(|e| format!("blood trap after {}: {e}", item.id))?;
                        v
                    }
                    EngineId::MathCoreDefault => {
                        let mc = engines
                            .math_core_default
                            .as_ref()
                            .ok_or_else(|| "math-core engine not initialized".to_string())?;
                        let res = mc
                            .render(&item.tex, item.math_core_display())
                            .map_err(|e| format!("math-core failed on {} ({:?}): {e:?}", item.id, item.tex))?;
                        if res.warnings.has_any() {
                            warning_count += 1;
                        }
                        res.mathml.into_bytes()
                    }
                    EngineId::MathCoreAnnotated => {
                        let mc = engines
                            .math_core_annotated
                            .as_ref()
                            .ok_or_else(|| "math-core-annotated engine not initialized".to_string())?;
                        let res = mc
                            .render(&item.tex, item.math_core_display())
                            .map_err(|e| {
                                format!("math-core-annotated failed on {} ({:?}): {e:?}", item.id, item.tex)
                            })?;
                        if res.warnings.has_any() {
                            warning_count += 1;
                        }
                        res.mathml.into_bytes()
                    }
                };

                let expect_ann = matches!(engine, EngineId::Blood | EngineId::MathCoreAnnotated);
                validate_math_output(&bytes, &item.tex, item.display, engine.as_str(), expect_ann)?;

                total_bytes += bytes.len();
                if let (Some(&first), Some(&last)) = (bytes.first(), bytes.last()) {
                    mix = mix.wrapping_add((first as u64) ^ ((last as u64) << 8));
                }
                hasher.update(&bytes);
                hasher.update(&[0u8]);
                outputs.push(bytes);
            }
            Ok((outputs, total_bytes, hasher.finalize_short_hex(), mix, warning_count))
        };

        let (pass1, bytes1, hash1, mix1, warn1) = run_once(self)?;
        let (pass2, bytes2, hash2, mix2, _) = run_once(self)?;
        if bytes1 != bytes2 || hash1 != hash2 || mix1 != mix2 || pass1 != pass2 {
            return Err(format!(
                "{}: non-deterministic output across two validation passes ({hash1} vs {hash2})",
                engine.as_str()
            ));
        }

        Ok(ValidationInfo {
            output_bytes_per_op: bytes1,
            checksum: hash1,
            expected_mix_per_op: mix1,
            warnings: warn1,
        })
    }

    fn validate_doc_workload(
        &mut self,
        article: &Article,
        strict_blocks: bool,
    ) -> Result<ValidationInfo, String> {
        let b = self
            .blood
            .as_mut()
            .ok_or_else(|| "Blood engine not initialized for document workload".to_string())?;

        let render_doc = |b: &mut BloodRenderer| -> Result<(Vec<u8>, String, u64), String> {
            let out = b
                .render(article.source.as_bytes(), 2)
                .map_err(|e| format!("blood failed on article/{}: {e}", article.name))?;
            let bytes = out.to_vec();
            b.check_no_trap()
                .map_err(|e| format!("blood trap after article/{}: {e}", article.name))?;
            validate_document_output(&bytes, article, "blood", strict_blocks)?;
            let mut h = Sha256::new();
            h.update(&bytes);
            h.update(&[0u8]);
            let mix = match (bytes.first(), bytes.last()) {
                (Some(&first), Some(&last)) => (first as u64) ^ ((last as u64) << 8),
                _ => 0,
            };
            Ok((bytes, h.finalize_short_hex(), mix))
        };

        let (p1, h1, m1) = render_doc(b)?;
        let (p2, h2, m2) = render_doc(b)?;
        if p1 != p2 || h1 != h2 || m1 != m2 {
            return Err(format!(
                "blood article/{}: non-deterministic output ({h1} vs {h2})",
                article.name
            ));
        }
        Ok(ValidationInfo {
            output_bytes_per_op: p1.len(),
            checksum: h1,
            expected_mix_per_op: m1,
            warnings: 0,
        })
    }

    /// Execute `iters` full passes of a math workload and return `(elapsed_ns, total_bytes, mix)`.
    fn run_math_timed(
        &mut self,
        engine: EngineId,
        items: &[MathItem],
        iters: usize,
    ) -> Result<(u128, u64, u64), String> {
        match engine {
            EngineId::Blood => {
                let b = self.blood.as_mut().unwrap();
                let start = Instant::now();
                let mut total_bytes: u64 = 0;
                let mut mix: u64 = 0;
                for _ in 0..iters {
                    for item in items {
                        let out = b
                            .render(black_box(item.tex.as_bytes()), item.blood_mode())
                            .map_err(|e| format!("blood runtime error on {}: {e}", item.id))?;
                        total_bytes = total_bytes.wrapping_add(out.len() as u64);
                        if let (Some(&first), Some(&last)) = (out.first(), out.last()) {
                            mix = mix.wrapping_add((first as u64) ^ ((last as u64) << 8));
                        }
                        black_box(out.as_ptr());
                    }
                }
                let elapsed = start.elapsed().as_nanos();
                black_box((total_bytes, mix));
                b.check_no_trap()
                    .map_err(|e| format!("blood trap after timed sample: {e}"))?;
                Ok((elapsed, total_bytes, mix))
            }
            EngineId::MathCoreDefault => {
                let mc = self.math_core_default.as_ref().unwrap();
                run_math_core_loop(mc, items, iters)
            }
            EngineId::MathCoreAnnotated => {
                let mc = self.math_core_annotated.as_ref().unwrap();
                run_math_core_loop(mc, items, iters)
            }
        }
    }

    fn run_doc_timed(&mut self, article: &Article, iters: usize) -> Result<(u128, u64, u64), String> {
        let b = self.blood.as_mut().unwrap();
        let src = article.source.as_bytes();
        let start = Instant::now();
        let mut total_bytes: u64 = 0;
        let mut mix: u64 = 0;
        for _ in 0..iters {
            let out = b
                .render(black_box(src), 2)
                .map_err(|e| format!("blood runtime error on article/{}: {e}", article.name))?;
            total_bytes = total_bytes.wrapping_add(out.len() as u64);
            if let (Some(&first), Some(&last)) = (out.first(), out.last()) {
                mix = mix.wrapping_add((first as u64) ^ ((last as u64) << 8));
            }
            black_box(out.as_ptr());
        }
        let elapsed = start.elapsed().as_nanos();
        black_box((total_bytes, mix));
        b.check_no_trap()
            .map_err(|e| format!("blood trap after timed document sample: {e}"))?;
        Ok((elapsed, total_bytes, mix))
    }
}

#[inline(never)]
fn run_math_core_loop(
    mc: &MathCoreEngine,
    items: &[MathItem],
    iters: usize,
) -> Result<(u128, u64, u64), String> {
    let start = Instant::now();
    let mut total_bytes: u64 = 0;
    let mut mix: u64 = 0;
    for _ in 0..iters {
        for item in items {
            let res = mc
                .render(black_box(item.tex.as_str()), item.math_core_display())
                .map_err(|e| format!("{} runtime error on {}: {e:?}", mc.variant().id(), item.id))?;
            let bytes = res.mathml.as_bytes();
            total_bytes = total_bytes.wrapping_add(bytes.len() as u64);
            if let (Some(&first), Some(&last)) = (bytes.first(), bytes.last()) {
                mix = mix.wrapping_add((first as u64) ^ ((last as u64) << 8));
            }
            black_box(bytes.as_ptr());
            drop(res);
        }
    }
    let elapsed = start.elapsed().as_nanos();
    black_box((total_bytes, mix));
    Ok((elapsed, total_bytes, mix))
}

fn verify_sample_accounting(
    label: &str,
    iters: usize,
    val: &ValidationInfo,
    got_bytes: u64,
    got_mix: u64,
) -> Result<(), String> {
    let exp_bytes = (val.output_bytes_per_op as u64).wrapping_mul(iters as u64);
    let exp_mix = val.expected_mix_per_op.wrapping_mul(iters as u64);
    if got_bytes != exp_bytes || got_mix != exp_mix {
        return Err(format!(
            "{label}: output accounting mismatch during timed run (expected bytes={exp_bytes} mix={exp_mix}, got bytes={got_bytes} mix={got_mix})"
        ));
    }
    Ok(())
}

fn calibrate_iters<F>(target_ms: u64, mut run: F) -> Result<usize, String>
where
    F: FnMut(usize) -> Result<u128, String>,
{
    let target_ns = (target_ms as u128) * 1_000_000;
    if target_ns == 0 {
        return Ok(1);
    }
    let mut iters = 1usize;
    loop {
        let ns = run(iters)?;
        if ns >= target_ns {
            return Ok(iters);
        }
        if ns == 0 {
            iters = iters.saturating_mul(8).min(100_000);
            if iters >= 100_000 {
                return Ok(iters);
            }
            continue;
        }
        let est = ((iters as f64) * (target_ns as f64) / (ns as f64)).ceil() as usize;
        let next = est.max(iters + 1).min(iters.saturating_mul(16)).min(100_000);
        if next == iters {
            return Ok(iters);
        }
        iters = next;
        // Re-check once at estimated count so we don't undershoot wildly.
        if iters >= 100_000 {
            return Ok(iters);
        }
    }
}

fn round_schedule(n_eng: usize, round: usize) -> Vec<usize> {
    if n_eng <= 1 {
        return (0..n_eng).collect();
    }
    if n_eng == 2 {
        return if round % 2 == 0 { vec![0, 1] } else { vec![1, 0] };
    }
    // For n >= 3, pair each starting rotation with its reverse so every engine
    // rotates evenly across positions and all pairwise orderings balance.
    let start = (round / 2) % n_eng;
    let mut order: Vec<usize> = (0..n_eng).map(|k| (start + k) % n_eng).collect();
    if round % 2 == 1 {
        order.reverse();
    }
    order
}

fn benchmark_workload(
    engines: &mut Engines,
    active_engines: &[EngineId],
    workload: &Workload,
    opts: &Options,
) -> Result<WorkloadResult, String> {
    let applicable: Vec<EngineId> = match &workload.kind {
        WorkloadKind::Math { .. } => active_engines.to_vec(),
        WorkloadKind::Document { .. } => {
            if active_engines.contains(&EngineId::Blood) {
                vec![EngineId::Blood]
            } else {
                Vec::new()
            }
        }
    };

    // 1. Validate every engine before timing (2 passes for determinism).
    let mut validations: Vec<ValidationInfo> = Vec::with_capacity(applicable.len());
    for &eid in &applicable {
        let v = match &workload.kind {
            WorkloadKind::Math { items } => engines.validate_math_workload(eid, items)?,
            WorkloadKind::Document { article } => {
                engines.validate_doc_workload(article, opts.strict_blocks)?
            }
        };
        validations.push(v);
    }

    if opts.validate_only {
        let eng_results = applicable
            .iter()
            .zip(validations.into_iter())
            .map(|(&engine, validation)| EngineResult {
                engine,
                validation,
                iters_per_sample: 0,
                samples_us_per_op: Vec::new(),
                stats: None,
                ops_per_sec: None,
                equations_per_sec: None,
                documents_per_sec: None,
                input_mb_per_sec: None,
                output_mb_per_sec: None,
            })
            .collect();
        let article_stats = match &workload.kind {
            WorkloadKind::Document { article } => Some(ArticleStatsJson {
                sections: article.sections,
                subsections: article.subsections,
                paragraphs: article.paragraphs,
                inline: article.inline,
                display: article.display,
            }),
            WorkloadKind::Math { .. } => None,
        };
        return Ok(WorkloadResult {
            id: workload.id.clone(),
            group: workload.group.clone(),
            kind: if workload.is_document() { "document" } else { "math" },
            comparable: !workload.is_document(),
            description: workload.description.clone(),
            input_bytes: workload.input_bytes(),
            equations_per_op: workload.equations_per_op(),
            article_stats,
            round_order: Vec::new(),
            engines: eng_results,
            blood_speedup_vs: Vec::new(),
        });
    }

    // 2. Warmup and calibrate iteration count per engine.
    let mut iters_per_engine = vec![1usize; applicable.len()];
    let warmup_dur = Duration::from_millis(opts.warmup_ms);

    for (idx, &eid) in applicable.iter().enumerate() {
        let val = &validations[idx];
        let warm_start = Instant::now();
        loop {
            let (_, bytes, mix) = match &workload.kind {
                WorkloadKind::Math { items } => engines.run_math_timed(eid, items, 1)?,
                WorkloadKind::Document { article } => engines.run_doc_timed(article, 1)?,
            };
            verify_sample_accounting(
                &format!("{} {} warmup", workload.id, eid.as_str()),
                1,
                val,
                bytes,
                mix,
            )?;
            if warm_start.elapsed() >= warmup_dur {
                break;
            }
        }

        let iters = calibrate_iters(opts.target_ms, |n| {
            let (ns, bytes, mix) = match &workload.kind {
                WorkloadKind::Math { items } => engines.run_math_timed(eid, items, n)?,
                WorkloadKind::Document { article } => engines.run_doc_timed(article, n)?,
            };
            verify_sample_accounting(
                &format!("{} {} calibrate", workload.id, eid.as_str()),
                n,
                val,
                bytes,
                mix,
            )?;
            Ok(ns)
        })?;
        iters_per_engine[idx] = iters;
    }

    // 3. Interleaved rounds (round 0 discarded, rounds 1..=opts.rounds kept).
    let n_eng = applicable.len();
    let mut samples: Vec<Vec<f64>> = vec![Vec::with_capacity(opts.rounds); n_eng];
    let mut round_order: Vec<Vec<String>> = Vec::with_capacity(opts.rounds);

    for round in 0..=opts.rounds {
        let order = round_schedule(n_eng, round);
        if round >= 1 {
            round_order.push(
                order
                    .iter()
                    .map(|&idx| applicable[idx].as_str().to_string())
                    .collect(),
            );
        }
        for &idx in &order {
            let eid = applicable[idx];
            let iters = iters_per_engine[idx];
            let (ns, bytes, mix) = match &workload.kind {
                WorkloadKind::Math { items } => engines.run_math_timed(eid, items, iters)?,
                WorkloadKind::Document { article } => engines.run_doc_timed(article, iters)?,
            };
            verify_sample_accounting(
                &format!("{} {} round {round}", workload.id, eid.as_str()),
                iters,
                &validations[idx],
                bytes,
                mix,
            )?;
            if round >= 1 {
                let us_per_op = (ns as f64) / 1000.0 / (iters as f64);
                samples[idx].push(us_per_op);
            }
        }
    }

    // 4. Summaries & paired per-round ratios.
    let input_bytes = workload.input_bytes();
    let eqs_per_op = workload.equations_per_op();
    let is_doc = workload.is_document();

    let mut eng_results = Vec::with_capacity(n_eng);
    for idx in 0..n_eng {
        let st = summarize(&samples[idx]);
        let ops_per_sec = if st.median > 0.0 { 1e6 / st.median } else { 0.0 };
        let eq_per_sec = ops_per_sec * (eqs_per_op as f64);
        let docs_per_sec = if is_doc { Some(ops_per_sec) } else { None };
        let in_mb_s = ops_per_sec * (input_bytes as f64) / 1_000_000.0;
        let out_mb_s = ops_per_sec * (validations[idx].output_bytes_per_op as f64) / 1_000_000.0;

        eng_results.push(EngineResult {
            engine: applicable[idx],
            validation: validations[idx].clone(),
            iters_per_sample: iters_per_engine[idx],
            samples_us_per_op: samples[idx].clone(),
            stats: Some(st),
            ops_per_sec: Some(ops_per_sec),
            equations_per_sec: Some(eq_per_sec),
            documents_per_sec: docs_per_sec,
            input_mb_per_sec: Some(in_mb_s),
            output_mb_per_sec: Some(out_mb_s),
        });
    }

    let mut blood_speedup_vs = Vec::new();
    if !is_doc {
        if let Some(blood_idx) = applicable.iter().position(|&e| e == EngineId::Blood) {
            for (idx, &eid) in applicable.iter().enumerate() {
                if idx != blood_idx {
                    let ratio = paired_speedup(&samples[blood_idx], &samples[idx]);
                    blood_speedup_vs.push((eid.as_str().to_string(), ratio));
                }
            }
        }
    }

    let article_stats = match &workload.kind {
        WorkloadKind::Document { article } => Some(ArticleStatsJson {
            sections: article.sections,
            subsections: article.subsections,
            paragraphs: article.paragraphs,
            inline: article.inline,
            display: article.display,
        }),
        WorkloadKind::Math { .. } => None,
    };

    Ok(WorkloadResult {
        id: workload.id.clone(),
        group: workload.group.clone(),
        kind: if is_doc { "document" } else { "math" },
        comparable: !is_doc,
        description: workload.description.clone(),
        input_bytes,
        equations_per_op: eqs_per_op,
        article_stats,
        round_order,
        engines: eng_results,
        blood_speedup_vs,
    })
}

fn summary_to_json(s: &Summary) -> Json {
    Json::obj(vec![
        ("n", Json::Uint(s.n as u64)),
        ("min", Json::Float(s.min)),
        ("max", Json::Float(s.max)),
        ("mean", Json::Float(s.mean)),
        ("median", Json::Float(s.median)),
        ("stddev", Json::Float(s.stddev)),
        ("cv", Json::Float(s.cv)),
        ("mad", Json::Float(s.mad)),
        ("madPct", Json::Float(s.mad_pct)),
        ("q1", Json::Float(s.q1)),
        ("q3", Json::Float(s.q3)),
        ("iqr", Json::Float(s.iqr)),
        ("p95", Json::Float(s.p95)),
        ("ciLo", Json::Float(s.ci_lo)),
        ("ciHi", Json::Float(s.ci_hi)),
    ])
}

fn results_to_json(
    opts: &Options,
    corpus: &Corpus,
    corpus_source: &str,
    argv: &[String],
    probe: Option<&BloodProbeReport>,
    blood_buf_cap: Option<usize>,
    blood_resizes: Option<u64>,
    results: &[WorkloadResult],
) -> Json {
    let meta = meta::collect_metadata(argv, corpus_source, corpus, probe);
    let config = Json::obj(vec![
        ("quick", Json::Bool(opts.quick)),
        ("rounds", Json::Uint(opts.rounds as u64)),
        ("targetMs", Json::Uint(opts.target_ms)),
        ("warmupMs", Json::Uint(opts.warmup_ms)),
        ("validateOnly", Json::Bool(opts.validate_only)),
        ("strictBlocks", Json::Bool(opts.strict_blocks)),
        (
            "engines",
            Json::Array(opts.engines.iter().map(|e| Json::str(e.as_str())).collect()),
        ),
        (
            "bloodBufferFinalCapacityBytes",
            blood_buf_cap.map(|n| Json::Uint(n as u64)).unwrap_or(Json::Null),
        ),
        (
            "bloodBufferResizes",
            blood_resizes.map(Json::Uint).unwrap_or(Json::Null),
        ),
    ]);

    let res_arr: Vec<Json> = results
        .iter()
        .map(|w| {
            let mut eng_entries = Vec::new();
            for er in &w.engines {
                let entry = Json::obj(vec![
                    ("label", Json::str(er.engine.label())),
                    ("itersPerSample", Json::Uint(er.iters_per_sample as u64)),
                    (
                        "outputBytesPerOp",
                        Json::Uint(er.validation.output_bytes_per_op as u64),
                    ),
                    ("checksum", Json::str(&er.validation.checksum)),
                    ("warnings", Json::Uint(er.validation.warnings as u64)),
                    (
                        "samplesUsPerOp",
                        Json::Array(er.samples_us_per_op.iter().copied().map(Json::Float).collect()),
                    ),
                    (
                        "stats",
                        er.stats.as_ref().map(summary_to_json).unwrap_or(Json::Null),
                    ),
                    (
                        "opsPerSec",
                        er.ops_per_sec.map(Json::Float).unwrap_or(Json::Null),
                    ),
                    (
                        "equationsPerSec",
                        er.equations_per_sec.map(Json::Float).unwrap_or(Json::Null),
                    ),
                    (
                        "documentsPerSec",
                        er.documents_per_sec.map(Json::Float).unwrap_or(Json::Null),
                    ),
                    (
                        "inputMBPerSec",
                        er.input_mb_per_sec.map(Json::Float).unwrap_or(Json::Null),
                    ),
                    (
                        "outputMBPerSec",
                        er.output_mb_per_sec.map(Json::Float).unwrap_or(Json::Null),
                    ),
                ]);
                eng_entries.push((er.engine.as_str().to_string(), entry));
            }

            let speedups: Vec<(String, Json)> = w
                .blood_speedup_vs
                .iter()
                .map(|(other, r)| {
                    (
                        other.clone(),
                        Json::obj(vec![
                            ("median", Json::Float(r.median)),
                            ("ciLo", Json::Float(r.ci_lo)),
                            ("ciHi", Json::Float(r.ci_hi)),
                            (
                                "perRound",
                                Json::Array(r.rounds.iter().copied().map(Json::Float).collect()),
                            ),
                        ]),
                    )
                })
                .collect();

            let article_stats_json = match &w.article_stats {
                Some(a) => Json::obj(vec![
                    ("sections", Json::Uint(a.sections as u64)),
                    ("subsections", Json::Uint(a.subsections as u64)),
                    ("paragraphs", Json::Uint(a.paragraphs as u64)),
                    ("inline", Json::Uint(a.inline as u64)),
                    ("display", Json::Uint(a.display as u64)),
                ]),
                None => Json::Null,
            };

            Json::obj(vec![
                ("id", Json::str(&w.id)),
                ("group", Json::str(&w.group)),
                ("kind", Json::str(w.kind)),
                ("comparable", Json::Bool(w.comparable)),
                ("description", Json::str(&w.description)),
                ("inputBytes", Json::Uint(w.input_bytes as u64)),
                ("equationsPerOp", Json::Uint(w.equations_per_op as u64)),
                ("articleStats", article_stats_json),
                (
                    "roundOrder",
                    Json::Array(
                        w.round_order
                            .iter()
                            .map(|r| Json::Array(r.iter().map(|s| Json::str(s)).collect()))
                            .collect(),
                    ),
                ),
                ("engines", Json::Object(eng_entries)),
                ("bloodSpeedupVs", Json::Object(speedups)),
            ])
        })
        .collect();

    Json::obj(vec![
        ("schema", Json::str("blatex-native-bench/1")),
        ("meta", meta),
        ("config", config),
        ("results", Json::Array(res_arr)),
    ])
}

fn fmt_us(us: f64) -> String {
    if us >= 1000.0 {
        format!("{:.2} ms", us / 1000.0)
    } else if us >= 10.0 {
        format!("{us:.1} us")
    } else {
        format!("{us:.2} us")
    }
}

fn fmt_rate(r: f64) -> String {
    if r >= 1_000_000.0 {
        format!("{:.2}M/s", r / 1_000_000.0)
    } else if r >= 1_000.0 {
        format!("{:.1}k/s", r / 1_000.0)
    } else {
        format!("{r:.1}/s")
    }
}

fn print_summary(results: &[WorkloadResult], validate_only: bool) {
    let math: Vec<&WorkloadResult> = results.iter().filter(|r| r.comparable).collect();
    let docs: Vec<&WorkloadResult> = results.iter().filter(|r| !r.comparable).collect();

    if !math.is_empty() {
        println!("\n=== Comparable Math Benchmarks ===");
        if validate_only {
            println!(
                "{:<28} {:<20} {:>6} {:>9} {:>10} {:<16} {:>4}",
                "workload", "engine", "eqs", "in_bytes", "out_bytes", "sha256", "warn"
            );
            for w in &math {
                for er in &w.engines {
                    println!(
                        "{:<28} {:<20} {:>6} {:>9} {:>10} {:<16} {:>4}",
                        w.id,
                        er.engine.as_str(),
                        w.equations_per_op,
                        w.input_bytes,
                        er.validation.output_bytes_per_op,
                        er.validation.checksum,
                        er.validation.warnings
                    );
                }
            }
        } else {
            println!(
                "{:<26} {:<20} {:>10} {:>7} {:>10} {:>9} {:>16}",
                "workload", "engine", "median", "MAD%", "eq/sec", "out_B", "blood_vs_eng"
            );
            for w in &math {
                for er in &w.engines {
                    let st = er.stats.as_ref().unwrap();
                    let speedup_col = if er.engine == EngineId::Blood {
                        "baseline".to_string()
                    } else if let Some((_, r)) = w
                        .blood_speedup_vs
                        .iter()
                        .find(|(k, _)| k == er.engine.as_str())
                    {
                        format!("{:.2}x [{:.2}-{:.2}]", r.median, r.ci_lo, r.ci_hi)
                    } else {
                        "-".to_string()
                    };
                    println!(
                        "{:<26} {:<20} {:>10} {:>6.1}% {:>10} {:>9} {:>16}",
                        w.id,
                        er.engine.as_str(),
                        fmt_us(st.median),
                        st.mad_pct * 100.0,
                        fmt_rate(er.equations_per_sec.unwrap_or(0.0)),
                        er.validation.output_bytes_per_op,
                        speedup_col
                    );
                }
            }
        }
    }

    if !docs.is_empty() {
        println!(
            "\n=== Native Blood Whole-Document Throughput (separate; NOT comparable to math-core) ==="
        );
        if validate_only {
            println!(
                "{:<22} {:>6} {:>10} {:>10} {:<16}",
                "workload", "eqs", "in_bytes", "out_bytes", "sha256"
            );
            for w in &docs {
                if let Some(er) = w.engines.first() {
                    println!(
                        "{:<22} {:>6} {:>10} {:>10} {:<16}",
                        w.id,
                        w.equations_per_op,
                        w.input_bytes,
                        er.validation.output_bytes_per_op,
                        er.validation.checksum
                    );
                }
            }
        } else {
            println!(
                "{:<22} {:>10} {:>7} {:>10} {:>10} {:>9} {:>9}",
                "workload", "median", "MAD%", "docs/sec", "eq/sec", "in_MB/s", "out_B"
            );
            for w in &docs {
                if let Some(er) = w.engines.first() {
                    let st = er.stats.as_ref().unwrap();
                    println!(
                        "{:<22} {:>10} {:>6.1}% {:>10} {:>10} {:>9.1} {:>9}",
                        w.id,
                        fmt_us(st.median),
                        st.mad_pct * 100.0,
                        fmt_rate(er.documents_per_sec.unwrap_or(0.0)),
                        fmt_rate(er.equations_per_sec.unwrap_or(0.0)),
                        er.input_mb_per_sec.unwrap_or(0.0),
                        er.validation.output_bytes_per_op
                    );
                }
            }
        }
    }
}

fn run() -> Result<(), (ExitCode, String)> {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    let Some(opts) = parse_args(&raw_args).map_err(|e| (ExitCode::from(2), e))? else {
        return Ok(());
    };

    if !opts.validate_only && !opts.list && !opts.allow_debug && env!("BENCH_PROFILE") != "release" {
        return Err((
            ExitCode::from(2),
            format!(
                "refusing to run timed benchmarks in `{}` profile (opt-level={}). \
                 Build with `--release` or pass `--validate-only` / `--allow-debug`.",
                env!("BENCH_PROFILE"),
                env!("BENCH_OPT_LEVEL")
            ),
        ));
    }

    let (corpus, corpus_source) = load_corpus(&opts).map_err(|e| (ExitCode::from(1), e))?;

    let wants_formula_group = opts
        .workloads
        .as_ref()
        .map(|ws| ws.iter().any(|w| w == "formula" || w.starts_with("formula/")))
        .unwrap_or(false);
    let include_formulas = opts
        .include_formulas
        .unwrap_or(!opts.quick || wants_formula_group);

    let wants_article_group = opts
        .workloads
        .as_ref()
        .map(|ws| ws.iter().any(|w| w == "article" || w.starts_with("article/")))
        .unwrap_or(false);
    let blood_requested = opts.engines.contains(&EngineId::Blood);
    let include_documents = opts
        .include_documents
        .unwrap_or(blood_requested || wants_article_group)
        && blood_requested;

    let all_workloads = build_workloads(&corpus, include_formulas, include_documents);
    let workloads =
        filter_workloads(all_workloads, opts.workloads.as_deref()).map_err(|e| (ExitCode::from(2), e))?;

    if opts.list {
        for w in &workloads {
            println!(
                "{:<28} [{:<8}] eqs={:<4} in={}B  {}",
                w.id,
                if w.is_document() { "document" } else { "math" },
                w.equations_per_op(),
                w.input_bytes(),
                w.description
            );
        }
        return Ok(());
    }

    // Initialize requested engines.
    let mut blood = None;
    let mut blood_probe = None;
    if blood_requested {
        let mut renderer = BloodRenderer::new(256 * 1024)
            .map_err(|e| (ExitCode::from(1), format!("Blood FFI init failed: {e}")))?;
        let probe = renderer
            .probe_health()
            .map_err(|e| (ExitCode::from(1), format!("Blood health probe failed: {e}")))?;
        if !probe.healthy {
            return Err((
                ExitCode::from(2),
                format!(
                    "Blood staticlib failed health/stub check:\n  {}\n\
                     To validate/benchmark math-core independently right now, run with:\n  \
                     --engines math-core,math-core-annotated",
                    probe.detail
                ),
            ));
        }
        blood_probe = Some(probe);
        blood = Some(renderer);
    }

    let math_core_default = if opts.engines.contains(&EngineId::MathCoreDefault) {
        Some(
            MathCoreEngine::new(MathCoreVariant::Default)
                .map_err(|e| (ExitCode::from(1), e))?,
        )
    } else {
        None
    };

    let math_core_annotated = if opts.engines.contains(&EngineId::MathCoreAnnotated) {
        Some(
            MathCoreEngine::new(MathCoreVariant::Annotated)
                .map_err(|e| (ExitCode::from(1), e))?,
        )
    } else {
        None
    };

    let mut engines = Engines {
        blood,
        blood_probe,
        math_core_default,
        math_core_annotated,
    };

    if !opts.quiet {
        eprintln!(
            "blatex-native-bench | profile={} opt={} | math-core {} | corpus sha256:{} ({} corpus + {} variable, {} articles)",
            env!("BENCH_PROFILE"),
            env!("BENCH_OPT_LEVEL"),
            meta::MATH_CORE_VERSION,
            corpus.sha256,
            corpus.corpus_formulas.len(),
            corpus.variable_formulas.len(),
            corpus.articles.len()
        );
        eprintln!(
            "engines: {} | workloads: {} | mode: {}",
            opts.engines
                .iter()
                .map(|e| e.as_str())
                .collect::<Vec<_>>()
                .join(", "),
            workloads.len(),
            if opts.validate_only {
                "validate-only".to_string()
            } else {
                format!(
                    "{}rounds={} target={}ms warmup={}ms",
                    if opts.quick { "QUICK " } else { "" },
                    opts.rounds,
                    opts.target_ms,
                    opts.warmup_ms
                )
            }
        );
    }

    let mut results = Vec::with_capacity(workloads.len());
    for w in &workloads {
        let r = benchmark_workload(&mut engines, &opts.engines, w, &opts)
            .map_err(|e| (ExitCode::from(1), format!("workload {}: {e}", w.id)))?;
        results.push(r);
    }

    if !opts.quiet {
        print_summary(&results, opts.validate_only);
        println!(
            "\nNote: Blood always emits xmlns + <semantics><annotation encoding=\"application/x-tex\">; \
             compare against `math-core-annotated` for annotation-matched work, and `math-core` for default MathML Core."
        );
    }

    if let Some(json_path) = &opts.json {
        let blood_cap = engines.blood.as_ref().map(|b| b.buffer_capacity());
        let blood_resizes = engines.blood.as_ref().map(|b| b.resize_count());
        let doc = results_to_json(
            &opts,
            &corpus,
            &corpus_source,
            &raw_args,
            engines.blood_probe.as_ref(),
            blood_cap,
            blood_resizes,
            &results,
        );
        if let Some(parent) = json_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| {
                    (
                        ExitCode::from(1),
                        format!("failed to create directory {}: {e}", parent.display()),
                    )
                })?;
            }
        }
        fs::write(json_path, doc.to_pretty_string()).map_err(|e| {
            (
                ExitCode::from(1),
                format!("failed to write {}: {e}", json_path.display()),
            )
        })?;
        if !opts.quiet {
            eprintln!("Wrote JSON report -> {}", json_path.display());
        }
    }

    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, msg)) => {
            eprintln!("ERROR: {msg}");
            code
        }
    }
}

#[cfg(test)]
mod tests {
    use super::round_schedule;

    #[test]
    fn interleaving_balances_two_and_three_engines() {
        assert_eq!(round_schedule(2, 0), vec![0, 1]);
        assert_eq!(round_schedule(2, 1), vec![1, 0]);
        assert_eq!(round_schedule(2, 2), vec![0, 1]);
        assert_eq!(round_schedule(2, 3), vec![1, 0]);

        let perms: Vec<Vec<usize>> = (0..6).map(|r| round_schedule(3, r)).collect();
        assert_eq!(
            perms,
            vec![
                vec![0, 1, 2],
                vec![2, 1, 0],
                vec![1, 2, 0],
                vec![0, 2, 1],
                vec![2, 0, 1],
                vec![1, 0, 2],
            ]
        );
    }
}
