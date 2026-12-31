//! Git's lines on the network: four hex digits of length, then the content.

use bytes::{BufMut, Bytes, BytesMut};

/// The most content one line of band 1 to 3 carries, and what is left of the older, shorter form.
const LONG: usize = 65_515;
const SHORT: usize = 995;

/// `0000`, which ends a part of the conversation.
pub const FLUSH: &[u8] = b"0000";

pub fn line(out: &mut BytesMut, content: &[u8]) {
    out.reserve(content.len() + 4);
    out.put_slice(format!("{:04x}", content.len() + 4).as_bytes());
    out.put_slice(content);
}

pub enum Line<'a> {
    Flush,
    Text(&'a [u8]),
}

/// Reads lines from a request that is here as a whole.
pub struct Lines<'a> {
    pub rest: &'a [u8],
}

impl<'a> Iterator for Lines<'a> {
    type Item = Result<Line<'a>, &'static str>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            return None;
        }
        let length = self
            .rest
            .get(..4)
            .filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| usize::from_str_radix(digits, 16).ok());
        let line = match length {
            Some(0) => {
                self.rest = &self.rest[4..];
                return Some(Ok(Line::Flush));
            }
            Some(length) if length >= 4 => self.rest.get(4..length),
            _ => None,
        };
        let Some(line) = line else {
            self.rest = &[];
            return Some(Err("bad line length character"));
        };
        self.rest = &self.rest[line.len() + 4..];
        Some(Ok(Line::Text(line)))
    }
}

/// A line without the newline that may end it.
pub fn trim(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\n").unwrap_or(line)
}

/// How the answer shares one stream between content and messages.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Bands {
    /// It does not: content only.
    None,
    Short,
    Long,
}

impl Bands {
    pub fn asked(words: &[&str]) -> Self {
        if words.contains(&"side-band-64k") {
            Self::Long
        } else if words.contains(&"side-band") {
            Self::Short
        } else {
            Self::None
        }
    }

    /// Content of band 1, or a message on 2, or a failure on 3. The content itself is not copied.
    pub fn wrap(self, band: u8, content: &Bytes, mut send: impl FnMut(Bytes)) {
        let most = match self {
            Self::None if band == 1 => return send(content.clone()),
            Self::None => return,
            Self::Short => SHORT,
            Self::Long => LONG,
        };
        let mut rest = content.clone();
        while !rest.is_empty() {
            let part = rest.split_to(rest.len().min(most));
            let mut head = BytesMut::with_capacity(5);
            head.put_slice(format!("{:04x}", part.len() + 5).as_bytes());
            head.put_u8(band);
            send(head.freeze());
            send(part);
        }
    }
}
