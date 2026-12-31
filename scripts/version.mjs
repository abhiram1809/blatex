#!/usr/bin/env node
// Synchronized SemVer version manager & CI consistency checker for blatex.
// Keeps package.json, package-lock.json, package.blood, bench/native/Cargo.toml,
// bench/native/Cargo.lock, and lib/version.mjs in lockstep.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const FILES = {
  packageJson: path.join(ROOT, 'package.json'),
  packageLock: path.join(ROOT, 'package-lock.json'),
  packageBlood: path.join(ROOT, 'package.blood'),
  cargoToml: path.join(ROOT, 'bench', 'native', 'Cargo.toml'),
  cargoLock: path.join(ROOT, 'bench', 'native', 'Cargo.lock'),
  versionModule: path.join(ROOT, 'lib', 'version.mjs'),
  changelog: path.join(ROOT, 'CHANGELOG.md'),
};

const HELP = `Usage: node scripts/version.mjs [options] [major|minor|patch|<semver>]

Options:
  --check              Verify all version manifests and lib/version.mjs match (exit 1 on drift)
  --tag <vX.Y.Z>       With --check, also verify that the given git tag matches the manifest version
  --dry-run            Preview target version and files to update without writing
  --no-changelog       Skip updating CHANGELOG.md when bumping
  -h, --help           Show this help text

Examples:
  node scripts/version.mjs --check
  node scripts/version.mjs --check --tag v0.1.0
  node scripts/version.mjs patch
  node scripts/version.mjs minor --dry-run
  node scripts/version.mjs 0.2.0-rc.1
`;

function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version).trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || null,
    build: m[5] || null,
    raw: m[0],
  };
}

/**
 * Locate the top-level `version: "..."` field inside `Package { ... }` in package.blood.
 */
function findBloodPackageVersion(text) {
  const pkgOpen = /^Package\s*\{/m.exec(text);
  if (!pkgOpen) return null;
  let depth = 1;
  let lineStart = pkgOpen.index + pkgOpen[0].length;
  while (lineStart < text.length && depth > 0) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const line = text.slice(lineStart, lineEnd);
    if (depth === 1) {
      const m = /^(\s*version:\s*")([^"]+)(")/.exec(line);
      if (m) {
        return {
          version: m[2],
          start: lineStart + m[1].length,
          end: lineStart + m[1].length + m[2].length,
        };
      }
    }
    let inStr = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (ch === '\\') i++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === '/' && line[i + 1] === '/') {
        break;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return null;
}

/**
 * Locate `version = "..."` strictly inside the `[package]` section of Cargo.toml.
 */
function findCargoTomlVersion(text) {
  const sectionRe = /^\[([^\]]+)\]\s*(?:#.*)?$/gm;
  let pkgBodyStart = -1;
  let pkgBodyEnd = text.length;
  let m;
  while ((m = sectionRe.exec(text)) !== null) {
    const header = m[1].trim();
    if (pkgBodyStart === -1) {
      if (header === 'package') {
        pkgBodyStart = m.index + m[0].length;
      }
    } else {
      pkgBodyEnd = m.index;
      break;
    }
  }
  if (pkgBodyStart === -1) return null;
  const body = text.slice(pkgBodyStart, pkgBodyEnd);
  const vm = /^(\s*version\s*=\s*")([^"]+)(")/m.exec(body);
  if (!vm) return null;
  return {
    version: vm[2],
    start: pkgBodyStart + vm.index + vm[1].length,
    end: pkgBodyStart + vm.index + vm[1].length + vm[2].length,
  };
}

/**
 * Locate `version = "..."` inside the `[[package]]` entry for `blatex-native-bench` in Cargo.lock.
 */
function findCargoLockVersion(text, pkgName = 'blatex-native-bench') {
  const headerRe = /^\[\[package\]\]\s*$/gm;
  const starts = [];
  let m;
  while ((m = headerRe.exec(text)) !== null) {
    starts.push({ index: m.index, bodyStart: m.index + m[0].length });
  }
  for (let i = 0; i < starts.length; i++) {
    const bodyStart = starts[i].bodyStart;
    const bodyEnd = i + 1 < starts.length ? starts[i + 1].index : text.length;
    const block = text.slice(bodyStart, bodyEnd);
    const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(block);
    if (!nameMatch || nameMatch[1] !== pkgName) continue;
    const verMatch = /^(\s*version\s*=\s*")([^"]+)(")/m.exec(block);
    if (!verMatch) return null;
    return {
      version: verMatch[2],
      start: bodyStart + verMatch.index + verMatch[1].length,
      end: bodyStart + verMatch.index + verMatch[1].length + verMatch[2].length,
    };
  }
  return null;
}

function readCurrentVersions() {
  const pkg = JSON.parse(fs.readFileSync(FILES.packageJson, 'utf8'));
  const lock = JSON.parse(fs.readFileSync(FILES.packageLock, 'utf8'));
  const bloodText = fs.readFileSync(FILES.packageBlood, 'utf8');
  const cargoTomlText = fs.readFileSync(FILES.cargoToml, 'utf8');
  const cargoLockText = fs.readFileSync(FILES.cargoLock, 'utf8');
  const versionModText = fs.readFileSync(FILES.versionModule, 'utf8');

  const bloodLoc = findBloodPackageVersion(bloodText);
  const cargoTomlLoc = findCargoTomlVersion(cargoTomlText);
  const cargoLockLoc = findCargoLockVersion(cargoLockText);
  const versionModMatch = /export const VERSION = '([^']+)';/.exec(versionModText);

  return {
    'package.json': pkg.version ?? null,
    'package-lock.json (root)': lock.version ?? null,
    'package-lock.json (packages[""])': lock.packages?.['']?.version ?? null,
    'package.blood': bloodLoc ? bloodLoc.version : null,
    'bench/native/Cargo.toml': cargoTomlLoc ? cargoTomlLoc.version : null,
    'bench/native/Cargo.lock': cargoLockLoc ? cargoLockLoc.version : null,
    'lib/version.mjs': versionModMatch ? versionModMatch[1] : null,
  };
}

function checkVersions(expectedTag = null) {
  const versions = readCurrentVersions();
  const entries = Object.entries(versions);
  const canonical = versions['package.json'];

  const errors = [];
  if (!canonical || !parseSemver(canonical)) {
    errors.push(`package.json has invalid SemVer version: ${JSON.stringify(canonical)}`);
  }

  for (const [label, value] of entries) {
    if (value !== canonical) {
      errors.push(`${label} has version ${JSON.stringify(value)} (expected ${JSON.stringify(canonical)})`);
    }
  }

  if (expectedTag !== null) {
    const cleanTag = expectedTag.replace(/^refs\/tags\//, '');
    const expected = `v${canonical}`;
    if (cleanTag !== expected) {
      errors.push(`tag ${JSON.stringify(cleanTag)} does not match manifest version ${JSON.stringify(expected)}`);
    }
  }

  if (errors.length > 0) {
    process.stderr.write(`Version check failed:\n${errors.map((e) => `  - ${e}`).join('\n')}\n`);
    process.exit(1);
  }

  process.stdout.write(`ok: all ${entries.length} version locations match ${canonical}\n`);
  return canonical;
}

function computeNextVersion(current, target) {
  const parsed = parseSemver(current);
  if (!parsed) {
    throw new Error(`Current package.json version is not valid SemVer: ${current}`);
  }
  if (target === 'major') return `${parsed.major + 1}.0.0`;
  if (target === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  if (target === 'patch') {
    if (parsed.prerelease) return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  }
  const explicit = target.startsWith('v') ? target.slice(1) : target;
  if (!parseSemver(explicit)) {
    throw new Error(`Invalid version target "${target}". Expected major, minor, patch, or SemVer X.Y.Z`);
  }
  return explicit;
}

function buildUpdatedChangelog(text, nextVersion) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const escaped = nextVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingHeadingRe = new RegExp(`^## \\[${escaped}\\](?:\\s|$)`);
  const unreleasedHeadingRe = /^## \[Unreleased\]\s*$/;

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let unreleasedLineIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    if (existingHeadingRe.test(line)) {
      return null;
    }
    if (unreleasedLineIdx === -1 && unreleasedHeadingRe.test(line)) {
      unreleasedLineIdx = i;
    }
  }

  if (unreleasedLineIdx === -1) return null;
  const today = new Date().toISOString().slice(0, 10);
  const nextLines = [
    ...lines.slice(0, unreleasedLineIdx + 1),
    '',
    `## [${nextVersion}] - ${today}`,
    ...lines.slice(unreleasedLineIdx + 1),
  ];
  return nextLines.join(eol);
}

function writeFilesAtomically(updates) {
  const originals = updates.map(({ file }) => ({
    file,
    original: fs.readFileSync(file),
    mode: fs.lstatSync(file).mode & 0o777,
  }));
  const staged = [];
  const committed = [];

  try {
    // Phase 1: Stage all temp files in their destination directories before replacing anything.
    for (let i = 0; i < updates.length; i++) {
      const { file, content } = updates[i];
      const dir = path.dirname(file);
      const tmpPath = path.join(dir, `.blatex-ver-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
      let fd;
      try {
        fd = fs.openSync(tmpPath, 'wx', 0o666);
        if (process.platform !== 'win32') {
          fs.fchmodSync(fd, originals[i].mode);
        }
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        staged.push({ file, tmpPath, idx: i });
      } catch (err) {
        if (fd !== undefined) {
          try { fs.closeSync(fd); } catch {}
        }
        try { fs.unlinkSync(tmpPath); } catch {}
        throw err;
      }
    }

    // Phase 2: Rename all staged files into place.
    for (const item of staged) {
      fs.renameSync(item.tmpPath, item.file);
      committed.push(item.idx);
    }
  } catch (err) {
    // Clean up any unrenamed temp files.
    for (const item of staged) {
      try { fs.unlinkSync(item.tmpPath); } catch {}
    }
    // Roll back already-renamed files to their original bytes.
    for (const idx of committed) {
      const orig = originals[idx];
      try {
        fs.writeFileSync(orig.file, orig.original);
      } catch {
        // best-effort rollback
      }
    }
    throw err;
  }
}

function bumpVersion(target, { dryRun = false, updateChangelogFlag = true } = {}) {
  const current = checkVersions();
  const next = computeNextVersion(current, target);

  if (next === current) {
    process.stdout.write(`Version is already ${current}; nothing to do.\n`);
    return;
  }

  // Compute and validate every file update in memory first.
  const pkg = JSON.parse(fs.readFileSync(FILES.packageJson, 'utf8'));
  pkg.version = next;
  const nextPkg = `${JSON.stringify(pkg, null, 2)}\n`;

  const lock = JSON.parse(fs.readFileSync(FILES.packageLock, 'utf8'));
  lock.version = next;
  if (lock.packages && lock.packages['']) {
    lock.packages[''].version = next;
  }
  const nextLock = `${JSON.stringify(lock, null, 2)}\n`;

  const bloodText = fs.readFileSync(FILES.packageBlood, 'utf8');
  const bloodLoc = findBloodPackageVersion(bloodText);
  if (!bloodLoc) throw new Error('Failed to locate Package version in package.blood');
  const nextBlood = bloodText.slice(0, bloodLoc.start) + next + bloodText.slice(bloodLoc.end);

  const cargoTomlText = fs.readFileSync(FILES.cargoToml, 'utf8');
  const cargoTomlLoc = findCargoTomlVersion(cargoTomlText);
  if (!cargoTomlLoc) throw new Error('Failed to locate [package] version in bench/native/Cargo.toml');
  const nextCargoToml =
    cargoTomlText.slice(0, cargoTomlLoc.start) + next + cargoTomlText.slice(cargoTomlLoc.end);

  const cargoLockText = fs.readFileSync(FILES.cargoLock, 'utf8');
  const cargoLockLoc = findCargoLockVersion(cargoLockText);
  if (!cargoLockLoc) throw new Error('Failed to locate blatex-native-bench version in bench/native/Cargo.lock');
  const nextCargoLock =
    cargoLockText.slice(0, cargoLockLoc.start) + next + cargoLockText.slice(cargoLockLoc.end);

  const nextVersionMod = `export const VERSION = '${next}';\n`;

  const updates = [
    { file: FILES.packageJson, content: nextPkg },
    { file: FILES.packageLock, content: nextLock },
    { file: FILES.packageBlood, content: nextBlood },
    { file: FILES.cargoToml, content: nextCargoToml },
    { file: FILES.cargoLock, content: nextCargoLock },
    { file: FILES.versionModule, content: nextVersionMod },
  ];

  let changelogUpdated = false;
  if (updateChangelogFlag && fs.existsSync(FILES.changelog)) {
    const nextChangelog = buildUpdatedChangelog(fs.readFileSync(FILES.changelog, 'utf8'), next);
    if (nextChangelog !== null) {
      updates.push({ file: FILES.changelog, content: nextChangelog });
      changelogUpdated = true;
    }
  }

  if (dryRun) {
    process.stdout.write(`Dry run: would bump ${current} -> ${next}\n`);
    for (const { file } of updates) {
      process.stdout.write(`  - ${path.relative(ROOT, file)}\n`);
    }
    return;
  }

  writeFilesAtomically(updates);

  checkVersions();
  process.stdout.write(
    `Bumped blatex ${current} -> ${next}${changelogUpdated ? ' (updated CHANGELOG.md)' : ''}\n` +
      `Next steps:\n` +
      `  git add -A && git commit -m "Release v${next}"\n` +
      `  git tag -a v${next} -m "v${next}"\n` +
      `  git push origin main --follow-tags\n`,
  );
}

function main(argv) {
  let check = false;
  let tag = null;
  let dryRun = false;
  let updateChangelogFlag = true;
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      process.stdout.write(HELP);
      return;
    }
    if (arg === '--check') {
      check = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--no-changelog') {
      updateChangelogFlag = false;
      continue;
    }
    if (arg === '--tag') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('--tag requires a value');
      }
      tag = argv[++i];
      continue;
    }
    if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
      if (!tag) throw new Error('--tag requires a non-empty value');
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }

  if (check || positionals.length === 0) {
    if (positionals.length > 0) {
      throw new Error('Cannot combine --check with a version bump target');
    }
    checkVersions(tag);
    return;
  }

  if (positionals.length > 1) {
    throw new Error(`Expected a single version bump target, got: ${positionals.join(' ')}`);
  }
  if (tag !== null) {
    throw new Error('--tag can only be used with --check');
  }

  bumpVersion(positionals[0], { dryRun, updateChangelogFlag });
}

try {
  main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`version.mjs: ${err.message}\n`);
  process.exit(1);
}
