//! Strict output validation (runs before timing; any failure aborts the benchmark).

use crate::corpus::Article;

fn is_html_void(tag: &str) -> bool {
    matches!(
        tag.to_ascii_lowercase().as_str(),
        "br" | "hr" | "img" | "input" | "meta" | "link" | "wbr" | "area" | "base" | "col" | "embed"
            | "param" | "source" | "track"
    )
}

/// Verifies balanced XML/HTML tag nesting. Returns total number of tags seen.
pub fn assert_balanced_tags(input: &str, label: &str, allow_html_void: bool) -> Result<usize, String> {
    let bytes = input.as_bytes();
    let mut stack: Vec<&str> = Vec::new();
    let mut count = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        // HTML comment <!-- ... -->
        if bytes[i..].starts_with(b"<!--") {
            let Some(rel) = input[i + 4..].find("-->") else {
                return Err(format!("{label}: unclosed HTML comment at offset {i}"));
            };
            i = i + 4 + rel + 3;
            continue;
        }
        // DOCTYPE or declaration <! ... >
        if bytes[i..].starts_with(b"<!") {
            let Some(rel) = input[i + 2..].find('>') else {
                return Err(format!("{label}: unclosed declaration at offset {i}"));
            };
            i = i + 2 + rel + 1;
            continue;
        }
        // Processing instruction <? ... ?>
        if bytes[i..].starts_with(b"<?") {
            let Some(rel) = input[i + 2..].find("?>") else {
                return Err(format!("{label}: unclosed processing instruction at offset {i}"));
            };
            i = i + 2 + rel + 2;
            continue;
        }

        let tag_start = i;
        i += 1;
        let is_close = if i < bytes.len() && bytes[i] == b'/' {
            i += 1;
            true
        } else {
            false
        };

        let name_start = i;
        while i < bytes.len()
            && (bytes[i].is_ascii_alphanumeric()
                || matches!(bytes[i], b'_' | b':' | b'.' | b'-'))
        {
            i += 1;
        }
        if i == name_start {
            return Err(format!("{label}: invalid '<' at byte offset {tag_start}"));
        }
        let name = &input[name_start..i];

        // Scan to closing '>', respecting quoted attribute values.
        let mut quote: Option<u8> = None;
        let mut found_end = None;
        while i < bytes.len() {
            let b = bytes[i];
            if let Some(q) = quote {
                if b == q {
                    quote = None;
                }
            } else if b == b'"' || b == b'\'' {
                quote = Some(b);
            } else if b == b'>' {
                found_end = Some(i);
                break;
            }
            i += 1;
        }
        let Some(end_idx) = found_end else {
            return Err(format!("{label}: unclosed tag <{name}> starting at offset {tag_start}"));
        };
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        i = end_idx + 1;
        count += 1;

        if self_close || (allow_html_void && is_html_void(name)) {
            continue;
        }
        if !is_close {
            stack.push(name);
        } else {
            match stack.pop() {
                Some(top) if top == name => {}
                Some(top) => {
                    return Err(format!(
                        "{label}: mismatched tag </{name}> (expected </{top}>) near offset {tag_start}"
                    ));
                }
                None => {
                    return Err(format!(
                        "{label}: unexpected closing tag </{name}> near offset {tag_start}"
                    ));
                }
            }
        }
    }

    if let Some(unclosed) = stack.last() {
        return Err(format!("{label}: unclosed tag <{unclosed}>"));
    }
    if count == 0 {
        return Err(format!("{label}: contains no tags"));
    }
    Ok(count)
}

fn first_math_open_tag(s: &str) -> Option<&str> {
    let start = s.find("<math")?;
    let rest = &s[start..];
    let after = rest.as_bytes().get(5).copied()?;
    if !matches!(after, b'>' | b' ' | b'\t' | b'\n' | b'\r') {
        return None;
    }
    let end = rest.find('>')?;
    Some(&rest[..=end])
}

fn has_block_display_attr(tag: &str) -> bool {
    let bytes = tag.as_bytes();
    let mut i = 0;
    while i + 7 < bytes.len() {
        if bytes[i].is_ascii_whitespace() && tag[i + 1..].starts_with("display") {
            let mut j = i + 1 + 7;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if tag[j..].starts_with("\"block\"") || tag[j..].starts_with("'block'") {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

/// Validate a single rendered formula from either Blood or math-core.
pub fn validate_math_output(
    bytes: &[u8],
    tex: &str,
    display: bool,
    engine_id: &str,
    expect_annotation: bool,
) -> Result<(), String> {
    let short_tex = if tex.len() > 72 {
        let mut end = 72;
        while end > 0 && !tex.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}...", &tex[..end])
    } else {
        tex.to_string()
    };
    let label = format!(
        "{engine_id} [{}] {:?}",
        if display { "display" } else { "inline" },
        short_tex
    );

    let s = std::str::from_utf8(bytes)
        .map_err(|e| format!("{label}: output is not valid UTF-8: {e}"))?;
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Err(format!("{label}: empty output"));
    }
    let starts_math = trimmed.starts_with("<math>")
        || trimmed.starts_with("<math ")
        || trimmed.starts_with("<math\t")
        || trimmed.starts_with("<math\n");
    if !starts_math || !trimmed.ends_with("</math>") {
        let head: String = trimmed.chars().take(80).collect();
        return Err(format!(
            "{label}: output is not a single <math>...</math> element: {head:?}"
        ));
    }
    if trimmed.contains("<merror") || trimmed.contains("class=\"katex-error\"") {
        return Err(format!("{label}: output contains an error node"));
    }
    let tag_count = assert_balanced_tags(trimmed, &label, false)?;
    // A real rendered MathML expression has at least <math> + inner MathML elements + </math> (> 2 tags).
    if tag_count <= 2 {
        let head: String = trimmed.chars().take(100).collect();
        return Err(format!(
            "{label}: output has no inner MathML elements (stub output?): {head:?}"
        ));
    }

    let tag = first_math_open_tag(trimmed)
        .ok_or_else(|| format!("{label}: missing <math> start tag"))?;
    let is_block = has_block_display_attr(tag);
    if display && !is_block {
        return Err(format!(
            "{label}: display=true but <math> lacks display=\"block\": {tag}"
        ));
    }
    if !display && is_block {
        return Err(format!(
            "{label}: display=false but <math> has display=\"block\": {tag}"
        ));
    }

    if expect_annotation {
        if !trimmed.contains("<semantics>")
            || !trimmed.contains("</semantics>")
            || !trimmed.contains(r#"<annotation encoding="application/x-tex">"#)
            || !trimmed.contains("</annotation>")
        {
            return Err(format!(
                "{label}: expected <semantics> + <annotation encoding=\"application/x-tex\">"
            ));
        }
    }

    Ok(())
}

fn count_math_open_tags(s: &str) -> (usize, usize) {
    let mut total = 0usize;
    let mut block = 0usize;
    let bytes = s.as_bytes();
    let mut pos = 0usize;
    while let Some(rel) = s[pos..].find("<math") {
        let idx = pos + rel;
        let next = bytes.get(idx + 5).copied();
        if matches!(next, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')) {
            total += 1;
            if let Some(end_rel) = s[idx..].find('>') {
                let tag = &s[idx..=idx + end_rel];
                if has_block_display_attr(tag) {
                    block += 1;
                }
            }
        }
        pos = idx + 5;
    }
    (total, block)
}

fn strip_tags_and_decode(html: &str) -> String {
    let mut raw = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                raw.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => raw.push(ch),
            _ => {}
        }
    }
    let decoded = decode_entities(&raw);
    let mut out = String::with_capacity(decoded.len());
    let mut prev_ws = true;
    for ch in decoded.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = s[i..].find(';') {
                if semi_rel <= 12 {
                    let entity = &s[i + 1..i + semi_rel];
                    let decoded = match entity {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" => Some('\''),
                        e if e.starts_with("#x") || e.starts_with("#X") => {
                            u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32)
                        }
                        e if e.starts_with('#') => {
                            e[1..].parse::<u32>().ok().and_then(char::from_u32)
                        }
                        _ => None,
                    };
                    if let Some(ch) = decoded {
                        out.push(ch);
                        i += semi_rel + 1;
                        continue;
                    }
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn validate_document_output(
    bytes: &[u8],
    article: &Article,
    engine_id: &str,
    strict_blocks: bool,
) -> Result<(), String> {
    let label = format!("{engine_id} article/{}", article.name);
    let s = std::str::from_utf8(bytes)
        .map_err(|e| format!("{label}: output is not valid UTF-8: {e}"))?;
    if s.is_empty() {
        return Err(format!("{label}: empty output"));
    }
    if s.contains("<merror") || s.contains("class=\"katex-error\"") {
        return Err(format!("{label}: output contains an error node"));
    }
    let (opens, blocks) = count_math_open_tags(s);
    let closes = s.matches("</math>").count();
    if opens != article.equations || closes != article.equations {
        return Err(format!(
            "{label}: expected {} <math> elements, found {opens} open / {closes} close",
            article.equations
        ));
    }
    if strict_blocks && blocks != article.display {
        return Err(format!(
            "{label}: expected {} display=\"block\" equations, found {blocks}",
            article.display
        ));
    }
    let text = strip_tags_and_decode(s);
    for title in &article.titles {
        if !text.contains(title.as_str()) {
            return Err(format!("{label}: section title missing: {title:?}"));
        }
    }
    for lead in &article.leads {
        if !text.contains(lead.as_str()) {
            return Err(format!("{label}: paragraph text missing: {lead:?}"));
        }
    }
    assert_balanced_tags(s, &label, true)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_math_and_rejects_stub() {
        let good = br#"<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math>"#;
        validate_math_output(good, "x^2", true, "blood", true).expect("valid");

        let stub = b"<math>x^2)</math>";
        assert!(validate_math_output(stub, "x^2", false, "blood", false).is_err());

        let wrong_mode = b"<math><msup><mi>x</mi><mn>2</mn></msup></math>";
        assert!(validate_math_output(wrong_mode, "x^2", true, "math-core", false).is_err());
    }

    #[test]
    fn handles_quoted_gt_in_attributes() {
        let xml = r#"<math data-x="a>b"><mi>x</mi></math>"#;
        assert_balanced_tags(xml, "test", false).expect("balanced");
    }

    #[test]
    fn validates_document_structure() {
        let article = Article {
            name: "tiny".into(),
            sections: 1,
            subsections: 0,
            paragraphs: 1,
            inline: 1,
            display: 1,
            equations: 2,
            titles: vec!["Preliminaries 1".into()],
            leads: vec!["Recall that the operator".into()],
            source: String::new(),
        };
        let html = br#"<!DOCTYPE html><html><head><meta charset="utf-8"><title>T</title></head><body><article><h2>Preliminaries 1</h2><p>Recall that the operator <math><mi>x</mi></math>.</p><div class="display"><math display="block"><msup><mi>x</mi><mn>2</mn></msup></math></div></article></body></html>"#;
        validate_document_output(html, &article, "blood", true).expect("valid doc");

        // Missing block attribute should fail under strict_blocks=true.
        let bad_block = br#"<!DOCTYPE html><html><body><h2>Preliminaries 1</h2><p>Recall that the operator <math><mi>x</mi></math>.</p><math><msup><mi>x</mi><mn>2</mn></msup></math></body></html>"#;
        assert!(validate_document_output(bad_block, &article, "blood", true).is_err());
        validate_document_output(bad_block, &article, "blood", false).expect("lenient ok");
    }
}
