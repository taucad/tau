//! Packets as text, the form that goes into a version and onto a clipboard.

use crate::Problem;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Label {
    PublicKey,
    Signature,
}

impl Label {
    fn text(self) -> &'static str {
        match self {
            Label::PublicKey => "PGP PUBLIC KEY BLOCK",
            Label::Signature => "PGP SIGNATURE",
        }
    }
}

const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// With `checksum`, the line that old tools expect. RFC 9580 asks to leave it out for version 6.
pub fn write(label: Label, bytes: &[u8], checksum: bool) -> String {
    let mut out = format!("-----BEGIN {}-----\n\n", label.text());
    for line in bytes.chunks(48) {
        encode(&mut out, line);
        out.push('\n');
    }
    if checksum {
        out.push('=');
        encode(&mut out, &crc24(bytes).to_be_bytes()[1..]);
        out.push('\n');
    }
    out + "-----END " + label.text() + "-----\n"
}

/// The bytes inside. A checksum is passed over: the signature itself notices more.
pub fn read(label: Label, text: &str) -> Result<Vec<u8>, Problem> {
    let mut lines = text.trim().lines().map(str::trim_end);
    if lines.next() != Some(&format!("-----BEGIN {}-----", label.text())) {
        return Err(Problem::NotOurs);
    }
    // Lines such as `Version: …`, up to an empty one.
    if !lines.by_ref().any(str::is_empty) {
        return Err(Problem::Damaged);
    }
    let mut letters = Vec::with_capacity(text.len());
    let end = format!("-----END {}-----", label.text());
    let mut checked = false;
    for line in lines.by_ref() {
        if line == end {
            return if lines.next().is_none() {
                decode(&letters)
            } else {
                Err(Problem::Damaged)
            };
        }
        if checked {
            return Err(Problem::Damaged);
        }
        if line.starts_with('=') && line.len() == 5 {
            checked = true;
        } else {
            letters.extend_from_slice(line.as_bytes());
        }
    }
    Err(Problem::Damaged)
}

fn encode(out: &mut String, bytes: &[u8]) {
    for group in bytes.chunks(3) {
        let whole = group.iter().fold(0u32, |sum, byte| sum << 8 | u32::from(*byte)) << (8 * (3 - group.len()));
        for place in 0..4 {
            out.push(if place <= group.len() {
                LETTERS[(whole >> (18 - 6 * place)) as usize & 63] as char
            } else {
                '='
            });
        }
    }
}

fn decode(letters: &[u8]) -> Result<Vec<u8>, Problem> {
    let mut out = Vec::with_capacity(letters.len() / 4 * 3);
    let (groups, rest) = letters.as_chunks::<4>();
    if !rest.is_empty() {
        return Err(Problem::Damaged);
    }
    for (index, group) in groups.iter().enumerate() {
        let padding = group.iter().rev().take_while(|letter| **letter == b'=').count();
        if padding > 2 || (padding > 0 && index + 1 != groups.len()) {
            return Err(Problem::Damaged);
        }
        let mut whole = 0u32;
        for letter in &group[..4 - padding] {
            whole = whole << 6 | u32::from(value(*letter).ok_or(Problem::Damaged)?);
        }
        whole <<= 6 * padding;
        let bytes = whole.to_be_bytes();
        // Bits that no byte takes must be nothing, so that each content has one text.
        if bytes[4 - padding..].iter().any(|byte| *byte != 0) {
            return Err(Problem::Damaged);
        }
        out.extend_from_slice(&bytes[1..4 - padding]);
    }
    Ok(out)
}

fn value(letter: u8) -> Option<u8> {
    Some(match letter {
        b'A'..=b'Z' => letter - b'A',
        b'a'..=b'z' => letter - b'a' + 26,
        b'0'..=b'9' => letter - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return None,
    })
}

fn crc24(bytes: &[u8]) -> u32 {
    let mut sum = 0xB7_04CE;
    for byte in bytes {
        sum ^= u32::from(*byte) << 16;
        for _ in 0..8 {
            sum <<= 1;
            if sum & 0x100_0000 != 0 {
                sum ^= 0x186_4CFB;
            }
        }
    }
    sum & 0xFF_FFFF
}
