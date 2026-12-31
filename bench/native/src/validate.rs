//! Strict output validation (runs before timing; any failure aborts the benchmark).

use crate::corpus::Article;

const MATHML_NS: &str = "http://www.w3.org/1998/Math/MathML";

fn is_html_void(tag: &str) -> bool {
    matches!(
        tag.to_ascii_lowercase().as_str(),
        "br" | "hr" | "img" | "input" | "meta" | "link" | "wbr" | "area" | "base" | "col" | "embed"
            | "param" | "source" | "track"
    )
}

fn is_mathml_content_tag(tag: &str) -> bool {
    matches!(
        tag,
        "mi" | "mn" | "mo" | "mtext" | "mspace" | "ms" | "mfrac" | "msqrt" | "mroot" | "msup"
            | "msub" | "msubsup" | "munder" | "mover" | "munderover" | "mtable" | "mtr" | "mtd"
            | "menclose" | "mpadded" | "mphantom" | "mstyle" | "mmultiscripts"
    )
}

fn find_tag_end(s: &str, start: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = start;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn skip_raw_element(s: &str, after_open: usize, tag_lower: &str) -> Option<usize> {
    let mut pos = after_open;
    let bytes = s.as_bytes();
    let needle = tag_lower.as_bytes();
    while let Some(rel) = s[pos..].find("</") {
        let close_start = pos + rel;
        let cand_start = close_start + 2;
        let cand_end = cand_start + needle.len();
        if cand_end <= bytes.len() && bytes[cand_start..cand_end].eq_ignore_ascii_case(needle) {
            let mut k = cand_end;
            while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                k += 1;
            }
            if k < bytes.len() && bytes[k] == b'>' {
                return Some(k + 1);
            }
        }
        pos = close_start + 2;
    }
    None
}

fn skip_head_element(s: &str, after_open: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = after_open;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else {
            return None;
        };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let end = s[i + 4..].find("-->")?;
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let end = s[i + 9..].find("]]>")?;
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let end = s[i + 2..].find("?>")?;
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let end = s[i + 2..].find('>')?;
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let end_idx = find_tag_end(s, j)?;
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        if is_close && name.eq_ignore_ascii_case("head") {
            return Some(end_idx + 1);
        }
        if !is_close
            && !self_close
            && (name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style"))
        {
            let lower = name.to_ascii_lowercase();
            i = skip_raw_element(s, end_idx + 1, &lower)?;
            continue;
        }
        i = end_idx + 1;
    }
    None
}

fn has_class_token(tag: &str, token: &str) -> bool {
    parse_tag_attr(tag, "class")
        .map(|cls| cls.split_ascii_whitespace().any(|t| t == token))
        .unwrap_or(false)
}

/// Parse an attribute value from a single start tag `<name attr="val" ...>` using
/// a quote-aware tokenizer (so matches inside another attribute's value are ignored).
fn parse_tag_attr<'a>(tag: &'a str, target_attr: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    if bytes.first() != Some(&b'<') || bytes.last() != Some(&b'>') {
        return None;
    }
    let mut i = 1;
    let end = if bytes.len() >= 2 && bytes[bytes.len() - 2] == b'/' {
        bytes.len() - 2
    } else {
        bytes.len() - 1
    };
    // Skip tag name.
    while i < end && !bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    while i < end {
        while i < end && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= end {
            break;
        }
        let name_start = i;
        while i < end && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let attr_name = &tag[name_start..i];
        while i < end && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let val = if i < end && bytes[i] == b'=' {
            i += 1;
            while i < end && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < end && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let q = bytes[i];
                i += 1;
                let v_start = i;
                while i < end && bytes[i] != q {
                    i += 1;
                }
                let v = &tag[v_start..i];
                if i < end {
                    i += 1;
                }
                v
            } else {
                let v_start = i;
                while i < end && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                &tag[v_start..i]
            }
        } else {
            ""
        };
        if attr_name.eq_ignore_ascii_case(target_attr) {
            return Some(val);
        }
    }
    None
}

/// Verifies balanced XML/HTML tag nesting. Returns total number of tags seen.
pub fn assert_balanced_tags(
    input: &str,
    label: &str,
    allow_html_void: bool,
) -> Result<usize, String> {
    assert_balanced_tags_opts(input, label, allow_html_void, false)
}

fn assert_balanced_tags_opts(
    input: &str,
    label: &str,
    allow_html_void: bool,
    require_single_root: bool,
) -> Result<usize, String> {
    let bytes = input.as_bytes();
    let mut stack: Vec<&str> = Vec::new();
    let mut count = 0usize;
    let mut root_count = 0usize;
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
        // CDATA section <![CDATA[ ... ]]>
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(rel) = input[i + 9..].find("]]>") else {
                return Err(format!("{label}: unclosed CDATA section at offset {i}"));
            };
            i = i + 9 + rel + 3;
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
        if i < bytes.len() && bytes[i].is_ascii_alphabetic() {
            i += 1;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric()
                    || matches!(bytes[i], b'_' | b':' | b'.' | b'-'))
            {
                i += 1;
            }
        }
        if i == name_start {
            return Err(format!("{label}: invalid '<' at byte offset {tag_start}"));
        }
        let name = &input[name_start..i];

        let Some(end_idx) = find_tag_end(input, i) else {
            return Err(format!("{label}: unclosed tag <{name}> starting at offset {tag_start}"));
        };
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        i = end_idx + 1;
        count += 1;

        if !is_close && stack.is_empty() {
            root_count += 1;
            if require_single_root && root_count > 1 {
                return Err(format!(
                    "{label}: multiple root elements detected near offset {tag_start}"
                ));
            }
        }

        if self_close || (allow_html_void && is_html_void(name)) {
            continue;
        }
        if !is_close {
            if allow_html_void
                && (name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style"))
            {
                let lower = name.to_ascii_lowercase();
                let Some(next_i) = skip_raw_element(input, i, &lower) else {
                    return Err(format!(
                        "{label}: unclosed raw element <{name}> starting at offset {tag_start}"
                    ));
                };
                i = next_i;
                count += 1;
                continue;
            }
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
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = s[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = s[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = s[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = s[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let Some(end) = find_tag_end(s, j) else { break };
        if !is_close && name == "math" {
            return Some(&s[i..=end]);
        }
        i = end + 1;
    }
    None
}

fn has_block_display_attr(tag: &str) -> bool {
    parse_tag_attr(tag, "display") == Some("block")
}

fn has_mathml_content(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = s[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = s[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = s[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = s[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let Some(end) = find_tag_end(s, j) else { break };
        if !is_close && is_mathml_content_tag(name) {
            return true;
        }
        i = end + 1;
    }
    false
}

fn has_semantics_element(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    let mut saw_open = false;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = s[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = s[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = s[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = s[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let Some(end) = find_tag_end(s, j) else { break };
        if name == "semantics" {
            if !is_close {
                saw_open = true;
            } else if saw_open {
                return true;
            }
        }
        i = end + 1;
    }
    false
}

fn has_error_node(s: &str, skip_html_raw: bool) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = s[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = s[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = s[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = s[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let Some(end) = find_tag_end(s, j) else { break };
        let self_close = !is_close && end > name_start && bytes[end - 1] == b'/';
        let tag = &s[i..=end];
        if !is_close {
            if skip_html_raw && !self_close {
                if name.eq_ignore_ascii_case("head") {
                    i = skip_head_element(s, end + 1).unwrap_or(bytes.len());
                    continue;
                }
                if name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style") {
                    let lower = name.to_ascii_lowercase();
                    i = skip_raw_element(s, end + 1, &lower).unwrap_or(bytes.len());
                    continue;
                }
            }
            if name == "merror"
                || has_class_token(tag, "katex-error")
                || has_class_token(tag, "math-core-error")
            {
                return true;
            }
        }
        i = end + 1;
    }
    false
}

fn find_closing_tag_start(s: &str, start: usize, tag_name: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let needle = tag_name.as_bytes();
    let mut i = start;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let end = s[i + 4..].find("-->")?;
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let end = s[i + 9..].find("]]>")?;
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let end = s[i + 2..].find("?>")?;
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"</") {
            let cand_start = i + 2;
            let cand_end = cand_start + needle.len();
            if cand_end <= bytes.len() && &bytes[cand_start..cand_end] == needle {
                let mut k = cand_end;
                while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b'>' {
                    return Some(i);
                }
            }
        }
        i += 1;
    }
    None
}

fn extract_annotation(s: &str) -> Option<(Option<&str>, String)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else {
            return None;
        };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let end = s[i + 4..].find("-->")?;
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let end = s[i + 9..].find("]]>")?;
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let end = s[i + 2..].find("?>")?;
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let end = s[i + 2..].find('>')?;
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let open_end = find_tag_end(s, j)?;
        let self_close = !is_close && open_end > name_start && bytes[open_end - 1] == b'/';
        if !is_close && name == "annotation" {
            let open_tag = &s[i..=open_end];
            let encoding = parse_tag_attr(open_tag, "encoding");
            if self_close {
                return Some((encoding, String::new()));
            }
            let body_start = open_end + 1;
            let close_start = find_closing_tag_start(s, body_start, "annotation")?;
            let decoded = decode_entities(&s[body_start..close_start]);
            return Some((encoding, decoded));
        }
        i = open_end + 1;
    }
    None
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
    if has_error_node(trimmed, false) {
        return Err(format!("{label}: output contains an error node"));
    }
    let tag_count = assert_balanced_tags_opts(trimmed, &label, false, true)?;
    if tag_count <= 2 || !has_mathml_content(trimmed) {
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
        if parse_tag_attr(tag, "xmlns") != Some(MATHML_NS) {
            return Err(format!(
                "{label}: <math> lacks xmlns=\"{MATHML_NS}\": {tag}"
            ));
        }
        if !has_semantics_element(trimmed) {
            return Err(format!(
                "{label}: expected <semantics> + <annotation encoding=\"application/x-tex\">"
            ));
        }
        let Some((encoding, ann_text)) = extract_annotation(trimmed) else {
            return Err(format!("{label}: missing <annotation> element"));
        };
        if encoding != Some("application/x-tex") {
            return Err(format!(
                "{label}: expected annotation encoding=\"application/x-tex\", got {encoding:?}"
            ));
        }
        if ann_text != tex {
            return Err(format!(
                "{label}: annotation does not match source TeX: got {ann_text:?}"
            ));
        }
    }

    Ok(())
}

fn count_math_tags(s: &str) -> (usize, usize, usize) {
    let mut opens = 0usize;
    let mut closes = 0usize;
    let mut block = 0usize;
    let bytes = s.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        let Some(rel) = s[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = s[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = s[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = s[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = s[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }

        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &s[name_start..j];
        let Some(end_idx) = find_tag_end(s, j) else { break };
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        let tag = &s[i..=end_idx];

        if !is_close {
            if !self_close && name.eq_ignore_ascii_case("head") {
                i = skip_head_element(s, end_idx + 1).unwrap_or(bytes.len());
                continue;
            }
            if !self_close
                && (name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style"))
            {
                let lower = name.to_ascii_lowercase();
                i = skip_raw_element(s, end_idx + 1, &lower).unwrap_or(bytes.len());
                continue;
            }
            if name == "math" {
                opens += 1;
                if has_block_display_attr(tag) {
                    block += 1;
                }
                if self_close {
                    closes += 1;
                }
            }
        } else if name == "math" {
            closes += 1;
        }

        i = end_idx + 1;
    }

    (opens, closes, block)
}

fn find_body_slice(html: &str) -> &str {
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = html[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = html[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = html[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = html[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = html[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &html[name_start..j];
        let Some(end_idx) = find_tag_end(html, j) else { break };
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        if !is_close && !self_close {
            if name.eq_ignore_ascii_case("head") {
                i = skip_head_element(html, end_idx + 1).unwrap_or(bytes.len());
                continue;
            }
            if name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style") {
                let lower = name.to_ascii_lowercase();
                i = skip_raw_element(html, end_idx + 1, &lower).unwrap_or(bytes.len());
                continue;
            }
        }
        if !is_close && name.eq_ignore_ascii_case("body") {
            return &html[i..];
        }
        i = end_idx + 1;
    }
    html
}

fn strip_tags_and_decode(html: &str) -> String {
    let body = find_body_slice(html);
    let bytes = body.as_bytes();
    let mut raw = String::with_capacity(body.len() / 2);
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            if bytes[i..].starts_with(b"<!--") {
                if let Some(end) = body[i + 4..].find("-->") {
                    i = i + 4 + end + 3;
                    raw.push(' ');
                    continue;
                }
                break;
            }
            if bytes[i..].starts_with(b"<![CDATA[") {
                if let Some(end) = body[i + 9..].find("]]>") {
                    raw.push_str(&body[i + 9..i + 9 + end]);
                    i = i + 9 + end + 3;
                    continue;
                }
                break;
            }
            if bytes[i..].starts_with(b"<?") {
                if let Some(end) = body[i + 2..].find("?>") {
                    i = i + 2 + end + 2;
                    raw.push(' ');
                    continue;
                }
                break;
            }
            if bytes[i..].starts_with(b"<!") {
                if let Some(end) = body[i + 2..].find('>') {
                    i = i + 2 + end + 1;
                    raw.push(' ');
                    continue;
                }
                break;
            }
            let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
            let name_start = if is_close { i + 2 } else { i + 1 };
            let mut j = name_start;
            while j < bytes.len()
                && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
            {
                j += 1;
            }
            let name = &body[name_start..j];
            if let Some(end_idx) = find_tag_end(body, j) {
                let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
                raw.push(' ');
                if !is_close && !self_close && name.eq_ignore_ascii_case("head") {
                    i = skip_head_element(body, end_idx + 1).unwrap_or(bytes.len());
                } else if !is_close
                    && !self_close
                    && (name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style"))
                {
                    let lower = name.to_ascii_lowercase();
                    i = skip_raw_element(body, end_idx + 1, &lower).unwrap_or(bytes.len());
                } else {
                    i = end_idx + 1;
                }
                continue;
            }
            break;
        }
        let ch = body[i..].chars().next().unwrap();
        raw.push(ch);
        i += ch.len_utf8();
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

fn find_body_title_violation(body: &str) -> Option<&'static str> {
    let bytes = body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = body[i..].find('<') else { break };
        i += rel;
        if bytes[i..].starts_with(b"<!--") {
            let Some(end) = body[i + 4..].find("-->") else { break };
            i = i + 4 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<![CDATA[") {
            let Some(end) = body[i + 9..].find("]]>") else { break };
            i = i + 9 + end + 3;
            continue;
        }
        if bytes[i..].starts_with(b"<?") {
            let Some(end) = body[i + 2..].find("?>") else { break };
            i = i + 2 + end + 2;
            continue;
        }
        if bytes[i..].starts_with(b"<!") {
            let Some(end) = body[i + 2..].find('>') else { break };
            i = i + 2 + end + 1;
            continue;
        }
        let is_close = i + 1 < bytes.len() && bytes[i + 1] == b'/';
        let name_start = if is_close { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b':' | b'.' | b'-'))
        {
            j += 1;
        }
        if j == name_start {
            i += 1;
            continue;
        }
        let name = &body[name_start..j];
        let Some(end_idx) = find_tag_end(body, j) else { break };
        let self_close = !is_close && end_idx > name_start && bytes[end_idx - 1] == b'/';
        let tag = &body[i..=end_idx];
        if !is_close {
            if !self_close && name.eq_ignore_ascii_case("head") {
                i = skip_head_element(body, end_idx + 1).unwrap_or(bytes.len());
                continue;
            }
            if !self_close
                && (name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style"))
            {
                let lower = name.to_ascii_lowercase();
                i = skip_raw_element(body, end_idx + 1, &lower).unwrap_or(bytes.len());
                continue;
            }
            if name.eq_ignore_ascii_case("h1") {
                return Some("<h1>");
            }
            if has_class_token(tag, "author") {
                return Some("class=\"author\"");
            }
        }
        i = end_idx + 1;
    }
    None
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
    if has_error_node(s, true) {
        return Err(format!("{label}: output contains an error node"));
    }
    if article.include_title == Some(false) && !article.source.is_empty() {
        for macro_name in ["\\title", "\\author", "\\maketitle"] {
            if article.source.contains(macro_name) {
                return Err(format!(
                    "{label}: --no-title requested but LaTeX source still contains {macro_name}"
                ));
            }
        }
    }
    let (opens, closes, blocks) = count_math_tags(s);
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
    let body = find_body_slice(s);
    let text = strip_tags_and_decode(s);
    if let Some(include_title) = article.include_title {
        if include_title {
            if !article.title.is_empty() && !text.contains(article.title.as_str()) {
                return Err(format!(
                    "{label}: document title missing from body: {:?}",
                    article.title
                ));
            }
            if !article.author.is_empty() && !text.contains(article.author.as_str()) {
                return Err(format!(
                    "{label}: document author missing from body: {:?}",
                    article.author
                ));
            }
        } else {
            if !article.title.is_empty() && text.contains(article.title.as_str()) {
                return Err(format!(
                    "{label}: --no-title requested but title appears in body: {:?}",
                    article.title
                ));
            }
            if !article.author.is_empty() && text.contains(article.author.as_str()) {
                return Err(format!(
                    "{label}: --no-title requested but author appears in body: {:?}",
                    article.author
                ));
            }
            if let Some(found) = find_body_title_violation(body) {
                return Err(format!(
                    "{label}: --no-title requested but body contains {found}"
                ));
            }
        }
    }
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

        let empty_mrow = b"<math><mrow></mrow></math>";
        assert!(validate_math_output(empty_mrow, "x^2", false, "blood", false).is_err());

        let wrong_ann = br#"<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>z</mi><annotation encoding="application/x-tex"></annotation></semantics></math>"#;
        assert!(validate_math_output(wrong_ann, "\\frac{a}{b}", false, "blood", true).is_err());

        let multi_root = br#"<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math><math><mi>y</mi></math>"#;
        assert!(validate_math_output(multi_root, "x", false, "blood", true).is_err());

        let fake_display = br#"<math data-note=' display="block"'><mi>x</mi></math>"#;
        assert!(validate_math_output(fake_display, "x", true, "math-core", false).is_err());

        let quoted_gt = br#"<math title="a>b" display="block"><mi>x</mi></math>"#;
        validate_math_output(quoted_gt, "x", true, "math-core", false).expect("quoted gt valid");

        let wrong_mode = b"<math><msup><mi>x</mi><mn>2</mn></msup></math>";
        assert!(validate_math_output(wrong_mode, "x^2", true, "math-core", false).is_err());
    }

    #[test]
    fn handles_quoted_gt_and_cdata() {
        let xml = r#"<math data-x="a>b"><mtext><![CDATA[a>b]]></mtext></math>"#;
        assert_balanced_tags(xml, "test", false).expect("balanced");
    }

    #[test]
    fn validates_document_structure_and_ignores_head_and_comments() {
        let article = Article {
            name: "tiny".into(),
            sections: 1,
            subsections: 0,
            paragraphs: 1,
            inline: 1,
            display: 1,
            equations: 2,
            include_title: Some(true),
            title: "My Paper".into(),
            author: "Author Name".into(),
            titles: vec!["Preliminaries 1".into()],
            leads: vec!["Recall that the operator".into()],
            source: String::new(),
        };
        let html = br#"<!DOCTYPE html><html><head><meta charset="utf-8"><title>T</title></head><body><article><h1>My Paper</h1><p class="author">Author Name</p><h2>Preliminaries 1</h2><p>Recall that the operator <math><mi>x</mi></math>.</p><!-- <math display="block"><mi>ignored</mi></math> --><div class="display"><math display="block"><msup><mi>x</mi><mn>2</mn></msup></math></div></article></body></html>"#;
        validate_document_output(html, &article, "blood", true).expect("valid doc");

        // Head-only title must not satisfy body section title check.
        let head_only = br#"<!DOCTYPE html><html><head><title>Preliminaries 1</title></head><body><h1>My Paper</h1><p class="author">Author Name</p><p>Recall that the operator <math><mi>x</mi></math>.</p><math display="block"><msup><mi>x</mi><mn>2</mn></msup></math></body></html>"#;
        assert!(validate_document_output(head_only, &article, "blood", true).is_err());

        // Missing block attribute should fail under strict_blocks=true.
        let bad_block = br#"<!DOCTYPE html><html><body><h1>My Paper</h1><p class="author">Author Name</p><h2>Preliminaries 1</h2><p>Recall that the operator <math><mi>x</mi></math>.</p><math><msup><mi>x</mi><mn>2</mn></msup></math></body></html>"#;
        assert!(validate_document_output(bad_block, &article, "blood", true).is_err());
        validate_document_output(bad_block, &article, "blood", false).expect("lenient ok");
    }

    #[test]
    fn no_utf8_panic_and_rejects_unclosed_raw_and_edge_cases() {
        // E2E-04: multi-byte UTF-8 immediately after </ inside <script>/<style> must never panic.
        let utf8_script = "<html><head><style>/* </é */</style><script>const s = '</😀';</script></head><body><p>ok</p></body></html>";
        assert_balanced_tags(utf8_script, "utf8-raw", true).expect("balanced utf8 raw");

        // Unclosed <script> / <style> must fail balance check.
        assert!(assert_balanced_tags("<html><body><script>alert(1)</body></html>", "unclosed", true).is_err());
        assert!(assert_balanced_tags("<html><head><style>body{}</head><body></body></html>", "unclosed", true).is_err());

        // Self-closing <script/> must not swallow subsequent <math>.
        let self_close_script = "<html><body><script/><math><mi>x</mi></math></body></html>";
        assert_eq!(count_math_tags(self_close_script), (1, 1, 0));

        // Nested <script> containing "</head>" inside <head> must not close <head> early.
        let head_script = r#"<html><head><script>const s = "</head><math><mi>fake</mi></math>";</script></head><body><math><mi>real</mi></math></body></html>"#;
        assert_eq!(count_math_tags(head_script), (1, 1, 0));

        // PI with apostrophe or fake content must not break MathML validation.
        let pi_fake = br#"<math><?pi <mi>a</mi>?> </math>"#;
        assert!(validate_math_output(pi_fake, "a", false, "math-core", false).is_err());

        // Fake <annotation> in comment/attribute and annotation-xml must be ignored; single quotes & </annotation > accepted.
        let ann_edge = br#"<math xmlns="http://www.w3.org/1998/Math/MathML" data-a="<annotation encoding='bad'>x</annotation>"><semantics><mi>x</mi><!-- <annotation encoding="bad">y</annotation> --><annotation-xml encoding="MathML-Presentation"><mi>x</mi></annotation-xml><annotation data-encoding="wrong" encoding='application/x-tex'>x</annotation ></semantics></math>"#;
        validate_math_output(ann_edge, "x", false, "blood", true).expect("valid annotation edge");

        // --no-title checks must fire even when title/author strings are empty, and must inspect single-quoted class='author' & article.source.
        let no_title_art = Article {
            name: "nt".into(),
            sections: 1,
            subsections: 0,
            paragraphs: 0,
            inline: 0,
            display: 0,
            equations: 0,
            include_title: Some(false),
            title: String::new(),
            author: String::new(),
            titles: vec!["Sec".into()],
            leads: vec![],
            source: String::new(),
        };
        let with_h1 = br#"<!DOCTYPE html><html><body><h1>Oops</h1><h2>Sec</h2></body></html>"#;
        assert!(validate_document_output(with_h1, &no_title_art, "blood", true).is_err());
        let with_single_author = br#"<!DOCTYPE html><html><body><p class='author'>A</p><h2>Sec</h2></body></html>"#;
        assert!(validate_document_output(with_single_author, &no_title_art, "blood", true).is_err());
        let clean_no_title = br#"<!DOCTYPE html><html><body><!-- <h1>ok</h1> --><h10>ok</h10><h2>Sec</h2></body></html>"#;
        validate_document_output(clean_no_title, &no_title_art, "blood", true).expect("clean no-title");
    }
}
