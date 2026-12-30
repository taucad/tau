//! Which size, weight and colour a text has. Nobody picks one: a view says where its text stands and what it is for, and
//! `text_style` answers.
//!
//! The graph has three questions, asked in this order:
//!
//! 1. **Where does it stand?** (`TextPlace`) That gives the size of its words. A row shared with buttons is short, so its
//!    words are small. A conversation is read in sentences, so its words are larger.
//! 2. **What is it for?** (`TextRole`) A name stands out by its weight, what explains a name is a clear step smaller and
//!    grey. A role is never a size: it is a step from the words around it.
//! 3. **How does it stand now?** (`Standing`) What is done or not begun stands back, a problem comes forward. Only the
//!    colour says so. So a text never changes its width when its state does, and no line breaks elsewhere.
//!
//! What has to hold for this to look calm is proved in `proofs/src/style.rs`, for every surface, role, state and size of
//! text a person can set. What a colour has to be to be read is checked when this is compiled.

use super::spacing::{BUBBLE_RADIUS, CARD_RADIUS, TARGET};

/// The sizes there are, each a text style of the system, so that it grows with the person's setting. The system has more:
/// 20, 16 beside 17, and 12 are too near to a neighbour to be told apart, so they only make a screen restless. 16 is here
/// for the conversation alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TextSize {
    /// Caption 2, 11 points. For marks, never for words.
    Mark,
    /// Footnote, 13.
    Small,
    /// Subheadline, 15.
    Compact,
    /// Callout, 16.
    Reading,
    /// Body, 17.
    Body,
    /// Title 2, 22.
    Large,
    /// Title 1, 28.
    Figure,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TextWeight {
    Regular,
    Medium,
    Semibold,
}

/// How strong the ink is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Tone {
    /// Black, and white on dark.
    Ink,
    /// Grey, and still easy to read.
    Quiet,
    /// Only for a mark that repeats what the words beside it say.
    Faint,
    /// Something is wrong or waits for the person.
    Problem,
    /// On a button filled with ink.
    OnInk,
}

/// Where a text stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TextPlace {
    /// The rows at the top and the bottom of a screen, whose words share the width with buttons.
    Bar,
    /// A conversation, and the card to write in: words read in sentences.
    Talk,
    /// Rows and tiles of our own that are looked through, such as tasks, sessions and pictures of projects.
    Rows,
    /// A page, a form or a list that the system draws. Its words are the system's own size, or ours would stand out.
    Page,
}

/// What a text is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TextRole {
    /// The one number a page is about.
    Figure,
    /// Says where the person is. One on a surface.
    Title,
    /// Names a group of what follows.
    Heading,
    /// Names one thing among several, which can usually be opened.
    Name,
    /// To be read, or written.
    Words,
    /// What a tap does.
    Action,
    /// What is chosen now, on the button that changes it.
    Choice,
    /// Says more about what stands beside or above it.
    Detail,
    /// How many, or how long. Its digits do not move when it changes.
    Count,
    /// What could be written here.
    Hint,
}

/// How what the text is about stands now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Standing {
    Usual,
    /// Done, not begun, or said to somebody else. It can be read, and does not ask for it.
    Back,
    /// Wrong, or waits for the person. The words say so too.
    Problem,
    /// Its button is on, or is the one main action.
    Filled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TextStyle {
    pub size: TextSize,
    pub weight: TextWeight,
    pub tone: Tone,
    /// Its digits all have one width.
    pub has_even_digits: bool,
}

/// The first question: the size of the words of a surface. Everything else on it is a step from here.
pub fn words(surface: TextPlace) -> TextSize {
    match surface {
        TextPlace::Bar | TextPlace::Rows => TextSize::Compact,
        TextPlace::Talk => TextSize::Reading,
        TextPlace::Page => TextSize::Body,
    }
}

/// The three questions, in their order.
#[cfg_attr(not(kani), uniffi::export)]
pub fn text_style(surface: TextPlace, role: TextRole, standing: Standing) -> TextStyle {
    let size = match role {
        TextRole::Figure => TextSize::Figure,
        TextRole::Title => match surface {
            // It shares the row, and in a conversation the title is in the bar above. Weight is enough.
            TextPlace::Bar | TextPlace::Talk => words(surface),
            TextPlace::Rows => TextSize::Body,
            TextPlace::Page => TextSize::Large,
        },
        TextRole::Heading | TextRole::Name | TextRole::Words | TextRole::Hint => words(surface),
        TextRole::Action => match surface {
            // There the button is a control of the screen, and elsewhere it belongs to the words above it.
            TextPlace::Bar | TextPlace::Page => words(surface),
            TextPlace::Talk | TextPlace::Rows => TextSize::Small,
        },
        TextRole::Choice | TextRole::Detail | TextRole::Count => TextSize::Small,
    };
    let weight = match role {
        TextRole::Figure | TextRole::Title | TextRole::Heading => TextWeight::Semibold,
        // The system's own rows on a page have regular names, and ours stand between them.
        TextRole::Name if surface == TextPlace::Page => TextWeight::Regular,
        TextRole::Name | TextRole::Action => TextWeight::Medium,
        _ => TextWeight::Regular,
    };
    let tone = match (standing, role) {
        (Standing::Filled, _) => Tone::OnInk,
        (Standing::Problem, _) => Tone::Problem,
        (Standing::Back, _) | (_, TextRole::Detail | TextRole::Count | TextRole::Hint) => Tone::Quiet,
        (Standing::Usual, _) => Tone::Ink,
    };
    TextStyle { size, weight, tone, has_even_digits: matches!(role, TextRole::Figure | TextRole::Count) }
}

/// The size of a mark beside a text, such as an arrow at the end of a row: a step smaller, so that the words lead.
#[cfg_attr(not(kani), uniffi::export)]
pub fn mark_beside(size: TextSize) -> TextSize {
    match size {
        TextSize::Mark | TextSize::Small => TextSize::Mark,
        TextSize::Compact | TextSize::Reading | TextSize::Body => TextSize::Small,
        TextSize::Large => TextSize::Body,
        TextSize::Figure => TextSize::Large,
    }
}

/// The size of a symbol that stands alone, such as on a round button or where a picture will be, from the side of what it
/// stands in, in points: two fifths, so that more than half of it stays free. What is seen of a small button is less than
/// a finger needs, and its symbol takes a little more of it, four ninths. It does not grow with the text, because what it
/// stands in does not. A large tile does not get a large symbol: nothing there is worth more than a title.
///
/// A symbol smaller than words has the weight of a mark, or its lines would be too thin to see.
#[cfg_attr(not(kani), uniffi::export)]
pub fn symbol_in(side: u32) -> SymbolStyle {
    let side = side.min(SYMBOL_MOST * 5 / 2);
    let points = if side < FINGER { (side * 4 + 4) / 9 } else { side * 2 / 5 };
    let points = if side < FINGER { points.min(FINGER * 2 / 5) } else { points }.max(1);
    let is_mark = points < points_at(TextSize::Small)[USUAL_SETTING];
    SymbolStyle { points, weight: if is_mark { TextWeight::Semibold } else { TextWeight::Medium } }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SymbolStyle {
    pub points: u32,
    pub weight: TextWeight,
}

const FINGER: u32 = TARGET;
pub const SYMBOL_MOST: u32 = 34;

/// The settings for the size of text, from the smallest: seven, and five more for people who need large text.
pub const SETTINGS: usize = 12;
/// The one a phone comes with.
pub const USUAL_SETTING: usize = 3;

/// How large the system draws a size, in points, at each setting. In debug builds the app holds this against the system.
pub fn points_at(size: TextSize) -> [u32; SETTINGS] {
    match size {
        TextSize::Mark => [11, 11, 11, 11, 13, 15, 17, 20, 24, 29, 34, 40],
        TextSize::Small => [12, 12, 12, 13, 15, 17, 19, 23, 27, 33, 38, 44],
        TextSize::Compact => [12, 13, 14, 15, 17, 19, 21, 25, 30, 36, 42, 49],
        TextSize::Reading => [13, 14, 15, 16, 18, 20, 22, 26, 32, 38, 44, 51],
        TextSize::Body => [14, 15, 16, 17, 19, 21, 23, 28, 33, 40, 47, 53],
        TextSize::Large => [19, 20, 21, 22, 24, 26, 28, 34, 39, 44, 50, 56],
        TextSize::Figure => [25, 26, 27, 28, 30, 32, 34, 38, 43, 48, 53, 58],
    }
}

/// Narrower than this a Mac's window has text a step smaller, and from `WIDE` on a step larger. The window the app opens
/// lies between the two.
pub const NARROW: u32 = 1_000;
pub const WIDE: u32 = 1_800;
/// The largest of the seven settings that are not for people who need large text.
pub const LARGEST_USUAL_SETTING: usize = 6;

/// The setting for the text of a Mac's window, from its width in points and the setting the person has (`asked`). The
/// system's own text styles are a third smaller on a Mac than on a phone, and do not grow, so there the app draws the sizes
/// of `points_at`. Who asked for larger text never gets smaller text for the window's sake. A width of 0 is not known yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn setting_in_window(width: u32, asked: u32) -> u32 {
    let asked = asked.min(SETTINGS as u32 - 1);
    match width {
        1..NARROW if asked <= USUAL_SETTING as u32 => asked.saturating_sub(1),
        WIDE.. if asked < LARGEST_USUAL_SETTING as u32 => asked + 1,
        _ => asked,
    }
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn points(size: TextSize) -> Vec<u32> {
    points_at(size).to_vec()
}

// The colours.

/// How much of the ink there is in the quiet and the faint tone, in hundredths. They let what is behind them through, so
/// on a coloured bubble the grey takes on its colour. The second of each is for a person who asked for more contrast.
pub const QUIET: [u32; 2] = [62, 84];
pub const FAINT: [u32; 2] = [44, 62];

/// What is drawn in ink but is no text, from the faintest. All of it is a part of the ink, as the greys are, so there is
/// one scale and nothing on it is picked by hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Shade {
    /// The ground beside the main one, such as that of the project list.
    Side,
    /// Behind a small button, and behind the row that is open.
    Fill,
    /// The edge of a card. Its shadow and its ground say the same.
    Edge,
    /// A line that says something by itself, such as what came of a message. It has to be seen as a mark has.
    Branch,
}

/// How much of the ink each has, in hundredths, and for a person who asked for more contrast. Then an edge can be seen
/// without its shadow.
pub const fn shade(shade: Shade) -> [u32; 2] {
    match shade {
        Shade::Side => [3, 3],
        Shade::Fill => [6, 10],
        Shade::Edge => [12, FAINT[0]],
        Shade::Branch => FAINT,
    }
}

/// The same from 0 to 1.
#[cfg(not(kani))]
#[uniffi::export]
pub fn shade_strength(of: Shade, has_more_contrast: bool) -> f64 {
    f64::from(shade(of)[usize::from(has_more_contrast)]) / 100.0
}

/// How round a corner is, by what it is the corner of. What lies inside another shape near its corner follows it: the
/// outer corner less the distance between them, as `PICTURE_RADIUS` and `OPTION_RADIUS` do. Then the two run side by side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Corner {
    /// What reaches the edges of the screen, whose own corners it follows.
    Screen,
    /// A card, and the tile of a project.
    Card,
    /// What can be as low as one row: a bubble, a row that is open, a short menu. At that height its ends are round.
    Row,
    /// A picture among words.
    Picture,
}

#[cfg_attr(not(kani), uniffi::export)]
pub const fn corner(of: Corner) -> u32 {
    match of {
        Corner::Screen => 40,
        Corner::Card => CARD_RADIUS,
        Corner::Row => FINGER / 2,
        Corner::Picture => 12,
    }
}

/// Red, green and blue.
pub type Colour = [u32; 3];

/// Orange dark enough to be read on light, and bright on dark; then for more contrast.
pub const PROBLEM: [[Colour; 2]; 2] = [[[0xA3, 0x4A, 0x00], [0x7A, 0x36, 0x00]], [[0xFF, 0x9F, 0x0A], [0xFF, 0xE0, 0xB0]]];

/// The same for a dot or a symbol, which is seen at 3 to 1 and so can be a livelier orange than words.
pub const PROBLEM_MARK: [Colour; 2] = [[0xD9, 0x64, 0x00], [0xFF, 0x9F, 0x0A]];

/// Words among others that open something, on light and on dark, each then for more contrast: Tau's teal says so. The name
/// of a session stands on `Ground::Person`, a shade of the same teal, and a link to somewhere else has a line under it.
pub const LINK: [[Colour; 2]; 2] = [[[0x0A, 0x5C, 0x50], [0x04, 0x44, 0x3B]], [[0x9F, 0xEB, 0xDB], [0xD8, 0xFF, 0xF5]]];

/// What words stand on, on light and on dark. The app has them in its assets, because the system needs one of them before
/// the app runs, and `scripts/lint.sh` holds the two against each other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ground {
    Canvas,
    Card,
    /// Behind what the person said, and behind the name of a session: a shade of Tau's teal.
    Person,
    /// Behind what everybody else said.
    Assistant,
}

pub const fn ground(ground: Ground) -> [Colour; 2] {
    match ground {
        Ground::Canvas => [[0xF9, 0xF9, 0xF7], [0x12, 0x13, 0x13]],
        Ground::Card => [[0xFF, 0xFF, 0xFF], [0x1E, 0x20, 0x20]],
        Ground::Person => [[0xC7, 0xEE, 0xE4], [0x0E, 0x4F, 0x45]],
        Ground::Assistant => [[0xEB, 0xEB, 0xE8], [0x2A, 0x2C, 0x2C]],
    }
}

/// A colour on light and on dark, as `0xRRGGBB`.
#[cfg(not(kani))]
#[derive(Clone, Copy, Debug, uniffi::Record)]
pub struct Shades {
    pub light: u32,
    pub dark: u32,
}

#[cfg(not(kani))]
fn packed([red, green, blue]: Colour) -> u32 {
    red << 16 | green << 8 | blue
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn problem_shades(has_more_contrast: bool) -> Shades {
    let more = usize::from(has_more_contrast);
    Shades { light: packed(PROBLEM[0][more]), dark: packed(PROBLEM[1][more]) }
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn problem_mark_shades() -> Shades {
    Shades { light: packed(PROBLEM_MARK[0]), dark: packed(PROBLEM_MARK[1]) }
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn link_shades(has_more_contrast: bool) -> Shades {
    let more = usize::from(has_more_contrast);
    Shades { light: packed(LINK[0][more]), dark: packed(LINK[1][more]) }
}

/// How much of the ink a tone has, from 0 to 1.
#[cfg(not(kani))]
#[uniffi::export]
pub fn strength(tone: Tone, has_more_contrast: bool) -> f64 {
    let more = usize::from(has_more_contrast);
    match tone {
        Tone::Quiet => f64::from(QUIET[more]) / 100.0,
        Tone::Faint => f64::from(FAINT[more]) / 100.0,
        Tone::Ink | Tone::Problem | Tone::OnInk => 1.0,
    }
}

/// The light a part of a colour gives, for each value it can have, in hundred thousandths (sRGB, IEC 61966-2-1).
#[rustfmt::skip]
const LIGHT: [u32; 256] = [
    0, 30, 61, 91, 121, 152, 182, 212, 243, 273, 304, 335, 368, 402, 439, 478,
    518, 561, 605, 651, 700, 750, 802, 857, 913, 972, 1033, 1096, 1161, 1229, 1298, 1370,
    1444, 1521, 1600, 1681, 1764, 1850, 1938, 2029, 2122, 2217, 2315, 2416, 2519, 2624, 2732, 2843,
    2956, 3071, 3190, 3310, 3434, 3560, 3689, 3820, 3955, 4092, 4231, 4374, 4519, 4667, 4817, 4971,
    5127, 5286, 5448, 5613, 5781, 5951, 6125, 6301, 6480, 6663, 6848, 7036, 7227, 7421, 7619, 7819,
    8022, 8228, 8438, 8650, 8866, 9084, 9306, 9531, 9759, 9990, 10224, 10462, 10702, 10946, 11193, 11444,
    11697, 11954, 12214, 12477, 12744, 13014, 13287, 13563, 13843, 14126, 14413, 14703, 14996, 15293, 15593, 15896,
    16203, 16513, 16827, 17144, 17465, 17789, 18116, 18447, 18782, 19120, 19462, 19807, 20156, 20508, 20864, 21223,
    21586, 21953, 22323, 22697, 23074, 23455, 23840, 24228, 24620, 25016, 25415, 25818, 26225, 26636, 27050, 27468,
    27889, 28315, 28744, 29177, 29614, 30054, 30499, 30947, 31399, 31855, 32314, 32778, 33245, 33716, 34191, 34670,
    35153, 35640, 36131, 36625, 37124, 37626, 38133, 38643, 39157, 39676, 40198, 40724, 41254, 41789, 42327, 42869,
    43415, 43966, 44520, 45079, 45641, 46208, 46778, 47353, 47932, 48515, 49102, 49693, 50289, 50888, 51492, 52100,
    52712, 53328, 53948, 54572, 55201, 55834, 56471, 57112, 57758, 58408, 59062, 59720, 60383, 61050, 61721, 62396,
    63076, 63760, 64448, 65141, 65837, 66539, 67244, 67954, 68669, 69387, 70110, 70838, 71569, 72306, 73046, 73791,
    74540, 75294, 76052, 76815, 77582, 78354, 79130, 79910, 80695, 81485, 82279, 83077, 83880, 84687, 85499, 86316,
    87137, 87962, 88792, 89627, 90466, 91310, 92158, 93011, 93869, 94731, 95597, 96469, 97345, 98225, 99110, 100000,
];

/// The light of a colour, as WCAG 2.2 counts it, in units of 1e-9.
const fn luminance([red, green, blue]: Colour) -> u32 {
    2126 * LIGHT[red as usize] + 7152 * LIGHT[green as usize] + 722 * LIGHT[blue as usize]
}

/// The contrast of two colours in tenths, rounded down: 45 is the 4.5 to 1 that WCAG 2.2 asks for words.
pub const fn contrast(a: Colour, b: Colour) -> u32 {
    let (a, b) = (luminance(a) as u64 + 50_000_000, luminance(b) as u64 + 50_000_000);
    (if a > b { a * 10 / b } else { b * 10 / a }) as u32
}

/// Ink of some strength on a ground.
pub const fn over(ground: Colour, ink: u32, strength: u32) -> Colour {
    let mut mixed = ground;
    let mut part = 0;
    while part < 3 {
        mixed[part] = (ground[part] * (100 - strength) + ink * strength) / 100;
        part += 1;
    }
    mixed
}

// Whoever changes a colour so that words become hard to read cannot build the app.
const _: () = {
    let grounds = [Ground::Canvas, Ground::Card, Ground::Person, Ground::Assistant];
    let mut look = 0;
    while look < 2 {
        let ink = if look == 0 { 0 } else { 255 };
        let mut place = 0;
        while place < grounds.len() {
            let plain = ground(grounds[place])[look];
            // Words read at least 4.5 to 1, and 7 to 1 for a person who asked for more. A mark is seen at 3 to 1.
            assert!(contrast(over(plain, ink, QUIET[0]), plain) >= 45 && contrast(over(plain, ink, QUIET[1]), plain) >= 70);
            assert!(contrast(over(plain, ink, FAINT[0]), plain) >= 30 && contrast(over(plain, ink, FAINT[1]), plain) >= 45);
            assert!(contrast(PROBLEM[look][0], plain) >= 45 && contrast(PROBLEM[look][1], plain) >= 70);
            assert!(contrast(LINK[look][0], plain) >= 45 && contrast(LINK[look][1], plain) >= 70);
            // On a small button too. There is none in what the person said.
            if !matches!(grounds[place], Ground::Person) {
                assert!(contrast(PROBLEM_MARK[look], plain) >= 30);
                let filled = over(plain, ink, shade(Shade::Fill)[0]);
                assert!(contrast(over(filled, ink, QUIET[0]), filled) >= 45 && contrast(over(filled, ink, FAINT[0]), filled) >= 30);
                let filled = over(plain, ink, shade(Shade::Fill)[1]);
                assert!(contrast(over(filled, ink, QUIET[1]), filled) >= 70);
            }
            place += 1;
        }
        look += 1;
    }
    // Each shade is stronger than the one before, or as strong, and none weaker for a person who asked for more.
    let shades = [Shade::Side, Shade::Fill, Shade::Edge, Shade::Branch];
    let mut place = 0;
    while place < shades.len() {
        let here = shade(shades[place]);
        assert!(here[0] <= here[1]);
        assert!(place == 0 || (shade(shades[place - 1])[0] < here[0] && shade(shades[place - 1])[1] < here[1]));
        place += 1;
    }
    // A larger thing has rounder corners, and by enough to be seen. A bubble has those of a row.
    assert!(corner(Corner::Picture) + 4 <= corner(Corner::Row) && corner(Corner::Row) + 4 <= corner(Corner::Card));
    assert!(corner(Corner::Card) + 4 <= corner(Corner::Screen) && corner(Corner::Row) == BUBBLE_RADIUS);
    // The three tones can be told from each other.
    assert!(FAINT[0] + 15 <= QUIET[0] && QUIET[0] + 15 <= 100 && FAINT[1] + 15 <= QUIET[1] && QUIET[1] + 15 <= 100);
};
