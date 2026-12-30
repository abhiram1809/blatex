//! Statistical summaries matching bench/stats.mjs (median, MAD, IQR, mean,
//! stddev, CV, p95, and deterministic bootstrap 95% CI of the median).

#[derive(Debug, Clone)]
pub struct Summary {
    pub n: usize,
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub median: f64,
    pub stddev: f64,
    pub cv: f64,
    pub mad: f64,
    pub mad_pct: f64,
    pub q1: f64,
    pub q3: f64,
    pub iqr: f64,
    pub p95: f64,
    pub ci_lo: f64,
    pub ci_hi: f64,
}

#[derive(Debug, Clone)]
pub struct PairedRatio {
    pub median: f64,
    pub ci_lo: f64,
    pub ci_hi: f64,
    pub rounds: Vec<f64>,
}

pub fn sorted_copy(xs: &[f64]) -> Vec<f64> {
    let mut v = xs.to_vec();
    v.sort_by(|a, b| a.total_cmp(b));
    v
}

pub fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    let n = sorted.len();
    if n == 0 {
        return f64::NAN;
    }
    if n == 1 {
        return sorted[0];
    }
    let pos = (n - 1) as f64 * q;
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo as f64)
}

struct Mulberry32 {
    a: u32,
}

impl Mulberry32 {
    fn new(seed: u32) -> Self {
        Self { a: seed }
    }

    fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

/// Deterministic bootstrap 95% confidence interval of the median.
pub fn bootstrap_median_ci(xs: &[f64], resamples: usize, seed: u32) -> (f64, f64) {
    let n = xs.len();
    if n == 0 {
        return (f64::NAN, f64::NAN);
    }
    if n < 3 {
        let s = sorted_copy(xs);
        return (s[0], s[n - 1]);
    }
    let mut rng = Mulberry32::new(seed);
    let mut meds = Vec::with_capacity(resamples);
    let mut tmp = vec![0.0; n];
    for _ in 0..resamples {
        for slot in &mut tmp {
            let idx = (rng.next_f64() * (n as f64)) as usize;
            *slot = xs[idx.min(n - 1)];
        }
        tmp.sort_by(|a, b| a.total_cmp(b));
        meds.push(quantile_sorted(&tmp, 0.5));
    }
    meds.sort_by(|a, b| a.total_cmp(b));
    (quantile_sorted(&meds, 0.025), quantile_sorted(&meds, 0.975))
}

pub fn summarize(xs: &[f64]) -> Summary {
    let n = xs.len();
    assert!(n > 0, "cannot summarize empty sample slice");
    let sorted = sorted_copy(xs);
    let median = quantile_sorted(&sorted, 0.5);
    let mean = xs.iter().sum::<f64>() / (n as f64);
    let stddev = if n > 1 {
        let ss: f64 = xs.iter().map(|&x| (x - mean) * (x - mean)).sum();
        (ss / ((n - 1) as f64)).sqrt()
    } else {
        0.0
    };
    let mut dev: Vec<f64> = xs.iter().map(|&x| (x - median).abs()).collect();
    dev.sort_by(|a, b| a.total_cmp(b));
    let mad = quantile_sorted(&dev, 0.5);
    let q1 = quantile_sorted(&sorted, 0.25);
    let q3 = quantile_sorted(&sorted, 0.75);
    let (ci_lo, ci_hi) = bootstrap_median_ci(xs, 1000, 12345);
    Summary {
        n,
        min: sorted[0],
        max: sorted[n - 1],
        mean,
        median,
        stddev,
        cv: if mean == 0.0 { 0.0 } else { stddev / mean },
        mad,
        mad_pct: if median == 0.0 { 0.0 } else { mad / median },
        q1,
        q3,
        iqr: q3 - q1,
        p95: quantile_sorted(&sorted, 0.95),
        ci_lo,
        ci_hi,
    }
}

/// Paired per-round ratio `other[r] / baseline[r]` (>1.0 means baseline is faster).
pub fn paired_speedup(baseline: &[f64], other: &[f64]) -> PairedRatio {
    assert_eq!(baseline.len(), other.len());
    let rounds: Vec<f64> = baseline
        .iter()
        .zip(other.iter())
        .map(|(&b, &o)| o / b)
        .collect();
    let sorted = sorted_copy(&rounds);
    let median = quantile_sorted(&sorted, 0.5);
    let (ci_lo, ci_hi) = bootstrap_median_ci(&rounds, 1000, 12345);
    PairedRatio {
        median,
        ci_lo,
        ci_hi,
        rounds,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_stats() {
        let s = summarize(&[10.0, 20.0, 30.0, 40.0, 50.0]);
        assert_eq!(s.median, 30.0);
        assert_eq!(s.mean, 30.0);
        assert_eq!(s.mad, 10.0);
        assert_eq!(s.q1, 20.0);
        assert_eq!(s.q3, 40.0);
        assert_eq!(s.iqr, 20.0);
        assert!(s.ci_lo <= s.median && s.median <= s.ci_hi);
    }

    #[test]
    fn paired_ratio_cancels_drift() {
        let blood = [10.0, 20.0, 30.0, 40.0, 50.0];
        let other = [20.0, 40.0, 60.0, 80.0, 100.0];
        let r = paired_speedup(&blood, &other);
        assert!((r.median - 2.0).abs() < 1e-12);
        assert!((r.ci_lo - 2.0).abs() < 1e-12);
        assert!((r.ci_hi - 2.0).abs() < 1e-12);
    }
}
