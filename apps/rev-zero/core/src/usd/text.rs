//! Finds a prim in the text of a USD layer, to put one in or take one out and leave every other letter as somebody wrote it,
//! comments too. USD's own writer keeps no comment and lays the whole file out anew.
//!
//! Nothing here decides: it finds the braces. Whoever changes a text with it reads the new one with USD's own reader and holds it
//! against the old one, so a text that this took wrongly changes nothing.

/// Where a prim stands in the text.
#[derive(Debug)]
struct Block {
    path: String,
    /// Its `def`, its `over` or its `class`.
    start: usize,
    /// The brace that ends it.
    end: usize,
}

/// The byte after what begins at `from` and goes on to `mark`. The end of the text when it does not come.
fn after(text: &str, from: usize, mark: &str, has_escapes: bool) -> usize {
    let bytes = text.as_bytes();
    let mut at = from;
    while at < bytes.len() {
        if has_escapes && bytes[at] == b'\\' {
            at += 2;
        } else if bytes[at..].starts_with(mark.as_bytes()) {
            return at + mark.len();
        } else {
            at += 1;
        }
    }
    bytes.len()
}

/// Every prim whose place in the text says its path. One inside a variant is not among them.
fn blocks(text: &str) -> Vec<Block> {
    let bytes = text.as_bytes();
    let (mut found, mut open): (Vec<Block>, Vec<Option<Block>>) = (Vec::new(), Vec::new());
    // The prim whose brace comes next: where its first word is, and its name.
    let (mut next, mut round): (Option<(usize, Option<&str>)>, usize) = (None, 0);
    let mut at = 0;
    while at < bytes.len() {
        let rest = &bytes[at..];
        let quote = ["\"\"\"", "'''", "\"", "'"].into_iter().find(|quote| rest.starts_with(quote.as_bytes()));
        if let Some(quote) = quote {
            let end = after(text, at + quote.len(), quote, true);
            if let Some((_, name @ None)) = &mut next
                && round == 0
            {
                *name = text.get(at + quote.len()..end - quote.len());
            }
            at = end;
            continue;
        }
        at = match bytes[at] {
            b'#' => after(text, at, "\n", false),
            b'/' if rest.starts_with(b"//") => after(text, at, "\n", false),
            b'/' if rest.starts_with(b"/*") => after(text, at + 2, "*/", false),
            b'@' if rest.starts_with(b"@@@") => after(text, at + 3, "@@@", false),
            b'@' => after(text, at + 1, "@", false),
            b'<' => after(text, at + 1, ">", false),
            b'(' => {
                round += 1;
                at + 1
            }
            b')' => {
                round = round.saturating_sub(1);
                at + 1
            }
            b'{' => {
                let above = open.last().map(Option::as_ref);
                let below = match (next.take_if(|_| round == 0), above) {
                    (Some((start, Some(name))), None) => Some((start, format!("/{name}"))),
                    (Some((start, Some(name))), Some(Some(above))) => Some((start, format!("{}/{name}", above.path))),
                    _ => None,
                };
                open.push(below.map(|(start, path)| Block { path, start, end: start }));
                at + 1
            }
            b'}' => {
                found.extend(open.pop().flatten().map(|block| Block { end: at, ..block }));
                at + 1
            }
            letter if letter.is_ascii_alphanumeric() || letter == b'_' => {
                let long = rest.iter().take_while(|letter| letter.is_ascii_alphanumeric() || b"_:.".contains(letter)).count();
                if round == 0 && [b"def".as_slice(), b"over", b"class"].contains(&&rest[..long]) {
                    next = Some((at, None));
                }
                at + long
            }
            _ => at + 1,
        };
    }
    found
}

/// Where the line of a place begins, when nothing but blanks is before it there.
fn indented(text: &str, at: usize) -> Option<usize> {
    let line = text[..at].rfind('\n').map_or(0, |end| end + 1);
    text[line..at].chars().all(|letter| letter == ' ' || letter == '\t').then_some(line)
}

/// Whether the text itself has the prim, outside of any variant.
pub(crate) fn has(text: &str, path: &str) -> bool {
    blocks(text).iter().any(|block| block.path == path)
}

/// The text with a prim, given as its lines, put in as the last one below `path`. `None` when the text does not have that.
pub(crate) fn with(text: &str, path: &str, lines: &str) -> Option<String> {
    let block = blocks(text).into_iter().find(|block| block.path == path)?;
    let blanks = |at: usize| indented(text, at).map(|line| &text[line..at]);
    let edge = blanks(block.start).unwrap_or_default();
    let before = text[..block.end].trim_end();
    let mut out = before.to_owned();
    out.push_str(if before.ends_with('{') { "\n" } else { "\n\n" });
    for line in lines.lines() {
        if !line.is_empty() {
            out.push_str(edge);
            out.push_str("    ");
            out.push_str(line);
        }
        out.push('\n');
    }
    out.push_str(blanks(block.end).unwrap_or(edge));
    out.push_str(&text[block.end..]);
    Some(out)
}

/// The text without a prim and all that is below it, and without the empty line over it. A comment stays, since it may be about
/// more. `None` when the text does not have the prim.
pub(crate) fn without(text: &str, path: &str) -> Option<String> {
    let block = blocks(text).into_iter().find(|block| block.path == path)?;
    let (mut from, mut to) = (block.start, block.end + 1);
    let left = text[to..].find('\n').map_or(text.len(), |end| to + end + 1);
    if let Some(line) = indented(text, from).filter(|_| text[to..left].trim().is_empty()) {
        (from, to) = (line, left);
        let above = text[..from].trim_end_matches([' ', '\t', '\r', '\n']);
        // The line that is above ends where it did.
        if text[above.len()..from].matches('\n').count() > 1 {
            from = above.len() + text[above.len()..from].find('\n').map_or(0, |end| end + 1);
        }
    }
    Some(format!("{}{}", &text[..from], &text[to..]))
}
