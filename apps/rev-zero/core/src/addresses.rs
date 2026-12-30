//! Addresses that stand in the words of an answer without a sign of their own: `https://…`, `www.…` and mail.
//!
//! GitHub's Markdown makes links of them, so models leave the signs out. Nothing here decides: where such an address ends is
//! in `protocol/bubbles.rs`.

use crate::protocol::address_length;
use std::ops::Range;

/// The first address in the words from `start` on, and where it leads.
pub(crate) fn next_address(words: &str, start: usize) -> Option<(Range<usize>, String)> {
    let bytes = words.as_bytes();
    (start..bytes.len()).find_map(|place| {
        let range = match bytes[place] {
            b'w' | b'W' => named(words, start, place),
            b':' => with_scheme(words, start, place),
            b'@' => mail(words, start, place),
            _ => None,
        }?;
        let address = &words[range.clone()];
        let link = match bytes[place] {
            b':' => address.to_string(),
            b'@' => format!("mailto:{address}"),
            _ => format!("http://{address}"),
        };
        Some((range, link))
    })
}

/// `www.example.com`, at the beginning of a word.
fn named(words: &str, start: usize, place: usize) -> Option<Range<usize>> {
    let before = words[start..place].chars().next_back();
    let begins = before.is_none_or(|letter| letter.is_whitespace() || "*_~(".contains(letter));
    let is_named = words.as_bytes()[place..].get(..4).is_some_and(|name| name.eq_ignore_ascii_case(b"www."));
    let range = ended(words, place);
    (begins && is_named && has_host(&words[place..], true) && range.len() > 4).then_some(range)
}

fn with_scheme(words: &str, start: usize, place: usize) -> Option<Range<usize>> {
    let host = words[place..].strip_prefix("://")?;
    let letters = words.as_bytes()[start..place].iter().rev().take_while(|letter| letter.is_ascii_alphabetic()).count();
    let is_known = ["http", "https", "ftp"].iter().any(|scheme| scheme.eq_ignore_ascii_case(&words[place - letters..place]));
    let range = ended(words, place - letters);
    (is_known && has_host(host, false) && range.end > place + 3).then_some(range)
}

/// A host is letters in parts, and the last two have no `_`.
fn has_host(words: &str, needs_dot: bool) -> bool {
    let host = &words[..words.find(|letter: char| !(letter.is_alphanumeric() || "-_.".contains(letter))).unwrap_or(words.len())];
    let parts: Vec<&str> = host.split('.').collect();
    host.starts_with(char::is_alphanumeric) && (!needs_dot || parts.len() > 1) && parts.iter().rev().take(2).all(|part| !part.contains('_'))
}

fn mail(words: &str, start: usize, place: usize) -> Option<Range<usize>> {
    let bytes = words.as_bytes();
    let name = bytes[start..place].iter().rev().take_while(|letter| letter.is_ascii_alphanumeric() || b".+-_".contains(letter)).count();
    let host = bytes[place + 1..].iter().take_while(|letter| letter.is_ascii_alphanumeric() || b".-_".contains(letter)).count();
    let end = place + 1 + address_length(&bytes[place + 1..place + 1 + host]);
    let host = &words[place + 1..end];
    let is_host = host.contains('.') && !host.contains("..") && !host.starts_with('.') && host.ends_with(|letter: char| letter.is_ascii_alphabetic());
    (name > 0 && is_host).then_some(place - name..end)
}

/// Up to a space or `<`, without the mark that ends the sentence.
fn ended(words: &str, from: usize) -> Range<usize> {
    let rest = &words[from..];
    let end = rest.find(|letter: char| letter.is_whitespace() || letter == '<').unwrap_or(rest.len());
    from..from + address_length(&rest.as_bytes()[..end])
}
