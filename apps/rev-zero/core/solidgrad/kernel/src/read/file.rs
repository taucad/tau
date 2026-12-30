//! The records of a STEP file (ISO 10303-21).

use super::{fail, ReadResult};
use std::collections::{HashMap, HashSet};

/// A value in a record.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Ref(u64),
    Number(f64),
    Text(String),
    /// A name between dots, such as `.T.`.
    Word(String),
    List(Vec<Value>),
    /// A value with its type, such as `LENGTH_MEASURE(1.)`.
    Typed(String, Vec<Value>),
    /// `$` or `*`.
    Nothing,
}

/// One entity. Most have one record, and some have a record for each of their types.
#[derive(Clone, Debug)]
pub struct Entity {
    pub id: u64,
    pub records: Vec<(String, Vec<Value>)>,
}

/// The entities of a file, read one by one when they are asked for.
pub struct File<'a> {
    text: &'a str,
    at: HashMap<u64, (usize, usize)>,
    /// All entities in the order of the file.
    pub order: Vec<u64>,
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    /// Skip blanks and comments.
    fn next(&mut self) -> Option<u8> {
        loop {
            let c = *self.text.get(self.at)?;
            if c.is_ascii_whitespace() {
                self.at += 1;
            } else if self.text[self.at..].starts_with(b"/*") {
                self.skip_comment();
            } else {
                return Some(c);
            }
        }
    }

    fn skip_comment(&mut self) {
        let rest = &self.text[self.at + 2..];
        let end = rest.windows(2).position(|w| w == b"*/");
        self.at = end.map_or(self.text.len(), |n| self.at + n + 4);
    }

    fn take(&mut self, c: u8) -> bool {
        let here = self.next() == Some(c);
        self.at += here as usize;
        here
    }

    fn while_(&mut self, keep: impl Fn(u8) -> bool) -> String {
        let from = self.at;
        while self.text.get(self.at).is_some_and(|c| keep(*c)) {
            self.at += 1;
        }
        String::from_utf8_lossy(&self.text[from..self.at]).into_owned()
    }

    fn word(&mut self) -> String {
        let mut word = self.while_(|c| c.is_ascii_alphanumeric() || c == b'_');
        word.make_ascii_uppercase();
        word
    }

    /// The rest of a text. A quote inside it is doubled.
    fn quoted(&mut self) -> String {
        let mut out = String::new();
        loop {
            out += &self.while_(|c| c != b'\'');
            self.at += 1;
            if self.text.get(self.at) != Some(&b'\'') {
                return out;
            }
            out.push('\'');
            self.at += 1;
        }
    }

    /// The values up to a closing bracket.
    fn list(&mut self) -> Option<Vec<Value>> {
        let mut out = Vec::new();
        if self.take(b')') {
            return Some(out);
        }
        loop {
            out.push(self.value()?);
            if self.take(b')') {
                return Some(out);
            }
            if !self.take(b',') {
                return None;
            }
        }
    }

    fn value(&mut self) -> Option<Value> {
        let c = self.next()?;
        if c.is_ascii_alphabetic() {
            let name = self.word();
            return self
                .take(b'(')
                .then(|| self.list())?
                .map(|l| Value::Typed(name, l));
        }
        if c.is_ascii_digit() || matches!(c, b'-' | b'+' | b'.') {
            if c == b'.' && self.text.get(self.at + 1)?.is_ascii_alphabetic() {
                self.at += 1;
                let word = self.word();
                return self.take(b'.').then_some(Value::Word(word));
            }
            let digit = |c: u8| c.is_ascii_digit() || b"+-.eEdD".contains(&c);
            let number = self.while_(digit).replace(['d', 'D'], "E");
            return number.parse().ok().map(Value::Number);
        }
        self.at += 1;
        match c {
            b'#' => self
                .while_(|c| c.is_ascii_digit())
                .parse()
                .ok()
                .map(Value::Ref),
            b'\'' => Some(Value::Text(self.quoted())),
            b'(' => self.list().map(Value::List),
            b'$' | b'*' => Some(Value::Nothing),
            b'"' => {
                let bits = self.while_(|c| c != b'"');
                self.at += 1;
                Some(Value::Text(bits))
            }
            _ => None,
        }
    }

    fn records(&mut self) -> Option<Vec<(String, Vec<Value>)>> {
        let many = self.take(b'(');
        let mut out = Vec::new();
        loop {
            self.next()?;
            let name = self.word();
            if name.is_empty() || !self.take(b'(') {
                return None;
            }
            out.push((name, self.list()?));
            if !many || self.take(b')') {
                return Some(out);
            }
        }
    }
}

impl<'a> File<'a> {
    pub fn new(text: &'a str) -> ReadResult<Self> {
        let mut r = Reader {
            text: text.as_bytes(),
            at: 0,
        };
        let mut out = File {
            text,
            at: HashMap::new(),
            order: Vec::new(),
        };
        if r.next().is_none() || !text[r.at..].starts_with("ISO-10303-21") {
            return fail(None, "this is not a STEP file");
        }
        while let Some(c) = r.next() {
            let from = r.at;
            // The end of a statement, past any texts and comments in it.
            while let Some(c) = r.text.get(r.at) {
                match c {
                    b';' => break,
                    b'\'' => {
                        r.at += 1;
                        r.while_(|c| c != b'\'');
                        r.at += 1;
                    }
                    b'/' if r.text.get(r.at + 1) == Some(&b'*') => r.skip_comment(),
                    _ => r.at += 1,
                }
            }
            let end = r.at.min(r.text.len());
            r.at += 1;
            if c != b'#' {
                continue;
            }
            let Some(equals) = text[from..end].find('=') else {
                continue;
            };
            if let Ok(id) = text[from + 1..from + equals].trim().parse() {
                out.at.insert(id, (from + equals + 1, end));
                out.order.push(id);
            }
        }
        Ok(out)
    }

    pub fn get(&self, id: u64) -> ReadResult<Entity> {
        let Some(&(from, end)) = self.at.get(&id) else {
            return fail(
                Some(id),
                "the file refers to an entity that it does not have",
            );
        };
        let mut r = Reader {
            text: &self.text.as_bytes()[from..end],
            at: 0,
        };
        match r.records() {
            Some(records) => Ok(Entity { id, records }),
            None => fail(Some(id), "an entity cannot be read"),
        }
    }

    /// A file with these entities and all that they refer to.
    pub fn cut(&self, roots: impl Iterator<Item = u64>) -> String {
        let mut todo: Vec<u64> = roots.collect();
        let mut kept: HashSet<u64> = HashSet::new();
        while let Some(id) = todo.pop() {
            let Some(&(from, end)) = self.at.get(&id) else {
                continue;
            };
            if kept.insert(id) {
                // A number sign in a text at worst keeps too much.
                let parts = self.text[from..end].split('#').skip(1);
                let digits = |t: &str| t.bytes().take_while(u8::is_ascii_digit).count();
                todo.extend(parts.filter_map(|t| t[..digits(t)].parse::<u64>().ok()));
            }
        }
        let mut out = String::from("ISO-10303-21;\nDATA;\n");
        for id in self.order.iter().filter(|id| kept.contains(id)) {
            let (from, end) = self.at[id];
            out += &format!("#{id}={};\n", self.text[from..end].trim());
        }
        out + "ENDSEC;\nEND-ISO-10303-21;\n"
    }

    /// The type of an entity with one record, without reading the rest.
    pub fn kind(&self, id: u64) -> &str {
        let Some(&(from, end)) = self.at.get(&id) else {
            return "";
        };
        let text = self.text[from..end].trim_start();
        let end = text.find(|c: char| !c.is_ascii_alphanumeric() && c != '_');
        &text[..end.unwrap_or(text.len())]
    }
}

impl Entity {
    pub fn has(&self, name: &str) -> bool {
        self.records.iter().any(|r| r.0 == name)
    }

    /// The type that says what it is. Of several types that is the last one.
    pub fn name(&self) -> &str {
        &self.records[self.records.len() - 1].0
    }

    /// The values of one of its types. A single record also has those that its type
    /// inherits, before its own.
    pub fn part(&self, name: &str) -> ReadResult<&[Value]> {
        match self.records.iter().find(|r| r.0 == name) {
            Some(r) => Ok(&r.1),
            None => fail(Some(self.id), format!("an entity is not a {name}")),
        }
    }

    pub fn values(&self) -> &[Value] {
        &self.records[0].1
    }

    fn at(&self, i: usize) -> &Value {
        self.values().get(i).unwrap_or(&Value::Nothing)
    }

    pub fn link(&self, i: usize) -> ReadResult<u64> {
        self.at(i).link(self.id)
    }
    pub fn links(&self, i: usize) -> ReadResult<Vec<u64>> {
        self.at(i).links(self.id)
    }
    pub fn number(&self, i: usize) -> ReadResult<f64> {
        self.at(i).number(self.id)
    }
    /// A yes or no, written `.T.` or `.F.`.
    pub fn yes(&self, i: usize) -> bool {
        self.at(i).word() == "T"
    }
    pub fn text(&self, i: usize) -> String {
        match self.at(i) {
            Value::Text(t) => decoded(t),
            _ => String::new(),
        }
    }
}

impl Value {
    pub fn link(&self, of: u64) -> ReadResult<u64> {
        match self {
            Value::Ref(id) => Ok(*id),
            _ => fail(Some(of), "an entity lacks a reference"),
        }
    }
    pub fn list(&self, of: u64) -> ReadResult<&[Value]> {
        match self {
            Value::List(all) => Ok(all),
            _ => fail(Some(of), "an entity lacks a list"),
        }
    }
    pub fn links(&self, of: u64) -> ReadResult<Vec<u64>> {
        self.list(of)?.iter().map(|v| v.link(of)).collect()
    }
    pub fn number(&self, of: u64) -> ReadResult<f64> {
        match self {
            Value::Number(x) if x.is_finite() => Ok(*x),
            Value::Typed(_, x) if x.len() == 1 => x[0].number(of),
            _ => fail(Some(of), "an entity lacks a number"),
        }
    }
    pub fn numbers(&self, of: u64) -> ReadResult<Vec<f64>> {
        self.list(of)?.iter().map(|v| v.number(of)).collect()
    }
    pub fn word(&self) -> &str {
        match self {
            Value::Word(w) => w,
            _ => "",
        }
    }
}

/// A text with its letters from outside ASCII, which are written as `\X2\00E9\X0\`,
/// `\X\E9` or `\S\i`.
fn decoded(t: &str) -> String {
    let mut out = String::new();
    let mut rest = t;
    let code = |hex: &str| u32::from_str_radix(hex, 16).ok();
    while let Some(i) = rest.find('\\') {
        out += &rest[..i];
        rest = &rest[i..];
        let wide = [("\\X2\\", 4), ("\\X4\\", 8)];
        let wide = wide.into_iter().find(|w| rest.starts_with(w.0));
        if let (Some((_, size)), Some(end)) = (wide, rest.find("\\X0\\")) {
            let hex = &rest.as_bytes()[4..end];
            let units = hex
                .chunks(size)
                .filter_map(|h| code(std::str::from_utf8(h).ok()?));
            if size == 4 {
                let units: Vec<u16> = units.map(|u| u as u16).collect();
                out += &String::from_utf16_lossy(&units);
            } else {
                out.extend(units.filter_map(char::from_u32));
            }
            rest = &rest[end + 4..];
            continue;
        }
        let (letter, size) = if rest.starts_with("\\X\\") {
            (rest.get(3..5).and_then(code), 5)
        } else if let Some(after) = rest.strip_prefix("\\S\\") {
            (after.chars().next().map(|c| c as u32 + 128), 4)
        } else {
            (None, 0)
        };
        match letter
            .and_then(char::from_u32)
            .filter(|_| rest.is_char_boundary(size))
        {
            Some(c) => {
                out.push(c);
                rest = &rest[size..];
            }
            None => {
                out.push('\\');
                rest = rest[1..].strip_prefix('\\').unwrap_or(&rest[1..]);
            }
        }
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_are_read() {
        let text = "ISO-10303-21;\nHEADER;\nFILE_NAME('a;b');\nENDSEC;\nDATA;\n\
            /* #9=NO(); */ #1 = A_B('it''s; \\X2\\00E9\\X0\\\\X\\E9\\S\\i', (1., -2.5E-3 ,.T.),$,#22);\n\
            #22=(LENGTH_UNIT()NAMED_UNIT(*)/*x*/SI_UNIT(.MILLI.,.METRE.));\n\
            #3=M(LENGTH_MEASURE(25.4),#1);ENDSEC;";
        let f = File::new(text).unwrap();
        assert_eq!(f.order, [1, 22, 3]);
        let a = f.get(1).unwrap();
        assert_eq!((a.name(), f.kind(1)), ("A_B", "A_B"));
        assert_eq!(a.text(0), "it's; éé\u{e9}");
        let list = a.values()[1].list(1).unwrap();
        assert_eq!(list[1], Value::Number(-2.5e-3));
        assert_eq!((list[2].word(), a.link(3).unwrap()), ("T", 22));
        let unit = f.get(22).unwrap();
        assert!(unit.has("LENGTH_UNIT") && unit.part("SI_UNIT").unwrap()[0].word() == "MILLI");
        assert_eq!(f.get(3).unwrap().number(0).unwrap(), 25.4);
        assert!(f.get(9).is_err() && File::new("solid x").is_err());
    }
}
