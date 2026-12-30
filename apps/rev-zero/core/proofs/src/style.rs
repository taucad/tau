use crate::protocol::*;

/// From the loudest to the quietest of what can stand on a surface. A number a page is about stands alone.
const ORDER: [TextRole; 5] = [TextRole::Title, TextRole::Heading, TextRole::Name, TextRole::Words, TextRole::Detail];

fn is_ink(tone: Tone) -> bool {
    tone == Tone::Ink
}

/// What matters less is never larger, heavier or darker than what matters more, whatever size of text the person has set.
#[kani::proof]
fn importance_only_falls() {
    let surface: TextPlace = kani::any();
    let (more, less, setting) = (crate::any_below(ORDER.len()), crate::any_below(ORDER.len()), crate::any_below(SETTINGS));
    kani::assume(more < less);
    let (more, less) = (text_style(surface, ORDER[more], Standing::Usual), text_style(surface, ORDER[less], Standing::Usual));
    assert!(points_at(more.size)[setting] >= points_at(less.size)[setting]);
    assert!(more.weight >= less.weight);
    assert!(is_ink(more.tone) || !is_ink(less.tone));
}

/// Two sizes on one surface are the same or clearly apart. One point of difference looks like a mistake.
#[kani::proof]
fn no_two_sizes_nearly_match() {
    let (surface, one, other): (TextPlace, TextRole, TextRole) = (kani::any(), kani::any(), kani::any());
    let size = |role| points_at(text_style(surface, role, Standing::Usual).size)[USUAL_SETTING];
    assert!(size(one) == size(other) || size(one).abs_diff(size(other)) >= 2);
}

/// A surface has at most three sizes, besides a number that a page is about.
#[kani::proof]
fn a_surface_has_few_sizes() {
    let surface: TextPlace = kani::any();
    let roles: [TextRole; 4] = kani::any();
    kani::assume(roles.iter().all(|role| *role != TextRole::Figure));
    let sizes = roles.map(|role| text_style(surface, role, Standing::Usual).size);
    assert!((0..4).any(|a| (0..a).any(|b| sizes[a] == sizes[b])));
}

/// When a task begins or ends, or something goes wrong, no letter moves: only the colour says so.
#[kani::proof]
fn a_change_of_state_moves_nothing() {
    let (surface, role, before, after): (TextPlace, TextRole, Standing, Standing) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (before, after) = (text_style(surface, role, before), text_style(surface, role, after));
    assert!(before.size == after.size && before.weight == after.weight && before.has_even_digits == after.has_even_digits);
}

/// Nothing is louder than the title of its surface but the number a page is about.
#[kani::proof]
fn the_title_leads() {
    let (surface, role, setting): (TextPlace, TextRole, usize) = (kani::any(), kani::any(), crate::any_below(SETTINGS));
    kani::assume(role != TextRole::Figure);
    let (title, other) = (text_style(surface, TextRole::Title, Standing::Usual), text_style(surface, role, Standing::Usual));
    assert!(points_at(title.size)[setting] >= points_at(other.size)[setting] && title.weight >= other.weight);
}

/// Words are never as small as a mark, a detail can be told from the words it explains even where the smallest setting
/// draws both alike, and a faint tone is for marks only.
#[kani::proof]
fn words_can_be_read() {
    let (surface, role, standing): (TextPlace, TextRole, Standing) = (kani::any(), kani::any(), kani::any());
    let style = text_style(surface, role, standing);
    assert!(style.size > TextSize::Mark && style.tone != Tone::Faint);
    let (words, detail) = (text_style(surface, TextRole::Words, Standing::Usual), text_style(surface, TextRole::Detail, Standing::Usual));
    assert!(detail.size < words.size && detail.tone != words.tone);
}

/// A mark is smaller than the words beside it, at every setting, or as small as anything gets.
#[kani::proof]
fn a_mark_follows_its_words() {
    let (size, setting): (TextSize, usize) = (kani::any(), crate::any_below(SETTINGS));
    let mark = mark_beside(size);
    assert!(mark < size || size == TextSize::Mark);
    assert!(points_at(mark)[setting] <= points_at(size)[setting]);
}

/// A symbol alone leaves at least half of what it stands in free, and a larger place never has a smaller symbol. The
/// smallest thing a finger is asked to hit has one the size of the words on a page, in the weight of an action.
#[kani::proof]
fn a_symbol_has_room() {
    let (side, larger): (u32, u32) = (kani::any(), kani::any());
    kani::assume(side >= 2 && larger >= side);
    let (symbol, on_larger, on_button) = (symbol_in(side), symbol_in(larger), symbol_in(TARGET));
    assert!(symbol.points >= 1 && symbol.points <= side / 2 && symbol.points <= SYMBOL_MOST);
    assert!(on_larger.points >= symbol.points && on_larger.weight <= symbol.weight);
    assert!(on_button.points == points_at(TextSize::Body)[USUAL_SETTING] && on_button.weight == TextWeight::Medium);
}

/// A larger window never has smaller text, nor has a person who asked for larger text. Nobody who asked for more than usual
/// gets less than that, and the step is never more than one.
#[kani::proof]
fn a_window_and_a_wish_only_enlarge() {
    let (width, wider, asked, more): (u32, u32, u32, u32) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(0 < width && width <= wider && asked <= more);
    let setting = setting_in_window(width, asked);
    assert!(setting <= setting_in_window(wider, asked) && setting <= setting_in_window(width, more));
    let held = asked.min(SETTINGS as u32 - 1);
    assert!((setting as usize) < SETTINGS && setting.abs_diff(held) <= 1);
    assert!(setting >= held || held <= USUAL_SETTING as u32);
    assert!(setting_in_window(0, asked) == held);
}

/// In a window of any width, for a person who set nothing, words are at least the 13 points that are usual on a Mac, and
/// what explains them 12. Two sizes on one surface are still the same or clearly apart, and a title still leads.
#[kani::proof]
fn text_in_a_window_can_be_read() {
    let (surface, one, other): (TextPlace, TextRole, TextRole) = (kani::any(), kani::any(), kani::any());
    let setting = setting_in_window(kani::any(), USUAL_SETTING as u32) as usize;
    let size = |role| points_at(text_style(surface, role, Standing::Usual).size)[setting];
    assert!(size(TextRole::Words) >= 13 && size(one) >= 12);
    assert!(size(one) == size(other) || size(one).abs_diff(size(other)) >= 2);
    assert!(one == TextRole::Figure || size(TextRole::Title) >= size(one));
}
