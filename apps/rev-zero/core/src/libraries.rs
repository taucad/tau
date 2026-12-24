//! OpenSCAD libraries that come with the app, from `libraries/`.
//!
//! They are part of the binary, so the system can drop their pages and read them back at will, and
//! they count for nothing against the app's memory. `build.rs` lists them, and puts them in
//! `kernel::BUILD`: geometry kept from an earlier version of a library is never used again.

use std::fmt::Write as _;

/// Text files by path, `BOSL2/std.scad`, in order.
static FILES: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/libraries.rs"));

/// The folder the libraries seem to be in. A project's path is never looked up under this name.
const FOLDER: &str = "<libraries>/";
/// The most entries a search lists, and the most bytes of one entry.
const LISTED: usize = 30;
const LONGEST: usize = 8_000;

fn text(path: &str) -> Option<&'static str> {
    FILES.binary_search_by_key(&path, |(name, _)| name).ok().map(|at| FILES[at].1)
}

/// Whether a path is inside a library. Such a file sees only libraries, never the project.
pub(crate) fn owns(path: &str) -> bool {
    path.starts_with(FOLDER)
}

/// Find the library file that `path` ends in, with its full path.
///
/// The ending, because the evaluator puts the asking file's folder in front of a nested `use`, and
/// `use <BOSL2/std.scad>` in `parts/lid.scad` arrives as `parts/BOSL2/std.scad`.
pub(crate) fn find(path: &str) -> Option<(String, &'static str)> {
    let path = path.strip_prefix(FOLDER).unwrap_or(path);
    let folders = path.match_indices('/').map(|(at, _)| at + 1);
    std::iter::once(0)
        .chain(folders)
        .find_map(|start| Some((format!("{FOLDER}{}", &path[start..]), text(&path[start..])?)))
}

/// One documented module, function or constant.
struct Entry {
    file: &'static str,
    kind: &'static str,
    names: &'static str,
    /// The comment, from its heading to its first example.
    text: &'static str,
}

impl Entry {
    fn names(&self) -> impl Iterator<Item = &'static str> {
        self.names.split(',').map(|name| name.trim().trim_end_matches("()"))
    }

    fn synopsis(&self) -> &'static str {
        self.text.lines().find_map(|line| line.strip_prefix("// Synopsis:")).unwrap_or_default().trim()
    }
}

/// Everything that BOSL2's comments document. They follow one layout:
/// <https://github.com/BelfrySCAD/BOSL2/blob/master/WRITING_DOCS.md>.
fn entries() -> impl Iterator<Item = Entry> {
    FILES.iter().filter(|(file, _)| file.ends_with(".scad")).flat_map(|(file, text)| {
        text.match_indices("\n// ").filter_map(move |(at, _)| {
            let text = &text[at + 1..];
            let (kind, names) = text.lines().next()?.strip_prefix("// ")?.split_once(':')?;
            if !matches!(kind, "Module" | "Modules" | "Function" | "Functions" | "Function&Module" | "Constant") {
                return None;
            }
            let end = text
                .match_indices('\n')
                .map(|(at, _)| at + 1)
                .find(|at| !text[*at..].starts_with("//") || text[*at..].starts_with("// Example"))
                .unwrap_or(text.len());
            Some(Entry { file, kind, names, text: &text[..end] })
        })
    })
}

/// What the libraries say about a module or function, or a list of those that fit the words.
#[uniffi::export]
pub fn library_reference(query: String) -> String {
    let query = query.trim().trim_end_matches("()").to_lowercase();
    let words: Vec<&str> = query.split_whitespace().collect();
    if words.is_empty() {
        return "Name a module or function, or say in a word or two what it should make.".to_owned();
    }
    let mut out = String::new();
    // Writing to a string cannot fail.
    for entry in entries().filter(|entry| entry.names().any(|name| name.to_lowercase() == query)) {
        let mut end = entry.text.len().min(LONGEST);
        while !entry.text.is_char_boundary(end) {
            end -= 1;
        }
        let _ = writeln!(out, "In {}:\n{}", entry.file, &entry.text[..end]);
    }
    if !out.is_empty() {
        return out;
    }
    let mut found: Vec<Entry> = entries()
        .filter(|entry| {
            let about = format!("{} {}", entry.names, entry.synopsis()).to_lowercase();
            words.iter().all(|word| about.contains(word))
        })
        .collect();
    // Modules first: they make shapes.
    found.sort_by_key(|entry| !entry.kind.contains("Module"));
    for entry in found.iter().take(LISTED) {
        let _ = writeln!(out, "{} ({}, {}): {}", entry.names.trim(), entry.kind, entry.file, entry.synopsis());
    }
    if found.len() > LISTED {
        let _ = writeln!(out, "and {} more; use another word to narrow it.", found.len() - LISTED);
    }
    if out.is_empty() { "Nothing in the libraries fits those words. Try one simpler word.".to_owned() } else { out }
}
