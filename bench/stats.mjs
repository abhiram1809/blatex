// Small, dependency-free statistics helpers for the benchmark harness.

export function sortedCopy(xs) {
  return Float64Array.from(xs).sort();
}

export function quantileSorted(sorted, q) {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(xs) {
  return quantileSorted(sortedCopy(xs), 0.5);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bootstrap 95% confidence interval of the median (deterministic). */
export function bootstrapMedianCI(xs, resamples = 1000, seed = 12345) {
  const n = xs.length;
  if (n < 3) return [Math.min(...xs), Math.max(...xs)];
  const rnd = mulberry32(seed);
  const meds = new Float64Array(resamples);
  const tmp = new Float64Array(n);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < n; i++) tmp[i] = xs[Math.floor(rnd() * n)];
    tmp.sort();
    meds[r] = quantileSorted(tmp, 0.5);
  }
  meds.sort();
  return [quantileSorted(meds, 0.025), quantileSorted(meds, 0.975)];
}

/**
 * Summary statistics for a list of samples (any unit).
 * Dispersion is reported as MAD (median absolute deviation, robust),
 * IQR, standard deviation and coefficient of variation.
 */
export function summarize(xs) {
  const n = xs.length;
  const sorted = sortedCopy(xs);
  const med = quantileSorted(sorted, 0.5);
  let sum = 0;
  for (const x of xs) sum += x;
  const mean = sum / n;
  let ss = 0;
  for (const x of xs) ss += (x - mean) * (x - mean);
  const stddev = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const dev = Float64Array.from(xs, (x) => Math.abs(x - med)).sort();
  const mad = quantileSorted(dev, 0.5);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const [ciLo, ciHi] = bootstrapMedianCI(xs);
  return {
    n,
    min: sorted[0],
    max: sorted[n - 1],
    mean,
    median: med,
    stddev,
    cv: mean === 0 ? 0 : stddev / mean,
    mad,
    madPct: med === 0 ? 0 : mad / med,
    q1,
    q3,
    iqr: q3 - q1,
    p95: quantileSorted(sorted, 0.95),
    ciLo,
    ciHi,
  };
}
