//! An answer as it is shown: bubbles with a heading each, and lists, tables, quotes and code in them.
//!
//! Nothing here decides: `protocol/bubbles.rs` says what begins a bubble and what is seen of an answer that is still being
//! given. This reads Markdown the way models write it, and says the same aloud.

use crate::addresses::next_address;
use crate::formula_drawing::{formula_drawing, is_wide, nodes};
use crate::formula_words::{formula_aloud, formula_plain};
use crate::formulas::{Formula, Part, Taken, without_half_formula};
use crate::protocol::{ItemSign, OpenSign, begins_bubble, has_own_line, item_sign, open_sign, within_rules};
use crate::traffic::without_session_links;
use pulldown_cmark::{Alignment, Event, Options, Parser, Tag, TagEnd};

/// Words in one look.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct SaidRun {
    pub text: String,
    pub is_bold: bool,
    pub is_slanted: bool,
    pub is_code: bool,
    pub is_struck: bool,
    /// Where a tap on them leads.
    pub link: Option<String>,
    /// They are a formula, and `text` says it as well as letters can.
    pub formula: Option<Formula>,
}

impl SaidRun {
    fn has_look_of(&self, other: &Self) -> bool {
        // Two formulas side by side are two.
        self.formula.is_none()
            && other.formula.is_none()
            && (self.is_bold, self.is_slanted, self.is_code, self.is_struck, &self.link)
            == (other.is_bold, other.is_slanted, other.is_code, other.is_struck, &other.link)
    }
}

/// Part of an answer with a bubble of its own: a heading and what stands under it. Most answers are one, with no heading.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct SaidBubble {
    pub heading: Option<Vec<SaidRun>>,
    pub blocks: Vec<SaidBlock>,
}

/// One block of it, below the one before.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SaidBlock {
    /// Before the first block of an item in a list.
    pub mark: Option<SaidSign>,
    /// How many lists it stands in.
    pub depth: u32,
    pub content: SaidContent,
}

#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum SaidSign {
    /// `•`
    Dot { sign: String },
    /// `2.`
    Number { sign: String },
    /// A box to tick. It says how things stand, and nobody ticks it here.
    Task { is_done: bool },
}

#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum SaidContent {
    Words { runs: Vec<SaidRun> },
    /// In a line of its own.
    Formula { formula: Formula, spoken: String },
    Code { text: String },
    Table { grid: SaidGrid },
    Quote { blocks: Vec<SaidBlock> },
    /// A line across.
    Rule,
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaidSide {
    Leading,
    Center,
    Trailing,
}

/// Every row has as many cells as the header.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct SaidGrid {
    pub sides: Vec<SaidSide>,
    pub header: Vec<Vec<SaidRun>>,
    pub rows: Vec<Vec<Vec<SaidRun>>>,
    pub spoken_header: String,
    /// Each row as a sentence: its name, and then each value with the name of its column.
    pub spoken_rows: Vec<String>,
}

#[uniffi::export]
pub fn said_bubbles(words: String) -> Vec<SaidBubble> {
    let taken = Taken::from(&words);
    let words = with_dashes(&taken.words);
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut reader = Reader { events: Parser::new_ext(&words, options).peekable(), taken: &taken, lists: vec![], bubbles: vec![SaidBubble::default()] };
    let blocks = reader.blocks(true);
    debug_assert!(blocks.is_empty());
    let bubbles = reader.bubbles.into_iter().map(|bubble| {
        let is_rule: Vec<bool> = bubble.blocks.iter().map(|block| block.content == SaidContent::Rule).collect();
        SaidBubble { heading: bubble.heading, blocks: bubble.blocks.into_iter().take(within_rules(&is_rule).end).skip(within_rules(&is_rule).start).collect() }
    });
    bubbles.filter(|bubble| bubble.heading.is_some() || !bubble.blocks.is_empty()).collect()
}

/// Models also write the dot of a list itself. In code it stays.
fn with_dashes(words: &str) -> String {
    let mut is_code = false;
    let lines = words.split('\n').map(|line| {
        let bare = line.trim_start_matches([' ', '\t', '>']);
        if bare.starts_with("```") {
            is_code = !is_code;
        }
        match bare.strip_prefix('•') {
            Some(rest) if !is_code => format!("{}- {}", &line[..line.len() - bare.len()], rest.trim_start_matches(' ')),
            _ => line.to_string(),
        }
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// A list that the reader is in.
struct List {
    /// The number of the next item.
    next: Option<u64>,
    /// The sign of the item that the reader is in, until a block of it was seen.
    sign: Option<SaidSign>,
}

struct Reader<'a> {
    events: std::iter::Peekable<Parser<'a>>,
    taken: &'a Taken,
    lists: Vec<List>,
    bubbles: Vec<SaidBubble>,
}

impl<'a> Reader<'a> {
    /// The blocks up to the end of what they stand in. `is_top`: in nothing, so they go into bubbles.
    fn blocks(&mut self, is_top: bool) -> Vec<SaidBlock> {
        let mut found = vec![];
        while let Some(event) = self.events.next() {
            let is_alone = is_top && self.lists.is_empty();
            match event {
                Event::Start(Tag::List(next)) => self.lists.push(List { next, sign: None }),
                Event::End(TagEnd::List(_)) => {
                    self.lists.pop();
                }
                Event::Start(Tag::Item) => self.begin_item(),
                Event::End(TagEnd::Item) => {
                    if let Some(list) = self.lists.last_mut() {
                        list.sign = None;
                    }
                }
                // One in another is the same quote.
                Event::Start(Tag::BlockQuote(_)) if !is_top => found.append(&mut self.blocks(false)),
                Event::Start(Tag::BlockQuote(_)) => {
                    // Its own lists begin anew.
                    let (mark, depth) = self.place();
                    let outer = std::mem::take(&mut self.lists);
                    let blocks = self.blocks(false);
                    self.lists = outer;
                    if !blocks.is_empty() {
                        self.put(true, &mut found, SaidBlock { mark, depth, content: SaidContent::Quote { blocks } });
                    }
                }
                Event::End(TagEnd::BlockQuote(_)) => return found,
                Event::Start(Tag::Table(sides)) => {
                    let grid = self.table(&sides);
                    let (mark, depth) = self.place();
                    if grid.rows.iter().chain([&grid.header]).flatten().any(|cell| !cell.is_empty()) {
                        self.put(is_top, &mut found, SaidBlock { mark, depth, content: SaidContent::Table { grid } });
                    }
                }
                Event::Start(Tag::CodeBlock(_)) => {
                    let text = self.code();
                    if !text.is_empty() {
                        let (mark, depth) = self.place();
                        self.put(is_top, &mut found, SaidBlock { mark, depth, content: SaidContent::Code { text } });
                    }
                }
                Event::Rule => {
                    let (mark, depth) = self.place();
                    self.put(is_top, &mut found, SaidBlock { mark, depth, content: SaidContent::Rule });
                }
                Event::Start(Tag::Heading { .. }) => {
                    let mut runs = self.words(None);
                    if begins_bubble(is_alone, true, false) {
                        if !runs.is_empty() {
                            self.bubbles.push(SaidBubble { heading: Some(runs), blocks: vec![] });
                        }
                    } else {
                        // In a list or a quote it stands out as bold words.
                        runs.iter_mut().for_each(|run| run.is_bold = true);
                        self.put_words(is_top, &mut found, runs);
                    }
                }
                Event::Start(Tag::Paragraph | Tag::HtmlBlock) => {
                    let mut runs = self.words(None);
                    // A block of HTML ends with its line.
                    if let Some(last) = runs.last_mut() {
                        last.text.truncate(last.text.trim_end_matches('\n').len());
                    }
                    if is_alone { self.put_lines(runs) } else { self.put_words(is_top, &mut found, runs) }
                }
                // The words of an item stand in no paragraph when its list is a tight one.
                Event::Text(_) | Event::Code(_) | Event::InlineHtml(_) | Event::Html(_) | Event::TaskListMarker(_) | Event::Start(_) => {
                    let runs = self.words(Some(event));
                    self.put_words(is_top, &mut found, runs);
                }
                _ => {}
            }
        }
        found
    }

    fn begin_item(&mut self) {
        let dots = self.lists.iter().filter(|list| list.next.is_none()).count();
        let Some(list) = self.lists.last_mut() else { return };
        let sign = match (item_sign(list.next.is_some(), dots), list.next) {
            (ItemSign::Number, Some(number)) => SaidSign::Number { sign: format!("{number}.") },
            (ItemSign::Ring, _) => SaidSign::Dot { sign: "◦".into() },
            (ItemSign::Square, _) => SaidSign::Dot { sign: "▪".into() },
            _ => SaidSign::Dot { sign: "•".into() },
        };
        list.sign = Some(sign);
        list.next = list.next.map(|number| number.saturating_add(1));
    }

    /// How deep in lists the next block stands, and its mark if it is the first in its item. An item around it that has no
    /// words of its own needs none.
    fn place(&mut self) -> (Option<SaidSign>, u32) {
        let mark = self.lists.last_mut().and_then(|list| list.sign.take());
        self.lists.iter_mut().for_each(|list| list.sign = None);
        (mark, self.lists.len() as u32)
    }

    fn put(&mut self, is_top: bool, found: &mut Vec<SaidBlock>, block: SaidBlock) {
        match self.bubbles.last_mut() {
            Some(bubble) if is_top => bubble.blocks.push(block),
            _ => found.push(block),
        }
    }

    fn put_words(&mut self, is_top: bool, found: &mut Vec<SaidBlock>, runs: Vec<SaidRun>) {
        for content in apart(runs) {
            let (mark, depth) = self.place();
            self.put(is_top, found, SaidBlock { mark, depth, content });
        }
    }

    /// Words in one look, with the formulas in them.
    fn say(&self, runs: &mut Vec<SaidRun>, words: &str, look: &SaidRun) {
        for part in self.taken.parts(words) {
            add(runs, match part {
                Part::Words(words) => SaidRun { text: words.into(), ..look.clone() },
                // What cannot be read is shown as it was written.
                Part::Formula(formula) if nodes(&formula.source).is_none() => SaidRun { text: formula.source.clone(), is_code: true, ..look.clone() },
                // Letters that the formula's fonts lack are words like others.
                Part::Formula(formula) if formula_drawing(formula).is_none() => SaidRun { text: formula_plain(formula), ..look.clone() },
                Part::Formula(formula) => SaidRun { text: formula_plain(formula), formula: Some(formula.clone()), ..look.clone() },
            });
        }
    }

    /// Words that stand in nothing. A line of bold words among them begins a bubble.
    fn put_lines(&mut self, runs: Vec<SaidRun>) {
        let mut plain: Vec<SaidRun> = vec![];
        let mut has_plain = false;
        for line in lines(runs) {
            let heading = as_heading(&line);
            if begins_bubble(true, false, heading.is_some()) {
                self.put_words(true, &mut vec![], std::mem::take(&mut plain));
                has_plain = false;
                self.bubbles.push(SaidBubble { heading, blocks: vec![] });
            } else {
                if has_plain {
                    add(&mut plain, SaidRun { text: "\n".into(), ..Default::default() });
                }
                line.into_iter().for_each(|run| add(&mut plain, run));
                has_plain = true;
            }
        }
        self.put_words(true, &mut vec![], plain);
    }

    fn code(&mut self) -> String {
        let mut text = String::new();
        for event in self.events.by_ref() {
            match event {
                Event::Text(words) => text.push_str(&words),
                Event::End(TagEnd::CodeBlock) => break,
                _ => {}
            }
        }
        self.taken.restored(text.trim_matches(['\n', '\r']))
    }

    fn table(&mut self, sides: &[Alignment]) -> SaidGrid {
        let of_one = |side: &Alignment| match side {
            Alignment::Right => SaidSide::Trailing,
            Alignment::Center => SaidSide::Center,
            Alignment::Left | Alignment::None => SaidSide::Leading,
        };
        let mut grid = SaidGrid { sides: sides.iter().map(of_one).collect(), ..Default::default() };
        let mut row = vec![];
        while let Some(event) = self.events.next() {
            match event {
                Event::Start(Tag::TableCell) => row.push(self.words(None)),
                Event::End(end @ (TagEnd::TableHead | TagEnd::TableRow)) => {
                    let mut cells = std::mem::take(&mut row);
                    cells.resize(sides.len(), vec![]);
                    if end == TagEnd::TableHead {
                        grid.header = cells;
                    } else if cells.iter().any(|cell| !cell.is_empty()) {
                        grid.rows.push(cells);
                    }
                }
                Event::End(TagEnd::Table) => break,
                _ => {}
            }
        }
        grid.header.resize(sides.len(), vec![]);
        let names: Vec<String> = grid.header.iter().map(|cell| plain(cell)).collect();
        grid.spoken_header = names.iter().filter(|name| !name.is_empty()).cloned().collect::<Vec<_>>().join(", ");
        grid.spoken_rows = grid.rows.iter().map(|row| spoken_row(&names, row)).collect();
        grid
    }

    /// The words up to the end of their block. `first` was taken from the events already: then they stand in no block of
    /// their own, and end before whatever is not words.
    fn words(&mut self, first: Option<Event<'a>>) -> Vec<SaidRun> {
        let is_bare = first.is_some();
        // Those that may still go on, in which an address can stand.
        let (mut runs, mut open, mut looks) = (vec![], vec![], vec![SaidRun::default()]);
        let mut next = first;
        loop {
            let event = match next.take() {
                Some(event) => event,
                None if is_bare && looks.len() == 1 && self.events.peek().is_none_or(ends_bare_words) => break,
                None => match self.events.next() {
                    Some(event) => event,
                    None => break,
                },
            };
            let look = looks.last().cloned().unwrap_or_default();
            match event {
                Event::Start(tag) => looks.push(match tag {
                    Tag::Strong => SaidRun { is_bold: true, ..look },
                    Tag::Emphasis => SaidRun { is_slanted: true, ..look },
                    Tag::Strikethrough => SaidRun { is_struck: true, ..look },
                    Tag::Link { dest_url, .. } => SaidRun { link: Some(self.taken.restored(&dest_url)), ..look },
                    _ => look,
                }),
                Event::End(_) => {
                    looks.pop();
                    // That was the end of the block itself.
                    if looks.is_empty() {
                        break;
                    }
                }
                Event::Text(text) => self.say(&mut open, &text, &look),
                Event::Code(text) => add(&mut open, SaidRun { text: self.taken.restored(&text), is_code: true, ..look }),
                Event::InlineHtml(text) | Event::Html(text) if !is_break(&text) => {
                    link_addresses(&mut open, &mut runs);
                    add(&mut runs, SaidRun { text: self.taken.restored(&text), ..look });
                }
                Event::InlineHtml(_) | Event::Html(_) | Event::SoftBreak | Event::HardBreak => add(&mut open, SaidRun { text: "\n".into(), ..look }),
                Event::TaskListMarker(is_done) => {
                    if let Some(list) = self.lists.last_mut().filter(|list| list.sign.is_some()) {
                        list.sign = Some(SaidSign::Task { is_done });
                    }
                }
                _ => {}
            }
        }
        link_addresses(&mut open, &mut runs);
        runs
    }
}

/// Take these runs over, with a link on every address that stands in them.
fn link_addresses(open: &mut Vec<SaidRun>, runs: &mut Vec<SaidRun>) {
    for run in open.drain(..) {
        if run.formula.is_some() {
            add(runs, run);
            continue;
        }
        let mut start = 0;
        while let Some((place, link)) = next_address(&run.text, start).filter(|_| !run.is_code && run.link.is_none()) {
            add(runs, SaidRun { text: run.text[start..place.start].into(), ..run.clone() });
            start = place.end;
            add(runs, SaidRun { text: run.text[place].into(), link: Some(link), ..run.clone() });
        }
        add(runs, SaidRun { text: run.text[start..].into(), ..run });
    }
}

/// What ends words that stand in no block of their own.
fn ends_bare_words(event: &Event) -> bool {
    match event {
        Event::Start(tag) => !matches!(tag, Tag::Strong | Tag::Emphasis | Tag::Strikethrough | Tag::Link { .. } | Tag::Image { .. }),
        Event::End(_) | Event::Rule => true,
        _ => false,
    }
}

/// `<br>`, as it is written in cells of a table.
fn is_break(html: &str) -> bool {
    let inside = html.trim().strip_prefix('<').and_then(|rest| rest.strip_suffix('>'));
    inside.is_some_and(|name| name.trim_end_matches('/').trim_end_matches(' ').eq_ignore_ascii_case("br"))
}

/// The words, and between them each formula that has a line of its own.
fn apart(runs: Vec<SaidRun>) -> Vec<SaidContent> {
    let mut contents = vec![];
    let mut words: Vec<SaidRun> = vec![];
    for run in runs {
        match run.formula {
            Some(formula) if has_own_line(formula.is_display, is_wide(&formula), true) => {
                contents.extend(bare(std::mem::take(&mut words), !contents.is_empty()).map(|runs| SaidContent::Words { runs }));
                let formula = Formula { is_display: true, ..formula };
                contents.push(SaidContent::Formula { spoken: formula_aloud(&formula), formula });
            }
            _ => words.push(run),
        }
    }
    let has_formula = !contents.is_empty();
    contents.extend(bare(words, has_formula).map(|runs| SaidContent::Words { runs }));
    contents
}

/// Words beside a formula, without the ends of lines at their edges. After one, the comma that belonged to it goes too.
fn bare(mut runs: Vec<SaidRun>, is_after: bool) -> Option<Vec<SaidRun>> {
    if is_after && let Some(first) = runs.first_mut().filter(|run| run.formula.is_none()) {
        first.text = first.text.trim_start_matches('\n').into();
        let rest = first.text.trim_start_matches([',', '.', ';', ':']);
        if rest.is_empty() || rest.starts_with(char::is_whitespace) {
            first.text = rest.trim_start().into();
        }
    }
    if let Some(last) = runs.last_mut().filter(|run| run.formula.is_none()) {
        last.text.truncate(last.text.trim_end().len());
    }
    runs.retain(|run| !run.text.is_empty());
    (!runs.is_empty()).then_some(runs)
}

fn add(runs: &mut Vec<SaidRun>, run: SaidRun) {
    match runs.last_mut() {
        _ if run.text.is_empty() => {}
        Some(last) if last.has_look_of(&run) => last.text.push_str(&run.text),
        _ => runs.push(run),
    }
}

fn plain(runs: &[SaidRun]) -> String {
    runs.iter().map(|run| run.formula.as_ref().map_or_else(|| run.text.clone(), formula_aloud)).collect()
}

fn lines(runs: Vec<SaidRun>) -> Vec<Vec<SaidRun>> {
    let mut lines = vec![vec![]];
    for run in runs {
        if run.formula.is_some() {
            lines.last_mut().into_iter().for_each(|line| line.push(run.clone()));
            continue;
        }
        for (place, text) in run.text.split('\n').enumerate() {
            if place > 0 {
                lines.push(vec![]);
            }
            if let Some(line) = lines.last_mut() {
                add(line, SaidRun { text: text.into(), ..run.clone() });
            }
        }
    }
    lines
}

/// A line of bold words alone, without the colon after them.
fn as_heading(line: &[SaidRun]) -> Option<Vec<SaidRun>> {
    let mut words = line.to_vec();
    if let Some(last) = words.last_mut().filter(|last| !last.is_bold && last.text.ends_with(':')) {
        last.text.pop();
        if last.text.is_empty() {
            words.pop();
        }
    }
    (!words.is_empty() && words.iter().all(|run| run.is_bold)).then_some(words)
}

fn spoken_row(names: &[String], row: &[Vec<SaidRun>]) -> String {
    let cells = names.iter().zip(row).enumerate().filter_map(|(place, (name, cell))| {
        let value = plain(cell);
        match value.is_empty() {
            true => None,
            false if place == 0 || name.is_empty() => Some(value),
            false => Some(format!("{name}: {value}")),
        }
    });
    cells.collect::<Vec<_>>().join(". ")
}

/// All of an answer as sentences, for who hears it.
#[uniffi::export]
pub fn said_aloud(words: String) -> String {
    let bubbles = said_bubbles(words);
    let said = bubbles.iter().flat_map(|bubble| bubble.heading.iter().map(|heading| plain(heading)).chain(sentences(&bubble.blocks)));
    said.collect::<Vec<_>>().join("\n")
}

fn sentences(blocks: &[SaidBlock]) -> Vec<String> {
    let of_one = |block: &SaidBlock| {
        let mut said = match &block.content {
            SaidContent::Words { runs } => vec![plain(runs)],
            SaidContent::Formula { spoken, .. } => vec![spoken.clone()],
            SaidContent::Code { text } => vec![text.clone()],
            SaidContent::Table { grid } if grid.rows.is_empty() => vec![grid.spoken_header.clone()],
            SaidContent::Table { grid } => grid.spoken_rows.clone(),
            SaidContent::Quote { blocks } => sentences(blocks),
            SaidContent::Rule => vec![],
        };
        if let Some(first) = said.first_mut() {
            match &block.mark {
                Some(SaidSign::Number { sign }) => *first = format!("{sign} {first}"),
                Some(SaidSign::Task { is_done }) => *first = format!("{}: {first}", if *is_done { "Done" } else { "Not done" }),
                Some(SaidSign::Dot { .. }) | None => {}
            }
        }
        said
    };
    blocks.iter().flat_map(of_one).collect()
}

/// What fits a small card: the words before the first heading, table or the like, which say the most important.
#[uniffi::export]
pub fn said_first(words: String) -> String {
    let bubbles = said_bubbles(words.clone());
    let Some(first) = bubbles.first() else { return without_session_links(words) };
    let runs = |block: &SaidBlock| match &block.content {
        SaidContent::Words { runs } => Some(written(runs)),
        SaidContent::Formula { formula, .. } => Some(fenced(formula)),
        _ => None,
    };
    let opening: Vec<String> = if first.heading.is_none() { first.blocks.iter().map_while(runs).collect() } else { vec![] };
    if opening.is_empty() {
        return said_aloud(words);
    }
    // Nothing but words: they keep what is bold in them.
    if bubbles.len() == 1 && opening.len() == first.blocks.len() && first.blocks.iter().all(|block| block.mark.is_none()) {
        return without_session_links(words);
    }
    opening.join("\n")
}

/// Words that are read again with their formulas in them.
fn written(runs: &[SaidRun]) -> String {
    runs.iter().map(|run| run.formula.as_ref().map_or_else(|| run.text.clone(), fenced)).collect()
}

fn fenced(formula: &Formula) -> String {
    format!("\\({}\\)", formula.source)
}

/// Words in one paragraph, with every formula small enough to stand in a line. `is_plain`: they are no Markdown, such as what
/// a person wrote.
#[uniffi::export]
pub fn said_line(words: String, is_plain: bool) -> Vec<SaidRun> {
    let mut runs = vec![];
    if is_plain {
        let taken = Taken::from(&words);
        let reader = Reader { events: Parser::new_ext("", Options::empty()).peekable(), taken: &taken, lists: vec![], bubbles: vec![] };
        reader.say(&mut runs, &taken.words, &SaidRun::default());
    } else {
        for block in said_bubbles(words).into_iter().flat_map(|bubble| bubble.blocks) {
            let more = match block.content {
                SaidContent::Words { runs } => runs,
                SaidContent::Formula { formula, .. } => vec![SaidRun { text: formula_plain(&formula), formula: Some(formula), ..Default::default() }],
                _ => continue,
            };
            if !runs.is_empty() {
                add(&mut runs, SaidRun { text: " ".into(), ..Default::default() });
            }
            more.into_iter().for_each(|run| add(&mut runs, SaidRun { text: if run.formula.is_some() { run.text } else { run.text.replace('\n', " ") }, ..run }));
        }
    }
    runs.iter_mut().filter_map(|run| run.formula.as_mut()).for_each(|formula| formula.is_display = false);
    runs
}

/// An answer that is still being given, without what would look broken until the rest of it is there: half a link, a table
/// that has no more than its first line, a line of nothing but signs, and bold words or code that have no end yet.
#[uniffi::export]
pub fn said_so_far(words: String) -> String {
    let taken = Taken::from(without_half_formula(&words));
    let words = without_half_link(&taken.words);
    let mut lines: Vec<&str> = words.split('\n').collect();
    let bare = |line: Option<&&str>| line.map_or("", |line| line.trim()).to_string();
    while !lines.is_empty() && bare(lines.last()).is_empty() {
        lines.pop();
    }
    // Under words, `-` alone would make a heading of them.
    if lines.last().is_some_and(|line| line.chars().all(|letter| "-=*_|:+#`~> \t".contains(letter))) {
        lines.pop();
    }
    if bare(lines.last()).starts_with('|') && !bare(lines.iter().rev().nth(1)).starts_with('|') {
        lines.pop();
    }
    let Some(last) = lines.pop() else { return String::new() };
    let fences = lines.iter().filter(|line| line.trim().starts_with("```")).count();
    let is_code = fences % 2 == 1 || last.trim().starts_with("```");
    let mut last = last.to_string();
    for sign in ["`", "**"] {
        let end = last.trim_end().len();
        match open_sign(last.matches(sign).count(), last[..end].ends_with(sign), is_code) {
            OpenSign::Leave => {}
            OpenSign::Drop => last.truncate(end - sign.len()),
            OpenSign::Close => {
                last.truncate(end);
                last.push_str(sign);
            }
        }
    }
    lines.push(&last);
    taken.restored(&lines.join("\n"))
}

/// While an answer is still being given, a link at its end may be half there. Its words are shown and its address is not.
fn without_half_link(words: &str) -> String {
    for (open, _) in words.match_indices('[') {
        let rest = &words[open + 1..];
        let end = rest.find(['[', ']']).unwrap_or(rest.len());
        let is_half = match rest[end..].strip_prefix(']') {
            None => end == rest.len(),
            Some("") => true,
            Some(address) => address.strip_prefix('(').is_some_and(|address| !address.contains(')')),
        };
        if is_half {
            return format!("{}{}", &words[..open], &rest[..end]);
        }
    }
    words.to_string()
}
