//! Parser for the byte-length-prefixed corpus exported by
//! `bench/native/scripts/export-corpus.mjs`.

use math_core::MathDisplay;

use crate::sha256::sha256_short_hex;

#[derive(Debug, Clone)]
pub struct Formula {
    pub id: String,
    pub category: String,
    pub display: bool,
    pub tex: String,
}

#[derive(Debug, Clone)]
pub struct Article {
    pub name: String,
    pub sections: usize,
    pub subsections: usize,
    pub paragraphs: usize,
    pub inline: usize,
    pub display: usize,
    pub equations: usize,
    pub include_title: Option<bool>,
    pub title: String,
    pub author: String,
    pub titles: Vec<String>,
    pub leads: Vec<String>,
    pub source: String,
}

#[derive(Debug, Clone)]
pub struct Corpus {
    pub seed: u64,
    pub sha256: String,
    pub corpus_formulas: Vec<Formula>,
    pub variable_formulas: Vec<Formula>,
    pub articles: Vec<Article>,
}

#[derive(Debug, Clone)]
pub struct MathItem {
    pub id: String,
    pub tex: String,
    pub display: bool,
}

impl MathItem {
    pub fn blood_mode(&self) -> u32 {
        if self.display { 1 } else { 0 }
    }

    pub fn math_core_display(&self) -> MathDisplay {
        if self.display {
            MathDisplay::Block
        } else {
            MathDisplay::Inline
        }
    }
}

#[derive(Debug, Clone)]
pub enum WorkloadKind {
    Math { items: Vec<MathItem> },
    Document { article: Article },
}

#[derive(Debug, Clone)]
pub struct Workload {
    pub id: String,
    pub group: String,
    pub description: String,
    pub kind: WorkloadKind,
}

impl Workload {
    pub fn is_document(&self) -> bool {
        matches!(self.kind, WorkloadKind::Document { .. })
    }

    pub fn input_bytes(&self) -> usize {
        match &self.kind {
            WorkloadKind::Math { items } => items.iter().map(|i| i.tex.len()).sum(),
            WorkloadKind::Document { article } => article.source.len(),
        }
    }

    pub fn equations_per_op(&self) -> usize {
        match &self.kind {
            WorkloadKind::Math { items } => items.len(),
            WorkloadKind::Document { article } => article.equations,
        }
    }
}

struct Cursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_line(&mut self) -> Result<&'a str, String> {
        if self.pos >= self.data.len() {
            return Err("unexpected EOF while reading header line".into());
        }
        let rest = &self.data[self.pos..];
        let nl = rest
            .iter()
            .position(|&b| b == b'\n')
            .ok_or_else(|| format!("missing newline near byte {}", self.pos))?;
        let line = std::str::from_utf8(&rest[..nl])
            .map_err(|e| format!("invalid UTF-8 in line near byte {}: {e}", self.pos))?;
        self.pos += nl + 1;
        Ok(line)
    }

    fn read_payload(&mut self, len: usize) -> Result<String, String> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or_else(|| "payload length overflow".to_string())?;
        if end >= self.data.len() {
            return Err(format!(
                "truncated payload at byte {} (needed {len} bytes + LF)",
                self.pos
            ));
        }
        let s = std::str::from_utf8(&self.data[self.pos..end])
            .map_err(|e| format!("invalid UTF-8 in payload at byte {}: {e}", self.pos))?
            .to_string();
        if self.data[end] != b'\n' {
            return Err(format!(
                "expected LF framing byte after payload at byte {}, found 0x{:02x}",
                end, self.data[end]
            ));
        }
        self.pos = end + 1;
        Ok(s)
    }
}

fn parse_usize(s: &str, label: &str) -> Result<usize, String> {
    s.parse::<usize>()
        .map_err(|e| format!("invalid {label} {s:?}: {e}"))
}

fn parse_kv_u64(field: &str, key: &str) -> Result<u64, String> {
    let val = field
        .strip_prefix(&format!("{key}="))
        .ok_or_else(|| format!("expected header field {key}=..., got {field:?}"))?;
    val.parse::<u64>()
        .map_err(|e| format!("invalid {key} {val:?}: {e}"))
}

pub fn parse_corpus(bytes: &[u8]) -> Result<Corpus, String> {
    let sha256 = sha256_short_hex(bytes);
    let mut cur = Cursor::new(bytes);

    let header = cur.read_line()?;
    let parts: Vec<&str> = header.split('\t').collect();
    if parts.len() != 5 || parts[0] != "BLATEX_CORPUS_V1" {
        return Err(format!("invalid corpus header: {header:?}"));
    }
    let seed = parse_kv_u64(parts[1], "seed")?;
    let variable_count = parse_kv_u64(parts[2], "variable_count")? as usize;
    let formula_count = parse_kv_u64(parts[3], "formulas")? as usize;
    let article_count = parse_kv_u64(parts[4], "articles")? as usize;

    let mut corpus_formulas = Vec::new();
    let mut variable_formulas = Vec::new();

    for i in 0..formula_count {
        let line = cur.read_line()?;
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() != 5 || cols[0] != "F" {
            return Err(format!("invalid formula record #{i}: {line:?}"));
        }
        let id = cols[1].to_string();
        let category = cols[2].to_string();
        let display = match cols[3] {
            "0" => false,
            "1" => true,
            other => return Err(format!("invalid display flag {other:?} in formula {id}")),
        };
        let byte_len = parse_usize(cols[4], "tex byte length")?;
        let tex = cur.read_payload(byte_len)?;
        let f = Formula {
            id,
            category,
            display,
            tex,
        };
        if f.category == "variable" {
            variable_formulas.push(f);
        } else {
            corpus_formulas.push(f);
        }
    }

    if variable_formulas.len() != variable_count {
        return Err(format!(
            "header declared variable_count={variable_count}, parsed {}",
            variable_formulas.len()
        ));
    }

    let remaining = bytes.len().saturating_sub(cur.pos);
    if article_count > remaining {
        return Err(format!(
            "header declared articles={article_count}, exceeding remaining {remaining} bytes"
        ));
    }
    let mut articles = Vec::with_capacity(article_count.min(remaining / 16).min(1024));
    for i in 0..article_count {
        let line = cur.read_line()?;
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() != 11 || cols[0] != "A" {
            return Err(format!("invalid article record #{i}: {line:?}"));
        }
        let name = cols[1].to_string();
        let sections = parse_usize(cols[2], "sections")?;
        let subsections = parse_usize(cols[3], "subsections")?;
        let paragraphs = parse_usize(cols[4], "paragraphs")?;
        let inline = parse_usize(cols[5], "inline")?;
        let display = parse_usize(cols[6], "display")?;
        let equations = parse_usize(cols[7], "equations")?;
        let titles_len = parse_usize(cols[8], "titles_len")?;
        let leads_len = parse_usize(cols[9], "leads_len")?;
        let source_len = parse_usize(cols[10], "source_len")?;

        let rem_titles = bytes.len().saturating_sub(cur.pos);
        if titles_len > rem_titles {
            return Err(format!(
                "article {name}: titles_len={titles_len} exceeds remaining {rem_titles} bytes"
            ));
        }
        let mut titles = Vec::with_capacity(titles_len.min(rem_titles / 4).min(1024));
        for _ in 0..titles_len {
            let tl = cur.read_line()?;
            let tlen = tl
                .strip_prefix("T\t")
                .ok_or_else(|| format!("expected T record in article {name}, got {tl:?}"))?;
            let n = parse_usize(tlen, "title len")?;
            titles.push(cur.read_payload(n)?);
        }

        let rem_leads = bytes.len().saturating_sub(cur.pos);
        if leads_len > rem_leads {
            return Err(format!(
                "article {name}: leads_len={leads_len} exceeds remaining {rem_leads} bytes"
            ));
        }
        let mut leads = Vec::with_capacity(leads_len.min(rem_leads / 4).min(1024));
        for _ in 0..leads_len {
            let ll = cur.read_line()?;
            let llen = ll
                .strip_prefix("L\t")
                .ok_or_else(|| format!("expected L record in article {name}, got {ll:?}"))?;
            let n = parse_usize(llen, "lead len")?;
            leads.push(cur.read_payload(n)?);
        }

        let mut include_title = None;
        let mut doc_title = String::new();
        let mut doc_author = String::new();
        let sl = loop {
            let next_line = cur.read_line()?;
            if let Some(flag) = next_line.strip_prefix("IT\t") {
                include_title = match flag {
                    "0" => Some(false),
                    "1" => Some(true),
                    other => {
                        return Err(format!(
                            "article {name}: invalid IT flag {other:?}"
                        ));
                    }
                };
            } else if let Some(dt_len) = next_line.strip_prefix("DT\t") {
                let n = parse_usize(dt_len, "document title len")?;
                doc_title = cur.read_payload(n)?;
            } else if let Some(da_len) = next_line.strip_prefix("DA\t") {
                let n = parse_usize(da_len, "document author len")?;
                doc_author = cur.read_payload(n)?;
            } else {
                break next_line;
            }
        };
        let slen_str = sl
            .strip_prefix("S\t")
            .ok_or_else(|| format!("expected S record in article {name}, got {sl:?}"))?;
        let slen = parse_usize(slen_str, "source len")?;
        if slen != source_len {
            return Err(format!(
                "article {name}: header source_len {source_len} != S length {slen}"
            ));
        }
        let source = cur.read_payload(slen)?;
        articles.push(Article {
            name,
            sections,
            subsections,
            paragraphs,
            inline,
            display,
            equations,
            include_title,
            title: doc_title,
            author: doc_author,
            titles,
            leads,
            source,
        });
    }

    let end = cur.read_line()?;
    if end != "END" {
        return Err(format!("expected END sentinel, got {end:?}"));
    }
    if cur.pos != bytes.len() {
        return Err(format!(
            "trailing {} bytes after END sentinel",
            bytes.len() - cur.pos
        ));
    }

    Ok(Corpus {
        seed,
        sha256,
        corpus_formulas,
        variable_formulas,
        articles,
    })
}

pub fn build_workloads(corpus: &Corpus, include_formulas: bool, include_documents: bool) -> Vec<Workload> {
    let mut out = Vec::new();
    let as_items = |list: &[Formula], force: Option<bool>| -> Vec<MathItem> {
        list.iter()
            .map(|f| MathItem {
                id: f.id.clone(),
                tex: f.tex.clone(),
                display: force.unwrap_or(f.display),
            })
            .collect()
    };

    out.push(Workload {
        id: "suite/mixed".into(),
        group: "suite".into(),
        description: format!(
            "all {} corpus formulas, each in its natural mode (mixed inline/display)",
            corpus.corpus_formulas.len()
        ),
        kind: WorkloadKind::Math {
            items: as_items(&corpus.corpus_formulas, None),
        },
    });
    out.push(Workload {
        id: "suite/inline".into(),
        group: "suite".into(),
        description: "all corpus formulas, display=false".into(),
        kind: WorkloadKind::Math {
            items: as_items(&corpus.corpus_formulas, Some(false)),
        },
    });
    out.push(Workload {
        id: "suite/display".into(),
        group: "suite".into(),
        description: "all corpus formulas, display=true".into(),
        kind: WorkloadKind::Math {
            items: as_items(&corpus.corpus_formulas, Some(true)),
        },
    });

    for cat in ["simple", "medium", "complex", "matrix"] {
        let filtered: Vec<Formula> = corpus
            .corpus_formulas
            .iter()
            .filter(|f| f.category == cat)
            .cloned()
            .collect();
        if !filtered.is_empty() {
            out.push(Workload {
                id: format!("category/{cat}"),
                group: "category".into(),
                description: format!("corpus formulas of category \"{cat}\""),
                kind: WorkloadKind::Math {
                    items: as_items(&filtered, None),
                },
            });
        }
    }

    if !corpus.variable_formulas.is_empty() {
        out.push(Workload {
            id: "variable/generated".into(),
            group: "variable".into(),
            description: format!(
                "{} distinct seeded-random formulas (seed {}); defeats memoisation",
                corpus.variable_formulas.len(),
                corpus.seed
            ),
            kind: WorkloadKind::Math {
                items: as_items(&corpus.variable_formulas, None),
            },
        });
    }

    if include_formulas {
        for f in &corpus.corpus_formulas {
            out.push(Workload {
                id: format!("formula/{}", f.id),
                group: "formula".into(),
                description: format!(
                    "single formula ({}): {} bytes of TeX",
                    f.category,
                    f.tex.len()
                ),
                kind: WorkloadKind::Math {
                    items: vec![MathItem {
                        id: f.id.clone(),
                        tex: f.tex.clone(),
                        display: f.display,
                    }],
                },
            });
        }
    }

    if include_documents {
        for a in &corpus.articles {
            out.push(Workload {
                id: format!("article/{}", a.name),
                group: "article".into(),
                description: format!(
                    "Blood-only native whole-document LaTeX article \"{}\" ({} equations; not comparable to math-core)",
                    a.name, a.equations
                ),
                kind: WorkloadKind::Document { article: a.clone() },
            });
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_with_newlines_and_tabs() {
        let tex = "a\tb\n\\\\c";
        let raw = format!(
            "BLATEX_CORPUS_V1\tseed=7\tvariable_count=1\tformulas=2\tarticles=0\n\
             F\tf1\tsimple\t0\t3\nx^2\n\
             F\tvar-0\tvariable\t1\t{}\n{}\n\
             END\n",
            tex.len(),
            tex
        );
        let c = parse_corpus(raw.as_bytes()).expect("parse");
        assert_eq!(c.seed, 7);
        assert_eq!(c.corpus_formulas.len(), 1);
        assert_eq!(c.variable_formulas.len(), 1);
        assert_eq!(c.variable_formulas[0].tex, tex);
        assert!(c.variable_formulas[0].display);
    }

    #[test]
    fn rejects_overflow_payload_and_huge_counts_without_panicking() {
        let header = format!(
            "BLATEX_CORPUS_V1\tseed=1\tvariable_count=0\tformulas=1\tarticles=0\n\
             F\tf1\tsimple\t0\t{}\n",
            usize::MAX
        );
        assert!(parse_corpus(header.as_bytes()).is_err());

        let exact_max = "BLATEX_CORPUS_V1\tseed=1\tvariable_count=0\tformulas=1\tarticles=0\nF\tf1\tsimple\t0\t";
        let pos_after_len = exact_max.len() + usize::MAX.to_string().len() + 1;
        let len_for_max = usize::MAX - pos_after_len;
        let crafted = format!("{exact_max}{len_for_max}\n");
        assert!(parse_corpus(crafted.as_bytes()).is_err());

        let huge_articles = "BLATEX_CORPUS_V1\tseed=1\tvariable_count=0\tformulas=0\tarticles=999999999999\nEND\n";
        assert!(parse_corpus(huge_articles.as_bytes()).is_err());
    }
}
