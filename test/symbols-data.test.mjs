import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SYMBOLS_PATH = resolve(__dirname, "../data/symbols.json");

const VALID_KINDS = new Set([
  "mi",
  "normal",
  "mo",
  "large",
  "integral",
  "func",
  "lim",
  "delim",
]);

const rawBytes = readFileSync(SYMBOLS_PATH);
const rawText = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
const symbols = JSON.parse(rawText);

test("data/symbols.json is valid UTF-8 without BOM and has no duplicate keys", () => {
  assert.equal(rawText.startsWith("\uFEFF"), false, "Must not start with a UTF-8 BOM");
  assert.equal(typeof symbols, "object");
  assert.notEqual(symbols, null);
  assert.equal(Array.isArray(symbols), false);

  // Verify every top-level key in raw JSON is unique (JSON.parse silently overwrites duplicates)
  const keyMatches = [...rawText.matchAll(/^\s*"([^"]+)"\s*:/gm)].map((m) => m[1]);
  const seen = new Set();
  const duplicates = [];
  for (const key of keyMatches) {
    if (seen.has(key)) duplicates.push(key);
    seen.add(key);
  }
  assert.deepEqual(duplicates, [], `Duplicate keys found: ${duplicates.join(", ")}`);
  assert.equal(keyMatches.length, Object.keys(symbols).length);
});

test("keys are ASCII letters only, sorted lexicographically, and dictionary is comprehensive", () => {
  const keys = Object.keys(symbols);
  assert.ok(keys.length >= 500, `Expected comprehensive dictionary (>= 500), got ${keys.length}`);

  for (const key of keys) {
    assert.match(key, /^[A-Za-z]+$/, `Key must be ASCII letters only (no backslash): ${key}`);
  }

  const sorted = [...keys].sort();
  assert.deepEqual(keys, sorted, "Keys must be sorted in deterministic ASCII lexicographical order");
});

test("every entry conforms to [kind, unicodeString] with valid Unicode invariants", () => {
  const kindCounts = Object.fromEntries([...VALID_KINDS].map((k) => [k, 0]));

  for (const [cmd, entry] of Object.entries(symbols)) {
    assert.ok(Array.isArray(entry), `${cmd}: value must be an array`);
    assert.equal(entry.length, 2, `${cmd}: tuple must have length 2`);

    const [kind, unicode] = entry;
    assert.equal(typeof kind, "string", `${cmd}: kind must be a string`);
    assert.ok(VALID_KINDS.has(kind), `${cmd}: invalid kind "${kind}"`);
    assert.equal(typeof unicode, "string", `${cmd}: unicodeString must be a string`);
    assert.ok(unicode.length > 0, `${cmd}: unicodeString must be non-empty`);
    assert.equal(
      unicode.normalize("NFC"),
      unicode,
      `${cmd}: unicodeString must be NFC-normalized`,
    );

    // Check individual Unicode scalar values
    for (const ch of unicode) {
      const cp = ch.codePointAt(0);
      assert.notEqual(cp, 0xfffd, `${cmd}: must not contain U+FFFD replacement char`);
      assert.equal(
        cp >= 0xd800 && cp <= 0xdfff,
        false,
        `${cmd}: must not contain unpaired surrogate`,
      );
      assert.equal(
        cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f),
        false,
        `${cmd}: must not contain control char U+${cp.toString(16)}`,
      );
      assert.equal(
        (cp >= 0xe000 && cp <= 0xf8ff) ||
          (cp >= 0xf0000 && cp <= 0xffffd) ||
          (cp >= 0x100000 && cp <= 0x10fffd),
        false,
        `${cmd}: must not contain Private Use Area char U+${cp.toString(16)}`,
      );
    }

    if (kind === "func") {
      assert.match(unicode, /^[A-Za-z]+$/, `${cmd}: func text should be ASCII letters`);
    }
    if (kind === "lim") {
      assert.match(
        unicode,
        /^[A-Za-z]+(?:\u2009[A-Za-z]+)*$/,
        `${cmd}: lim text should be ASCII letters separated by optional thin space`,
      );
    }

    kindCounts[kind] += 1;
  }

  for (const kind of VALID_KINDS) {
    assert.ok(kindCounts[kind] > 0, `Expected at least one entry for kind "${kind}"`);
  }
});

test("excludes formatting, macro, spacing, and argument-taking commands", () => {
  const excluded = [
    "frac",
    "dfrac",
    "tfrac",
    "sqrt",
    "hat",
    "bar",
    "vec",
    "tilde",
    "dot",
    "ddot",
    "mathbb",
    "mathcal",
    "mathfrak",
    "mathrm",
    "mathbf",
    "mathit",
    "mathsf",
    "mathtt",
    "text",
    "textbf",
    "operatorname",
    "overset",
    "underset",
    "stackrel",
    "left",
    "right",
    "big",
    "Big",
    "bigg",
    "Bigg",
    "limits",
    "nolimits",
    "displaystyle",
    "textstyle",
    "scriptstyle",
    "scriptscriptstyle",
    "quad",
    "qquad",
    "thinspace",
    "not",
    "pmod",
    "pod",
    "xleftarrow",
    "xrightarrow",
    "begin",
    "end",
    "def",
    "newcommand",
  ];

  for (const cmd of excluded) {
    assert.equal(
      Object.hasOwn(symbols, cmd),
      false,
      `Formatting/macro/argument-taking command "${cmd}" must not be in symbols.json`,
    );
  }
});

test("Greek letters and variants match TeX/KaTeX Unicode conventions", () => {
  // Lowercase Greek + key lunate/straight TeX distinctions
  assert.deepEqual(symbols.alpha, ["mi", "\u03B1"]);
  assert.deepEqual(symbols.beta, ["mi", "\u03B2"]);
  assert.deepEqual(symbols.epsilon, ["mi", "\u03F5"]); // lunate ϵ
  assert.deepEqual(symbols.varepsilon, ["mi", "\u03B5"]); // ε
  assert.deepEqual(symbols.theta, ["mi", "\u03B8"]);
  assert.deepEqual(symbols.vartheta, ["mi", "\u03D1"]);
  assert.deepEqual(symbols.kappa, ["mi", "\u03BA"]);
  assert.deepEqual(symbols.varkappa, ["mi", "\u03F0"]);
  assert.deepEqual(symbols.omicron, ["mi", "\u03BF"]);
  assert.deepEqual(symbols.pi, ["mi", "\u03C0"]);
  assert.deepEqual(symbols.varpi, ["mi", "\u03D6"]);
  assert.deepEqual(symbols.rho, ["mi", "\u03C1"]);
  assert.deepEqual(symbols.varrho, ["mi", "\u03F1"]);
  assert.deepEqual(symbols.sigma, ["mi", "\u03C3"]);
  assert.deepEqual(symbols.varsigma, ["mi", "\u03C2"]);
  assert.deepEqual(symbols.phi, ["mi", "\u03D5"]); // stroked ϕ
  assert.deepEqual(symbols.varphi, ["mi", "\u03C6"]); // curly φ
  assert.deepEqual(symbols.omega, ["mi", "\u03C9"]);
  assert.deepEqual(symbols.digamma, ["normal", "\u03DD"]);

  // Upright uppercase Greek (all 24) vs italic var-uppercase Greek (11)
  const upperGreek = [
    ["Alpha", "\u0391"],
    ["Beta", "\u0392"],
    ["Gamma", "\u0393"],
    ["Delta", "\u0394"],
    ["Epsilon", "\u0395"],
    ["Zeta", "\u0396"],
    ["Eta", "\u0397"],
    ["Theta", "\u0398"],
    ["Iota", "\u0399"],
    ["Kappa", "\u039A"],
    ["Lambda", "\u039B"],
    ["Mu", "\u039C"],
    ["Nu", "\u039D"],
    ["Xi", "\u039E"],
    ["Omicron", "\u039F"],
    ["Pi", "\u03A0"],
    ["Rho", "\u03A1"],
    ["Sigma", "\u03A3"],
    ["Tau", "\u03A4"],
    ["Upsilon", "\u03A5"],
    ["Phi", "\u03A6"],
    ["Chi", "\u03A7"],
    ["Psi", "\u03A8"],
    ["Omega", "\u03A9"],
  ];
  for (const [name, ch] of upperGreek) {
    assert.deepEqual(symbols[name], ["normal", ch]);
  }

  const varUpper = [
    "Gamma",
    "Delta",
    "Theta",
    "Lambda",
    "Xi",
    "Pi",
    "Sigma",
    "Upsilon",
    "Phi",
    "Psi",
    "Omega",
  ];
  for (const name of varUpper) {
    assert.deepEqual(symbols[`var${name}`], ["mi", symbols[name][1]]);
  }
});

test("letterlike, Hebrew, constants, and special symbols", () => {
  assert.deepEqual(symbols.imath, ["mi", "\u0131"]);
  assert.deepEqual(symbols.jmath, ["mi", "\u0237"]);
  assert.deepEqual(symbols.ell, ["mi", "\u2113"]);
  assert.deepEqual(symbols.wp, ["mi", "\u2118"]);
  assert.deepEqual(symbols.hbar, ["mi", "\u210F"]);
  assert.deepEqual(symbols.hslash, ["mi", "\u210F"]);
  assert.deepEqual(symbols.partial, ["mi", "\u2202"]);

  assert.deepEqual(symbols.nabla, ["normal", "\u2207"]);
  assert.deepEqual(symbols.infty, ["normal", "\u221E"]);
  assert.deepEqual(symbols.emptyset, ["normal", "\u2205"]);
  assert.deepEqual(symbols.varnothing, ["normal", "\u2205"]);
  assert.deepEqual(symbols.aleph, ["normal", "\u2135"]);
  assert.deepEqual(symbols.beth, ["normal", "\u2136"]);
  assert.deepEqual(symbols.gimel, ["normal", "\u2137"]);
  assert.deepEqual(symbols.daleth, ["normal", "\u2138"]);
  assert.deepEqual(symbols.Re, ["normal", "\u211C"]);
  assert.deepEqual(symbols.Im, ["normal", "\u2111"]);
  // Astral plane (non-BMP) UTF-8 verification: U+1D55C MATHEMATICAL DOUBLE-STRUCK SMALL K
  assert.deepEqual(symbols.Bbbk, ["normal", "\u{1D55C}"]);
  assert.equal([...symbols.Bbbk[1]].length, 1);
  assert.equal(symbols.Bbbk[1].codePointAt(0), 0x1d55c);
  assert.deepEqual(symbols.Finv, ["normal", "\u2132"]);
  assert.deepEqual(symbols.Game, ["normal", "\u2141"]);
  assert.deepEqual(symbols.mho, ["normal", "\u2127"]);
  assert.deepEqual(symbols.eth, ["normal", "\u00F0"]);

  // TeX spacing class distinction: \bot is mathord (normal), \perp is mathrel (mo)
  assert.deepEqual(symbols.bot, ["normal", "\u22A5"]);
  assert.deepEqual(symbols.perp, ["mo", "\u22A5"]);
  assert.deepEqual(symbols.top, ["normal", "\u22A4"]);
});

test("set theory, logic, relations, AMS operators, arrows, and dots", () => {
  // Arithmetic & binary ops
  assert.deepEqual(symbols.pm, ["mo", "\u00B1"]);
  assert.deepEqual(symbols.mp, ["mo", "\u2213"]);
  assert.deepEqual(symbols.times, ["mo", "\u00D7"]);
  assert.deepEqual(symbols.div, ["mo", "\u00F7"]);
  assert.deepEqual(symbols.cdot, ["mo", "\u22C5"]);
  assert.deepEqual(symbols.bullet, ["mo", "\u2219"]);
  assert.deepEqual(symbols.oplus, ["mo", "\u2295"]);
  assert.deepEqual(symbols.otimes, ["mo", "\u2297"]);
  assert.deepEqual(symbols.setminus, ["mo", "\u2216"]);
  assert.deepEqual(symbols.bmod, ["mo", "mod"]);
  assert.deepEqual(symbols.ltimes, ["mo", "\u22C9"]);
  assert.deepEqual(symbols.rtimes, ["mo", "\u22CA"]);
  assert.deepEqual(symbols.boxplus, ["mo", "\u229E"]);
  assert.deepEqual(symbols.barwedge, ["mo", "\u22BC"]);
  assert.deepEqual(symbols.veebar, ["mo", "\u22BB"]);

  // Set & logic
  assert.deepEqual(symbols.in, ["mo", "\u2208"]);
  assert.deepEqual(symbols.notin, ["mo", "\u2209"]);
  assert.deepEqual(symbols.ni, ["mo", "\u220B"]);
  assert.deepEqual(symbols.subset, ["mo", "\u2282"]);
  assert.deepEqual(symbols.subseteq, ["mo", "\u2286"]);
  assert.deepEqual(symbols.subseteqq, ["mo", "\u2AC5"]);
  assert.deepEqual(symbols.subsetneq, ["mo", "\u228A"]);
  assert.deepEqual(symbols.forall, ["mo", "\u2200"]);
  assert.deepEqual(symbols.exists, ["mo", "\u2203"]);
  assert.deepEqual(symbols.nexists, ["mo", "\u2204"]);
  assert.deepEqual(symbols.land, ["mo", "\u2227"]);
  assert.deepEqual(symbols.lor, ["mo", "\u2228"]);
  assert.deepEqual(symbols.lnot, ["mo", "\u00AC"]);
  assert.deepEqual(symbols.vdash, ["mo", "\u22A2"]);
  assert.deepEqual(symbols.models, ["mo", "\u22A8"]);
  assert.deepEqual(symbols.nvDash, ["mo", "\u22AD"]);

  // Relations & AMS negations (including combining solidus overlay)
  assert.deepEqual(symbols.leq, ["mo", "\u2264"]);
  assert.deepEqual(symbols.geq, ["mo", "\u2265"]);
  assert.deepEqual(symbols.neq, ["mo", "\u2260"]);
  assert.deepEqual(symbols.equiv, ["mo", "\u2261"]);
  assert.deepEqual(symbols.approx, ["mo", "\u2248"]);
  assert.deepEqual(symbols.leqslant, ["mo", "\u2A7D"]);
  assert.deepEqual(symbols.geqslant, ["mo", "\u2A7E"]);
  assert.deepEqual(symbols.preceq, ["mo", "\u2AAF"]);
  assert.deepEqual(symbols.preccurlyeq, ["mo", "\u227C"]);
  assert.deepEqual(symbols.nless, ["mo", "\u226E"]);
  assert.deepEqual(symbols.nleq, ["mo", "\u2270"]);
  assert.deepEqual(symbols.nleqslant, ["mo", "\u2A7D\u0338"]);
  assert.deepEqual(symbols.npreceq, ["mo", "\u2AAF\u0338"]);
  assert.deepEqual(symbols.coloneqq, ["mo", "\u2254"]);
  assert.deepEqual(symbols.eqqcolon, ["mo", "\u2255"]);
  assert.deepEqual(symbols.backepsilon, ["mo", "\u03F6"]);
  assert.deepEqual(symbols.origof, ["mo", "\u22B6"]);
  assert.deepEqual(symbols.imageof, ["mo", "\u22B7"]);
  assert.deepEqual(symbols.And, ["mo", "&"]);

  // Arrows
  assert.deepEqual(symbols.to, ["mo", "\u2192"]);
  assert.deepEqual(symbols.gets, ["mo", "\u2190"]);
  assert.deepEqual(symbols.rightarrow, ["mo", "\u2192"]);
  assert.deepEqual(symbols.Rightarrow, ["mo", "\u21D2"]);
  assert.deepEqual(symbols.Leftrightarrow, ["mo", "\u21D4"]);
  assert.deepEqual(symbols.longrightarrow, ["mo", "\u27F6"]);
  assert.deepEqual(symbols.implies, ["mo", "\u27F9"]);
  assert.deepEqual(symbols.impliedby, ["mo", "\u27F8"]);
  assert.deepEqual(symbols.iff, ["mo", "\u27FA"]);
  assert.deepEqual(symbols.mapsto, ["mo", "\u21A6"]);
  assert.deepEqual(symbols.longmapsto, ["mo", "\u27FC"]);
  assert.deepEqual(symbols.mapsfrom, ["mo", "\u21A4"]);
  assert.deepEqual(symbols.hookrightarrow, ["mo", "\u21AA"]);
  assert.deepEqual(symbols.twoheadrightarrow, ["mo", "\u21A0"]);
  assert.deepEqual(symbols.rightleftharpoons, ["mo", "\u21CC"]);
  assert.deepEqual(symbols.nrightarrow, ["mo", "\u219B"]);
  assert.deepEqual(symbols.nRightarrow, ["mo", "\u21CF"]);
  assert.deepEqual(symbols.uparrow, ["mo", "\u2191"]);
  assert.deepEqual(symbols.downarrow, ["mo", "\u2193"]);

  // Dots
  assert.deepEqual(symbols.ldots, ["mo", "\u2026"]);
  assert.deepEqual(symbols.dots, ["mo", "\u2026"]);
  assert.deepEqual(symbols.cdots, ["mo", "\u22EF"]);
  assert.deepEqual(symbols.vdots, ["mo", "\u22EE"]);
  assert.deepEqual(symbols.ddots, ["mo", "\u22F1"]);
  assert.deepEqual(symbols.iddots, ["mo", "\u22F0"]);
});

test("big operators, integrals, named functions, limit functions, and delimiters", () => {
  // Large operators (movable limits)
  assert.deepEqual(symbols.sum, ["large", "\u2211"]);
  assert.deepEqual(symbols.prod, ["large", "\u220F"]);
  assert.deepEqual(symbols.coprod, ["large", "\u2210"]);
  assert.deepEqual(symbols.bigcup, ["large", "\u22C3"]);
  assert.deepEqual(symbols.bigcap, ["large", "\u22C2"]);
  assert.deepEqual(symbols.bigoplus, ["large", "\u2A01"]);
  assert.deepEqual(symbols.bigotimes, ["large", "\u2A02"]);
  assert.deepEqual(symbols.bigodot, ["large", "\u2A00"]);
  assert.deepEqual(symbols.biguplus, ["large", "\u2A04"]);
  assert.deepEqual(symbols.bigsqcup, ["large", "\u2A06"]);
  assert.deepEqual(symbols.bigvee, ["large", "\u22C1"]);
  assert.deepEqual(symbols.bigwedge, ["large", "\u22C0"]);
  assert.deepEqual(symbols.intop, ["large", "\u222B"]);

  // Integrals (nonmovable limits)
  assert.deepEqual(symbols.int, ["integral", "\u222B"]);
  assert.deepEqual(symbols.iint, ["integral", "\u222C"]);
  assert.deepEqual(symbols.iiint, ["integral", "\u222D"]);
  assert.deepEqual(symbols.iiiint, ["integral", "\u2A0C"]);
  assert.deepEqual(symbols.oint, ["integral", "\u222E"]);
  assert.deepEqual(symbols.oiint, ["integral", "\u222F"]);
  assert.deepEqual(symbols.oiiint, ["integral", "\u2230"]);
  assert.deepEqual(symbols.idotsint, ["integral", "\u222B\u22EF\u222B"]);
  assert.deepEqual(symbols.smallint, ["integral", "\u222B"]);

  // Named functions (no movable limits)
  for (const fn of ["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "arcctg", "sinh", "cosh", "tanh", "coth", "exp", "log", "ln", "lg", "arg", "deg", "dim", "hom", "ker"]) {
    assert.deepEqual(symbols[fn], ["func", fn]);
  }

  // Limit functions (movable limits)
  assert.deepEqual(symbols.lim, ["lim", "lim"]);
  assert.deepEqual(symbols.limsup, ["lim", "lim\u2009sup"]);
  assert.deepEqual(symbols.liminf, ["lim", "lim\u2009inf"]);
  assert.deepEqual(symbols.injlim, ["lim", "inj\u2009lim"]);
  assert.deepEqual(symbols.projlim, ["lim", "proj\u2009lim"]);
  assert.deepEqual(symbols.inf, ["lim", "inf"]);
  assert.deepEqual(symbols.sup, ["lim", "sup"]);
  assert.deepEqual(symbols.max, ["lim", "max"]);
  assert.deepEqual(symbols.min, ["lim", "min"]);
  assert.deepEqual(symbols.det, ["lim", "det"]);
  assert.deepEqual(symbols.gcd, ["lim", "gcd"]);
  assert.deepEqual(symbols.Pr, ["lim", "Pr"]);

  // Delimiters
  assert.deepEqual(symbols.lparen, ["delim", "("]);
  assert.deepEqual(symbols.rparen, ["delim", ")"]);
  assert.deepEqual(symbols.lbrack, ["delim", "["]);
  assert.deepEqual(symbols.rbrack, ["delim", "]"]);
  assert.deepEqual(symbols.lbrace, ["delim", "{"]);
  assert.deepEqual(symbols.rbrace, ["delim", "}"]);
  assert.deepEqual(symbols.langle, ["delim", "\u27E8"]);
  assert.deepEqual(symbols.rangle, ["delim", "\u27E9"]);
  assert.deepEqual(symbols.lfloor, ["delim", "\u230A"]);
  assert.deepEqual(symbols.rfloor, ["delim", "\u230B"]);
  assert.deepEqual(symbols.lceil, ["delim", "\u2308"]);
  assert.deepEqual(symbols.rceil, ["delim", "\u2309"]);
  assert.deepEqual(symbols.vert, ["delim", "|"]);
  assert.deepEqual(symbols.Vert, ["delim", "\u2016"]);
  assert.deepEqual(symbols.lvert, ["delim", "|"]);
  assert.deepEqual(symbols.rVert, ["delim", "\u2016"]);
  assert.deepEqual(symbols.backslash, ["delim", "\\"]);
  assert.deepEqual(symbols.ulcorner, ["delim", "\u231C"]);
  assert.deepEqual(symbols.urcorner, ["delim", "\u231D"]);
  assert.deepEqual(symbols.llcorner, ["delim", "\u231E"]);
  assert.deepEqual(symbols.lrcorner, ["delim", "\u231F"]);
  assert.deepEqual(symbols.llbracket, ["delim", "\u27E6"]);
  assert.deepEqual(symbols.rrbracket, ["delim", "\u27E7"]);
});
