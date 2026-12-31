//! Reads and names the reports of a project by the rules in `protocol/report.rs`.

use std::collections::HashSet;

use crate::names::name_words;
use crate::protocol::{
    ArtifactKind, ArtifactStand, ArtifactWord, FolderName, LimitsSaid, PlainPlace, PlainSign, REPORT_PDF, REPORT_WORDS, ReportFault, StudyMet, artifact_line, artifact_stand, caption_sign,
    folder_name_step, free_number, is_on_shelf, is_report_file, limits_said, picture_line, plain_sign, report_fault,
};

const FOLDER: &str = "reports";
/// Goes before the number of a picture, in the place where it stood. No keyboard has it.
const SIGN: char = '\u{E002}';

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ReportPicture {
    /// Beside the words, in the report's own folder.
    pub file: String,
    pub caption: String,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ReportWords {
    /// Each picture has left a line with a sign and its number, which `report_picture` reads.
    pub words: String,
    /// In the order they were written, and as often.
    pub pictures: Vec<ReportPicture>,
}

/// Take the pictures out of the words, because what reads them as an answer keeps none.
#[uniffi::export]
pub fn read_report(markdown: &str) -> ReportWords {
    let (mut words, mut pictures) = (Vec::new(), Vec::new());
    for line in markdown.lines() {
        let found = picture_line(line.as_bytes()).and_then(|(caption, file)| Some((line.get(caption)?, line.get(file)?)));
        match found {
            Some((caption, file)) => {
                words.push(format!("\n{SIGN}{}\n", pictures.len()));
                pictures.push(ReportPicture { file: without_percents(file), caption: caption.into() });
            }
            // Nobody but this writes the sign.
            None => words.push(line.replace(SIGN, "")),
        }
    }
    ReportWords { words: words.join("\n"), pictures }
}

/// The number of the picture that stood on this line.
#[uniffi::export]
pub fn report_picture(line: &str) -> Option<u32> {
    line.strip_prefix(SIGN)?.parse().ok()
}

/// A file as an address writes it: `%20` is a space.
fn without_percents(file: &str) -> String {
    let (bytes, mut read, mut place) = (file.as_bytes(), Vec::new(), 0);
    while let Some(sign) = bytes.get(place) {
        let written = (*sign == b'%').then(|| file.get(place + 1..place + 3)).flatten().filter(|digits| digits.bytes().all(|digit| digit.is_ascii_hexdigit()));
        read.push(written.and_then(|digits| u8::from_str_radix(digits, 16).ok()).unwrap_or(*sign));
        place += if written.is_some() { 3 } else { 1 };
    }
    String::from_utf8(read).unwrap_or_else(|_| file.into())
}

/// Why a report cannot be kept.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ReportTrouble {
    Missing { name: String },
    BadName { name: String },
    Twice,
    TooLarge,
}

/// `shown` is what the words show, and `bytes` all that is in the pictures and files.
#[uniffi::export]
pub fn report_trouble(shown: Vec<String>, pictures: Vec<String>, files: Vec<String>, bytes: u64) -> Option<ReportTrouble> {
    let count = pictures.len();
    let names: Vec<String> = pictures.into_iter().chain(files).collect();
    let fault = report_fault(&shown, &names, count, bytes, |name| is_report_file(name.as_bytes()), |one, other| one.eq_ignore_ascii_case(other))?;
    let named = |list: &[String], place: usize| list.get(place).cloned().unwrap_or_default();
    Some(match fault {
        ReportFault::Missing(place) => ReportTrouble::Missing { name: named(&shown, place) },
        ReportFault::Name(place) => ReportTrouble::BadName { name: named(&names, place) },
        ReportFault::Twice => ReportTrouble::Twice,
        ReportFault::TooLarge => ReportTrouble::TooLarge,
    })
}

/// A title in letters that every device and address can write, for a folder or a file. The title comes in Latin letters
/// without accents, which the system knows how to do. `None` when nothing of it can be written so.
#[uniffi::export]
pub fn plain_name(title: &str) -> Option<String> {
    let (mut state, mut name) = (FolderName::default(), String::new());
    for sign in title.bytes() {
        let (after, dash, kept) = folder_name_step(state, sign);
        state = after;
        if dash {
            name.push('-');
        }
        name.extend(kept.map(char::from));
    }
    (!name.is_empty()).then_some(name)
}

/// The folder for a new report, beside those there are. Disks may take large and small letters for the same.
#[uniffi::export]
pub fn report_folder(title: &str, taken: Vec<String>) -> String {
    let plain = plain_name(title).unwrap_or_else(|| "report".into());
    let numbers: Vec<u32> = taken
        .iter()
        .filter_map(|other| {
            let other = other.to_ascii_lowercase();
            let rest = other.strip_prefix(&plain)?;
            if rest.is_empty() { Some(1) } else { rest.strip_prefix('-')?.parse().ok() }
        })
        .collect();
    match free_number(&numbers) {
        1 => plain,
        number => format!("{plain}-{number}"),
    }
}

/// Which folder of reports a file of a project is in. `None` for a file that is in none.
#[uniffi::export]
pub fn report_of_file(path: &str) -> Option<String> {
    let mut names = path.split('/').filter(|name| !name.is_empty());
    let (top, folder, _) = (names.next()?, names.next()?, names.next()?);
    (top == FOLDER).then(|| folder.into())
}

/// What is handed over with a report: all that is in its folder but its words, its PDF and the pictures among the words.
#[uniffi::export]
pub fn report_files(all: Vec<String>, pictures: Vec<String>) -> Vec<String> {
    let shown: HashSet<String> = pictures.into_iter().collect();
    let mut files: Vec<String> = all.into_iter().filter(|name| name != REPORT_WORDS && name != REPORT_PDF && !shown.contains(name)).collect();
    files.sort();
    files
}

/// What a report is called whose words begin with no title.
#[uniffi::export]
pub fn report_title(folder: &str) -> String {
    name_words(&folder.replace('-', "_"))
}

/// A report in a project on this device.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct KeptArtifact {
    /// The same as Tau has for it.
    pub id: String,
    /// In seconds.
    pub written: f64,
    pub word: ArtifactWord,
}

/// What Tau shows of a project, to its members or to anyone.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ShownArtifact {
    pub id: String,
    pub published: f64,
    pub has_link: bool,
}

/// One line of the list of all artifacts. The numbers are places in the two lists it was made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ShelfPlace {
    pub kept: Option<u32>,
    pub shown: Option<u32>,
    pub stand: ArtifactStand,
}

/// All artifacts of a person, the newest first.
#[uniffi::export]
pub fn artifact_shelf(kept: Vec<KeptArtifact>, shown: Vec<ShownArtifact>, kind: ArtifactKind) -> Vec<ShelfPlace> {
    let mine: Vec<&str> = kept.iter().map(|report| report.id.as_str()).collect();
    let theirs: Vec<&str> = shown.iter().map(|artifact| artifact.id.as_str()).collect();
    let mut lines: Vec<(f64, &str, ShelfPlace)> = (0..mine.len() + theirs.len())
        .filter_map(|place| {
            let line = artifact_line(&mine, &theirs, place)?;
            let (time, id, word) = match (line.kept, line.shown) {
                (Some(place), _) => (kept[place].written, mine[place], kept[place].word),
                (None, Some(place)) if shown[place].has_link => (shown[place].published, theirs[place], ArtifactWord::Link { is_newest: None }),
                (None, Some(place)) => (shown[place].published, theirs[place], ArtifactWord::NoLink),
                (None, None) => return None,
            };
            let stand = artifact_stand(word);
            is_on_shelf(kind, stand).then_some((time, id, ShelfPlace { kept: line.kept.map(|place| place as u32), shown: line.shown.map(|place| place as u32), stand }))
        })
        .collect();
    lines.sort_by(|one, other| other.0.total_cmp(&one.0).then(one.1.cmp(other.1)));
    lines.into_iter().map(|(_, _, place)| place).collect()
}

/// Words that come from somewhere else, so that Markdown shows them as they are, on one line.
fn plain(words: &str) -> String {
    let (mut place, mut plain) = (PlainPlace::default(), String::new());
    for letter in words.chars() {
        // Letters beyond ASCII are to the rule what the first byte of them is.
        let (next, how) = plain_sign(place, u8::try_from(letter).unwrap_or(u8::MAX));
        place = next;
        match how {
            PlainSign::AsItIs => plain.push(letter),
            PlainSign::AfterBackslash => plain.extend(['\\', letter]),
            PlainSign::Space => plain.push(' '),
            PlainSign::Nothing => {}
        }
    }
    plain
}

/// The caption of a picture as it can stand in its line.
#[uniffi::export]
pub fn report_caption(words: &str) -> String {
    words.chars().map(|letter| if letter.is_ascii() { char::from(caption_sign(letter as u8)) } else { letter }).collect()
}

/// One number of an analysis as a report has it, in the person's way to write numbers.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct CheckedNumber {
    pub name: String,
    /// With its unit.
    pub amount: String,
    /// How far it can be off.
    pub off: String,
    /// `At most 10 MPa`.
    pub limit: Option<String>,
    pub verdict: Option<StudyMet>,
}

/// The version of the project that an analysis is of, and the file beside the report that has its whole record.
#[derive(Clone, Debug, Default, PartialEq, Eq, uniffi::Record)]
pub struct ReportOf {
    pub version: Option<String>,
    pub record: Option<String>,
}

/// Signs of a version that are enough to find it.
const VERSION_SIGNS: usize = 10;

/// An analysis in the words of a report: the limits first, then every number, what no number says, the pictures,
/// what was assumed, and what it is of.
#[uniffi::export]
pub fn check_report(numbers: Vec<CheckedNumber>, found: Vec<String>, assumed: Vec<String>, pictures: Vec<ReportPicture>, of: ReportOf) -> String {
    let limits = match limits_said(&numbers.iter().map(|number| number.verdict).collect::<Vec<_>>()) {
        LimitsSaid::NoLimit => "No limit was set, so this only says what was found.".into(),
        LimitsSaid::AllKept { all: 1 } => "The limit is kept.".into(),
        LimitsSaid::AllKept { all } => format!("All {all} limits are kept."),
        LimitsSaid::Close { all: 1, .. } => "Whether the limit is kept is too close to say.".into(),
        LimitsSaid::Close { close, all } => format!("No limit is broken, but {close} of {all} {} too close to say.", are(close)),
        LimitsSaid::Broken { all: 1, .. } => "The limit is broken.".into(),
        LimitsSaid::Broken { broken, close: 0, all } => format!("{broken} of {all} limits {} broken.", are(broken)),
        LimitsSaid::Broken { broken, close, all } => format!("{broken} of {all} limits {} broken, and {close} {} too close to say.", are(broken), are(close)),
    };
    let mut words = format!("{limits} The numbers are estimates that the app worked out. They do not replace a test of the real thing.\n\n## What was found\n\n");
    words.push_str("| | Found | Can be off by | Limit | |\n|:--|:--|:--|:--|:--|\n");
    for number in &numbers {
        let verdict = match number.verdict {
            Some(StudyMet::Yes) => "Kept",
            Some(StudyMet::No) => "Broken",
            Some(StudyMet::TooClose) => "Too close to say",
            None => "",
        };
        let limit = number.limit.as_deref().map_or("None".into(), plain);
        words.push_str(&format!("| {} | {} | {} | {limit} | {verdict} |\n", plain(&number.name), plain(&number.amount), plain(&number.off)));
    }
    if !found.is_empty() {
        words.push('\n');
        for sentence in &found {
            words.push_str(&format!("- {}\n", plain(sentence)));
        }
    }
    if !pictures.is_empty() {
        words.push_str("\n## Pictures\n");
        for picture in &pictures {
            words.push_str(&format!("\n![{}]({})\n", report_caption(&picture.caption), picture.file));
        }
    }
    if !assumed.is_empty() {
        words.push_str("\n## What was assumed\n\n");
        for sentence in &assumed {
            words.push_str(&format!("- {}\n", plain(sentence)));
        }
    }
    let version = of.version.map(|version| format!("This is of version {} of the model.", plain(&version.chars().take(VERSION_SIGNS).collect::<String>())));
    let record = of.record.map(|file| format!("The file {} beside this report has the whole question with its loads and limits, and every number as it came out.", plain(&file)));
    let said: Vec<String> = version.into_iter().chain(record).collect();
    if !said.is_empty() {
        words.push_str(&format!("\n## What it is of\n\n{}\n", said.join(" ")));
    }
    words
}

fn are(count: usize) -> &'static str {
    if count == 1 { "is" } else { "are" }
}
