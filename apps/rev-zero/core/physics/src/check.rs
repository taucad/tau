//! Reads a world's text before MuJoCo does, and refuses what would read the disk, fill the memory or never end.

use crate::{Mjcf, Refusal};

const TEXT: usize = 64 << 20;
/// What one part may be made of, with every repetition of it.
const PIECES: f64 = 200_000.0;
const ROUNDS: f64 = 10_000.0;
/// The parts that may name a file.
const FILED: [&str; 5] = ["mesh", "flexcomp", "hfield", "texture", "skin"];

pub fn check(world: &Mjcf) -> Result<(), Refusal> {
    let refuse = |why: String| Err(Refusal(why));
    if world.text.len() + world.files.iter().map(|(_, bytes)| bytes.len()).sum::<usize>() > TEXT {
        return refuse("It is too large to try".to_owned());
    }
    if world.text.contains('\0') || world.files.iter().any(|(name, _)| name.contains('\0') || name.is_empty()) {
        return refuse("It has a name or a text that cannot be read".to_owned());
    }
    let (mut most, mut repeats) = (1.0_f64, 1.0_f64);
    let mut rest = world.text.as_str();
    while let Some(start) = rest.find('<') {
        rest = &rest[start + 1..];
        if let Some(comment) = rest.strip_prefix("!--") {
            rest = comment.find("-->").map_or("", |end| &comment[end + 3..]);
            continue;
        }
        if rest.starts_with('!') {
            return refuse("It has a part that is not allowed".to_owned());
        }
        let (tag, fields, after) = tag(rest)?;
        rest = after;
        if matches!(tag, "include" | "plugin" | "extension") {
            return refuse(format!("“{tag}” is not allowed"));
        }
        for (name, value) in fields {
            if name.starts_with("file") {
                if !FILED.contains(&tag) || !world.files.iter().any(|(given, _)| given == value) {
                    return refuse(format!("The file “{value}” is missing"));
                }
            } else if name.ends_with("dir") && matches!(tag, "compiler") {
                return refuse("It names a folder".to_owned());
            } else if name.ends_with("count") {
                let count = value.split_ascii_whitespace().map(number).product::<f64>().max(1.0);
                if tag == "replicate" { repeats *= count } else { most = most.max(count) }
            } else if matches!(name, "nrow" | "ncol") || (tag == "texture" && matches!(name, "width" | "height")) {
                // Two of them make an area.
                most = most.max(number(value) * number(value) / 16.0);
            } else if name.ends_with("iterations") || name.starts_with("nuser") || name == "nkey" {
                if number(value) > ROUNDS {
                    return refuse(format!("“{name}” is too large"));
                }
            }
        }
        if most * repeats > PIECES {
            return refuse("It has too many pieces to try".to_owned());
        }
    }
    Ok(())
}

/// What is not a number counts as too large.
fn number(text: &str) -> f64 {
    text.trim().parse::<f64>().map_or(f64::INFINITY, |value| if value.is_nan() { f64::INFINITY } else { value.abs() })
}

type Tag<'a> = (&'a str, Vec<(&'a str, &'a str)>, &'a str);

/// The name of a tag, what it says, and the text after it. `text` begins behind the `<`.
fn tag(text: &str) -> Result<Tag<'_>, Refusal> {
    let broken = || Refusal("It ends in the middle of a part".to_owned());
    let end = text.find(|c: char| c.is_ascii_whitespace() || matches!(c, '>' | '/') && !text.starts_with(c)).ok_or_else(broken)?;
    let (name, mut rest) = text.split_at(end);
    let mut fields = Vec::new();
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '?'));
        if let Some(after) = rest.strip_prefix('>') {
            return Ok((name, fields, after));
        }
        let equals = rest.find(['=', '>']).ok_or_else(broken)?;
        let field = rest[..equals].trim_end();
        let value = rest[equals..].strip_prefix('=').ok_or_else(broken)?.trim_start();
        let quote = value.chars().next().filter(|c| matches!(c, '"' | '\'')).ok_or_else(broken)?;
        let inside = &value[1..];
        let close = inside.find(quote).ok_or_else(broken)?;
        fields.push((field, &inside[..close]));
        rest = &inside[close + 1..];
    }
}
