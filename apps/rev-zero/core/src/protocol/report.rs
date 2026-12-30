//! What a report in a project is made of: which files may be in it, what its folder is called, where its pictures stand
//! among its words, and whether it can have a link.
//!
//! A report is the folder `reports/<name>` with its words, the PDF the app made of them, pictures and files to hand over.
//! Names go into addresses, into Git and onto disks that do not tell large letters from small ones, so only plain ones are
//! let in.

use std::ops::Range;

use super::StudyMet;

/// What Tau takes for one link, the words and the PDF among them.
pub const REPORT_FILES: usize = 200;
pub const REPORT_BYTES: u64 = 50_000_000;
/// The longest name of a file, and of the folder before a number is added to it.
pub const REPORT_FILE_NAME: usize = 100;
pub const REPORT_FOLDER_NAME: u8 = 60;

pub const REPORT_WORDS: &str = "report.md";
pub const REPORT_PDF: &str = "report.pdf";

/// Letters, digits, spaces, dots, lines and dashes, of which a letter or digit is first.
pub fn is_report_file(name: &[u8]) -> bool {
    let reserved = name.eq_ignore_ascii_case(REPORT_WORDS.as_bytes()) || name.eq_ignore_ascii_case(REPORT_PDF.as_bytes());
    let plain = name.iter().all(|sign| sign.is_ascii_alphanumeric() || matches!(sign, b' ' | b'.' | b'_' | b'-'));
    name.len() <= REPORT_FILE_NAME && name.first().is_some_and(u8::is_ascii_alphanumeric) && plain && !reserved
}

/// Why a report cannot be kept. The numbers are places in the lists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportFault {
    /// The words show a picture that is not there.
    Missing(usize),
    /// Counted through the pictures and then the files.
    Name(usize),
    Twice,
    TooLarge,
}

/// `shown` is what the words show, `names` the pictures and then the files, of which the first `pictures` are pictures.
/// `same` is whether two names would be one file.
pub fn report_fault<T: PartialEq>(shown: &[T], names: &[T], pictures: usize, bytes: u64, is_fine: impl Fn(&T) -> bool, same: impl Fn(&T, &T) -> bool) -> Option<ReportFault> {
    // With room for the words and the PDF. First, so that nothing below goes through more than that.
    if names.len() > REPORT_FILES - 2 || bytes > REPORT_BYTES {
        return Some(ReportFault::TooLarge);
    }
    if let Some(place) = shown.iter().position(|picture| !names.iter().take(pictures).any(|name| name == picture)) {
        return Some(ReportFault::Missing(place));
    }
    if let Some(place) = names.iter().position(|name| !is_fine(name)) {
        return Some(ReportFault::Name(place));
    }
    let twice = names.iter().enumerate().any(|(place, name)| names.iter().skip(place + 1).any(|other| same(name, other)));
    twice.then_some(ReportFault::Twice)
}

/// How far the name of a folder is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct FolderName {
    pub length: u8,
    /// Something that no name has stood since the last letter.
    pub gap: bool,
}

/// What the next sign of a title adds to the name: a dash before it, and itself.
pub fn folder_name_step(before: FolderName, sign: u8) -> (FolderName, bool, Option<u8>) {
    let sign = sign.to_ascii_lowercase();
    if !sign.is_ascii_alphanumeric() {
        return (FolderName { gap: true, ..before }, false, None);
    }
    let dash = before.gap && before.length > 0;
    if before.length > REPORT_FOLDER_NAME - 1 - u8::from(dash) {
        // It ends with a letter, and nothing shorter is squeezed in after what did not fit.
        return (FolderName { length: REPORT_FOLDER_NAME, gap: false }, false, None);
    }
    (FolderName { length: before.length + 1 + u8::from(dash), gap: false }, dash, Some(sign))
}

/// The number that a name gets when others have it. `taken` has theirs, where 1 is the one without a number.
pub fn free_number(taken: &[u32]) -> u32 {
    let mut number = 1;
    // One of so many is free.
    for _ in taken {
        if !taken.contains(&number) {
            break;
        }
        number += 1;
    }
    number
}

/// A line that is a picture and nothing else, `![caption](file)`: where its caption and its file stand in it.
pub fn picture_line(line: &[u8]) -> Option<(Range<usize>, Range<usize>)> {
    let is_blank = |sign: &u8| matches!(sign, b' ' | b'\t' | b'\r');
    let start = line.iter().position(|sign| !is_blank(sign))?;
    let end = line.iter().rposition(|sign| !is_blank(sign))?;
    if line.get(start) != Some(&b'!') || line.get(start + 1) != Some(&b'[') || line.get(end) != Some(&b')') {
        return None;
    }
    let caption = start + 2;
    let closing = caption + line.get(caption..end)?.iter().position(|sign| *sign == b']')?;
    if line.get(closing + 1) != Some(&b'(') {
        return None;
    }
    let (mut from, mut to) = (closing + 2, end);
    if line.get(from) == Some(&b'<') && to > from + 1 && line.get(to - 1) == Some(&b'>') {
        (from, to) = (from + 1, to - 1);
    }
    let file = line.get(from..to)?;
    (!file.is_empty() && !file.iter().any(|sign| matches!(sign, b')' | b'>'))).then_some((caption..closing, from..to))
}

/// Whether a report can have a link, and otherwise what is missing for one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ReportLink {
    Ready,
    SignIn,
    Syncing,
    /// The project is not kept in Tau Cloud, and nothing the person turns on changes that.
    Elsewhere,
}

/// `is_from_elsewhere` is a project out of a repository, `is_kept` one that Tau Cloud has.
#[cfg_attr(not(kani), uniffi::export)]
pub fn report_link(is_from_elsewhere: bool, is_kept: bool, is_signed_in: bool, is_syncing: bool) -> ReportLink {
    match (is_from_elsewhere, is_kept, is_signed_in, is_syncing) {
        (true, ..) => ReportLink::Elsewhere,
        (_, true, ..) => ReportLink::Ready,
        (_, _, false, _) => ReportLink::SignIn,
        (_, _, _, false) => ReportLink::Syncing,
        _ => ReportLink::Elsewhere,
    }
}

// MARK: - Somebody else's words in a report

/// Where in words that go into a report a sign stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlainPlace {
    #[default]
    Start,
    /// After nothing but digits, where a dot would begin a list.
    Number,
    Within,
}

/// How a sign is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlainSign {
    AsItIs,
    AfterBackslash,
    Space,
    Nothing,
}

/// The next sign of words that are read in Markdown as they stand here: no sign begins a list, ends a cell or makes a link.
/// They stay on one line. Letters beyond ASCII have no meaning in Markdown.
pub fn plain_sign(place: PlainPlace, sign: u8) -> (PlainPlace, PlainSign) {
    match sign {
        // Room at the start would make code of what follows.
        b' ' | 0..=31 | 127 if place == PlainPlace::Start => (place, PlainSign::Nothing),
        b' ' | 0..=31 | 127 => (PlainPlace::Within, PlainSign::Space),
        b'\\' | b'`' | b'*' | b'_' | b'~' | b'[' | b']' | b'<' | b'>' | b'|' | b'#' | b'&' | b'$' => (PlainPlace::Within, PlainSign::AfterBackslash),
        b'-' | b'+' | b'=' if place == PlainPlace::Start => (PlainPlace::Within, PlainSign::AfterBackslash),
        b'.' | b')' if place == PlainPlace::Number => (PlainPlace::Within, PlainSign::AfterBackslash),
        b'0'..=b'9' if place != PlainPlace::Within => (PlainPlace::Number, PlainSign::AsItIs),
        _ => (PlainPlace::Within, PlainSign::AsItIs),
    }
}

/// A sign of a picture's caption, which is shown without being read as Markdown. What would end it early is another sign.
pub fn caption_sign(sign: u8) -> u8 {
    match sign {
        b'[' => b'(',
        b']' => b')',
        b'\\' => b'/',
        0..=31 | 127 => b' ',
        sign => sign,
    }
}

/// What a report says first about the limits of an analysis.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitsSaid {
    /// There was none.
    NoLimit,
    AllKept { all: usize },
    Broken { broken: usize, close: usize, all: usize },
    /// None is broken, and these are too close to say.
    Close { close: usize, all: usize },
}

/// `verdicts` has one for each number that was found, and none for a number without a limit.
pub fn limits_said(verdicts: &[Option<StudyMet>]) -> LimitsSaid {
    let count = |wanted: StudyMet| verdicts.iter().filter(|verdict| **verdict == Some(wanted)).count();
    let (kept, broken, close) = (count(StudyMet::Yes), count(StudyMet::No), count(StudyMet::TooClose));
    let all = kept + broken + close;
    match (all, broken, close) {
        (0, ..) => LimitsSaid::NoLimit,
        (_, 0, 0) => LimitsSaid::AllKept { all },
        (_, 0, _) => LimitsSaid::Close { close, all },
        _ => LimitsSaid::Broken { broken, close, all },
    }
}
