//! Wrapper for Rust `math-core` 0.9.1 converter configurations.
//!
//! A single `LatexToMathML` instance is created once per configuration and reused
//! across calls via `convert_with_local_state` (no memoisation cache; fresh local
//! equation state per formula).

use math_core::{ConvertResult, LatexError, LatexToMathML, MathCoreConfig, MathDisplay, PrettyPrint};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathCoreVariant {
    /// `MathCoreConfig::default()`: compact MathML Core without `xmlns` or `<annotation>`.
    Default,
    /// Compact MathML Core with `xml_namespace: true` and `annotation: true`
    /// (`<semantics>...<annotation encoding="application/x-tex">...</annotation></semantics>`),
    /// matching Blood's envelope and TeX source annotation emission.
    Annotated,
}

impl MathCoreVariant {
    pub fn id(self) -> &'static str {
        match self {
            MathCoreVariant::Default => "math-core",
            MathCoreVariant::Annotated => "math-core-annotated",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            MathCoreVariant::Default => "math-core 0.9.1 (default)",
            MathCoreVariant::Annotated => "math-core 0.9.1 (xmlns+annotation)",
        }
    }

    pub fn config(self) -> MathCoreConfig {
        match self {
            MathCoreVariant::Default => MathCoreConfig {
                pretty_print: PrettyPrint::Never,
                xml_namespace: false,
                annotation: false,
                ..Default::default()
            },
            MathCoreVariant::Annotated => MathCoreConfig {
                pretty_print: PrettyPrint::Never,
                xml_namespace: true,
                annotation: true,
                ..Default::default()
            },
        }
    }
}

pub struct MathCoreEngine {
    variant: MathCoreVariant,
    converter: LatexToMathML,
}

impl MathCoreEngine {
    pub fn new(variant: MathCoreVariant) -> Result<Self, String> {
        let converter = LatexToMathML::new(variant.config(), Vec::new())
            .map_err(|(err, idx, def)| format!("math-core init failed at macro {idx} ({def:?}): {err:?}"))?;
        Ok(Self { variant, converter })
    }

    pub fn variant(&self) -> MathCoreVariant {
        self.variant
    }

    #[inline]
    pub fn render(&self, tex: &str, display: MathDisplay) -> Result<ConvertResult, Box<LatexError>> {
        self.converter.convert_with_local_state(tex, display)
    }
}
