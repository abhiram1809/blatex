# LaTeX Math Symbol Dictionary (`data/symbols.json`)

Data-driven LaTeX math symbol lookup table for the `blatex` Blood compiler-based TeX-to-MathML engine.

## Schema

`data/symbols.json` is a UTF-8 JSON object mapping LaTeX control-word names (without the leading `\`) to two-element `[kind, unicodeString]` tuples:

```json
{
  "Gamma": ["normal", "Γ"],
  "alpha": ["mi", "α"],
  "int": ["integral", "∫"],
  "langle": ["delim", "⟨"],
  "lim": ["lim", "lim"],
  "sin": ["func", "sin"],
  "sum": ["large", "∑"],
  "times": ["mo", "×"]
}
```

- **Keys**: ASCII letters only (`^[A-Za-z]+$`), sorted in deterministic ASCII lexicographical order, with no leading backslash.
- **Values**: `[kind, unicodeString]` where `unicodeString` is a non-empty, NFC-normalized UTF-8 string containing no Private Use Area (PUA), control, or surrogate code points.

### Kinds and MathML Mapping

| `kind` | Count | Semantics | Typical MathML Target |
| --- | ---: | --- | --- |
| `mi` | 50 | Italic identifier (lowercase Greek, italic uppercase Greek `varGamma`–`varOmega`, italic letterlikes such as `imath`, `jmath`, `ell`, `hbar`, `partial`, `wp`) | `<mi>…</mi>` (uses MathML `math-auto` italicization) |
| `normal` | 90 | Upright identifier (upright uppercase Greek `Alpha`–`Omega`, Hebrew `aleph`–`daleth`, `Re`, `Im`, `Bbbk`, `nabla`, `infty`, `emptyset`, geometric/suit/misc mathord symbols) | `<mi mathvariant="normal">…</mi>` |
| `mo` | 382 | Operators, binary ops, relations, negations, arrows, logic quantifiers/connectives, dots, and math punctuation (`bmod`, `prime`, `colon`, etc.) | `<mo>…</mo>` |
| `large` | 14 | Big n-ary operators with movable limits (`sum`, `prod`, `coprod`, `bigcup`, `bigcap`, `bigoplus`, `bigotimes`, `bigodot`, `biguplus`, `bigsqcup`, `bigsqcap`, `bigvee`, `bigwedge`, `intop`) | `<mo movablelimits="true">…</mo>` |
| `integral` | 9 | Integrals with nonmovable limits (`int`, `iint`, `iiint`, `iiiint`, `oint`, `oiint`, `oiiint`, `idotsint`, `smallint`) | `<mo movablelimits="false">…</mo>` |
| `func` | 32 | Named functions without movable limits (`sin`, `cos`, `tan`, `log`, `ln`, `exp`, `ker`, `dim`, plus KaTeX European trig/hyperbolic aliases `tg`, `ctg`, `arcctg`, `sh`, `ch`, `th`, etc.) | `<mi mathvariant="normal">…</mi>` (or `<mo>` with function-application spacing) |
| `lim` | 12 | Named functions with movable limits (`lim`, `limsup`, `liminf`, `inf`, `sup`, `max`, `min`, `det`, `gcd`, `Pr`, `injlim`, `projlim`) | `<mo movablelimits="true">…</mo>` |
| `delim` | 35 | Stretchy/fence delimiters (`lparen`, `lbrack`, `lbrace`, `langle`, `lfloor`, `lceil`, `vert`, `Vert`, `lvert`, `lVert`, `backslash`, corners, moustaches, groups, double brackets `llbracket`/`rrbracket`, etc.) | `<mo fence="true" stretchy="true">…</mo>` |

**Total entries**: 624.

## Scope and Caveats

- **ASCII-letter control words only**: Single-character non-letter control symbols (`\{`, `\}`, `\|`, `\,`, `\;`, `\!`, `\%`, etc.) and literal punctuation (`+`, `-`, `=`, `<`, `>`, `(`, `)`, `[`, `]`) are intentionally excluded and handled by the lexer/parser.
- **No formatting, macro, or argument-taking commands**: Layout, style, font, accent, spacing, and macro commands (such as `\frac`, `\sqrt`, `\hat`, `\bar`, `\vec`, `\mathbb`, `\mathrm`, `\operatorname`, `\left`, `\right`, `\big`, `\limits`, `\nolimits`, `\displaystyle`, `\quad`, `\not`, `\pmod`, `\pod`, `\xleftarrow`, `\xrightarrow`, `\varlimsup`) are excluded.
- **Math mode focus**: Text-mode-only letter commands (`\ae`, `\oe`, `\ss`, `\o`, `\l`, `\i`, `\j`) are excluded. `\th` maps to `["func", "th"]` (math-mode hyperbolic tangent alias, matching KaTeX) rather than text-mode thorn.
- **Vertical arrows as delimiters**: `\uparrow`, `\downarrow`, `\updownarrow`, `\Uparrow`, `\Downarrow`, and `\Updownarrow` are classified as `mo` because their primary role in expressions is as relation/arrow operators; parsers handling `\left`/`\right` or sized delimiters should also allow these six arrows as stretchy delimiters.
- **TeX/KaTeX variant distinctions preserved**:
  - `\epsilon` maps to lunate `ϵ` (`U+03F5`) and `\varepsilon` to `ε` (`U+03B5`).
  - `\phi` maps to straight `ϕ` (`U+03D5`) and `\varphi` to curly `φ` (`U+03C6`).
  - `\Gamma`..`\Omega` use `normal` while `\varGamma`..`\varOmega` use `mi` with the same Greek capital code points, relying on MathML `<mi>` vs `<mi mathvariant="normal">` semantics.
  - `\bot` is `normal` (`mathord`) whereas `\perp` is `mo` (`mathrel`), matching TeX/KaTeX spacing classes.
  - `\preceq`/`\succeq` map to `⪯`/`⪰` (`U+2AAF`/`U+2AB0`) while `\preccurlyeq`/`\succcurlyeq` map to `≼`/`≽` (`U+227C`/`U+227D`).
  - `\langle`/`\rangle` use mathematical angle brackets `⟨`/`⟩` (`U+27E8`/`U+27E9`), not deprecated CJK angle brackets.
- **Combining negations (no PUA)**: Negated AMS relations without precomposed Unicode code points (`nleqslant`, `ngeqslant`, `nleqq`, `ngeqq`, `npreceq`, `nsucceq`, `nsubseteqq`, `nsupseteqq`) use `<base> + U+0338` (`COMBINING LONG SOLIDUS OVERLAY`) instead of font-specific Private Use Area code points.
- **Intentional MathML/Unicode refinements over KaTeX webfont mappings**:
  - `vert`/`lvert`/`rvert` map to `|` (`U+007C`) and `Vert`/`lVert`/`rVert` map to `‖` (`U+2016`) (MathML stretchy fence code points) rather than relation code points `∣` (`U+2223`) / `∥` (`U+2225`), which remain on `mid` and `parallel`.
  - `ncong` maps to `≇` (`U+2247`, NEITHER APPROXIMATELY NOR ACTUALLY EQUAL TO) rather than `≆` (`U+2246`).
  - `npreceq`/`nsucceq` map to `⪯̸`/`⪰̸` (`U+2AAF`/`U+2AB0` + `U+0338`), reserving `⋠`/`⋡` (`U+22E0`/`U+22E1`) for `npreccurlyeq`/`nsucccurlyeq`.
  - `backepsilon` maps to `϶` (`U+03F6`, GREEK REVERSED LUNATE EPSILON SYMBOL) and `Diamond` maps to `◇` (`U+25C7`, distinct from `lozenge` `◊` `U+25CA`).
- **Multi-word limit functions**: `limsup`, `liminf`, `injlim`, and `projlim` separate words with `U+2009` (`THIN SPACE`) to mirror TeX's `\,` thin spacing.
- **Layout-dependent nuances**:
  - `\smallint` is classified as `integral` (nonmovable limits); the 8-kind schema does not encode `largeop="false"`.
  - `\dots` defaults to baseline `…` (`U+2026`); context-sensitive dot selection (`amsmath` lookahead) belongs in the parser/layout layer.
  - `\iff`, `\implies`, and `\impliedby` map directly to `⟺`, `⟹`, and `⟸` (`mo`); TeX's extra thick-space padding (`\;`) is a layout concern.

## Sources and Attribution

`data/symbols.json` is an original, clean-room data table authored for `blatex`. No third-party source code was copied into this repository. Symbol names, categories, and Unicode code point mappings were cross-referenced against the following public standards and open-licensed specifications:

- **The Unicode Standard & UAX #25 (Unicode Support for Mathematics)** — Unicode Consortium (Unicode License v3).
- **W3C XML Entity Definitions for Characters (3rd Edition) & MathML Core** — W3C (W3C Software and Document License).
- **KaTeX Supported Functions & Symbol Mappings** — Khan Academy / KaTeX contributors (MIT License), used as the reference target for command coverage and Unicode parity.
- **Standard TeX, LaTeX2e, `amsmath`, `amssymb`, `latexsym`, `mathtools`, and `unicode-math`** conventions.

## Validation

Run the built-in Node test suite (no external dependencies required):

```bash
node --test test/symbols-data.test.mjs
```
