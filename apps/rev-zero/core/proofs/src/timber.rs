use crate::protocol::*;

fn any_market() -> TimberMarket {
    TIMBER_MARKETS[usize::from(kani::any::<u8>() % 3)]
}

fn near(a: u32, b: u32) -> bool {
    a.abs_diff(b) <= TIMBER_SLACK
}

fn is_one_of(sides: [u32; 3], other: [u32; 3]) -> bool {
    in_order(sides) == in_order(other)
}

/// The tables hold no size of nothing, the lengths and thicknesses go up, and a sheet is longer than it is wide.
#[kani::proof]
#[kani::unwind(21)]
fn the_stock_is_in_order() {
    let stock = any_market().stock();
    let at: usize = kani::any();
    kani::assume(at < stock.timbers.len());
    let timber = &stock.timbers[at];
    assert!(timber.thick > 0 && timber.thick <= timber.wide && !timber.lengths.is_empty());
    assert!(timber.lengths.windows(2).all(|two| two[0] < two[1]) && timber.lengths[0] > timber.wide);
    // No two are told apart only by less than wood moves.
    let other: usize = kani::any();
    kani::assume(other < stock.timbers.len() && other != at);
    assert!(!near(timber.thick, stock.timbers[other].thick) || !near(timber.wide, stock.timbers[other].wide));
    assert!(stock.sheets.windows(2).all(|two| two[0] + TIMBER_SLACK < two[1]) && stock.sheet.wide < stock.sheet.long);
}

/// A piece that is said to come from something that is sold does: it has that section, and is no longer than the longest that
/// there is. So nobody goes to the shop for a size that is not there.
#[kani::proof]
#[kani::unwind(21)]
#[kani::solver(cadical)]
fn a_piece_is_cut_only_from_what_is_sold() {
    let (sides, is_sheet, stock): ([u32; 3], bool, _) = (kani::any(), kani::any(), any_market().stock());
    match cut_from(sides, is_sheet, stock) {
        Some(TimberCut::Length { timber, long }) => {
            let timber = &stock.timbers[timber];
            let [a, b, c] = in_order(sides);
            let lies = |thick: u32, wide: u32| near(thick, timber.thick) && near(wide, timber.wide);
            assert!(!is_sheet && (long == c && lies(a, b) || long == b && lies(a, c) || long == a && lies(b, c)));
            assert!(long <= timber.lengths[timber.lengths.len() - 1] + TIMBER_SLACK);
        }
        Some(TimberCut::Ripped { timber, long }) => {
            let (timber, [thick, wide, longest]) = (&stock.timbers[timber], in_order(sides));
            assert!(!is_sheet && near(thick, timber.thick) && wide < timber.wide && long == longest);
            assert!(long <= timber.lengths[timber.lengths.len() - 1] + TIMBER_SLACK);
        }
        Some(TimberCut::Sheet { sheet, long, wide }) => {
            assert!(is_sheet && near(in_order(sides)[0], stock.sheets[sheet]) && is_one_of(sides, [in_order(sides)[0], wide, long]));
            assert!(wide <= stock.sheet.wide + TIMBER_SLACK && long <= stock.sheet.long + TIMBER_SLACK);
        }
        None => {}
    }
}

/// Whatever is sold, cut to any length that it comes in, is a piece that can be had, however it is turned.
#[kani::proof]
#[kani::unwind(21)]
#[kani::solver(cadical)]
fn what_is_sold_can_be_cut_to_length() {
    let stock = any_market().stock();
    let (at, long): (usize, u32) = (kani::any(), kani::any());
    kani::assume(at < stock.timbers.len());
    let timber = &stock.timbers[at];
    kani::assume(long > 0 && long <= timber.lengths[timber.lengths.len() - 1]);
    let sides = match kani::any::<u8>() % 3 {
        0 => [timber.thick, timber.wide, long],
        1 => [long, timber.thick, timber.wide],
        _ => [timber.wide, long, timber.thick],
    };
    assert!(matches!(cut_from(sides, false, stock), Some(TimberCut::Length { .. })));
}

/// No other market has more pieces of the model than the one that is taken.
#[kani::proof]
fn most_pieces_say_where_it_is_bought() {
    let (fitting, other): ([u32; 3], usize) = (kani::any(), kani::any());
    kani::assume(other < 3);
    let taken = market_for(fitting);
    let at = TIMBER_MARKETS.iter().position(|market| *market == taken).unwrap();
    assert!(fitting[at] > fitting[other] || fitting[at] == fitting[other] && (at <= other));
}

/// By induction, so for any number of pieces: what a board has given and the cuts between them never come to more than the
/// board, and the length that is bought holds all of it.
#[kani::proof]
#[kani::unwind(8)]
fn a_board_gives_no_more_than_it_has() {
    let (board, piece, most) = (Sawn { used: kani::any() }, kani::any::<u32>(), kani::any::<u32>());
    kani::assume(piece > 0);
    match board.with(piece, most) {
        Some(after) => {
            let between = if board.used == 0 { 0 } else { u64::from(KERF) };
            assert_eq!(u64::from(after.used), u64::from(board.used) + between + u64::from(piece));
            assert!(u64::from(after.used) <= u64::from(most) + u64::from(TIMBER_SLACK));
        }
        // A fresh one takes every piece that is no longer than it, so no piece is ever left without a board.
        None => assert!(board.used > 0 || piece > most),
    }
    let stock = any_market().stock();
    let at: usize = kani::any();
    kani::assume(at < stock.timbers.len());
    let lengths = stock.timbers[at].lengths;
    let used: u32 = kani::any();
    let bought = length_to_buy(used, lengths);
    assert!(bought.is_none_or(|bought| used <= bought + TIMBER_SLACK && lengths.contains(&bought)));
    assert!(bought.is_some() || used > lengths[lengths.len() - 1] + TIMBER_SLACK);
}

/// By induction, so for any number of pieces: each lies on its sheet, and none on another. `before` is any piece that was put
/// down earlier, and what is assumed of it is what this proves of the new one.
#[kani::proof]
fn pieces_on_a_sheet_never_overlap() {
    let size = any_market().stock().sheet;
    let row = SheetRow { sheet: kani::any(), from: kani::any(), wide: kani::any(), used: kani::any() };
    // A row lies on its sheet, and is as far used as the pieces in it reach.
    let holds = |row: SheetRow| row.wide <= size.wide && row.from <= size.wide - row.wide && row.used <= size.long + KERF && (row.wide > 0 || row == NO_ROW);
    let is_behind = |row: SheetRow, at: OnSheet, long: u32, wide: u32| {
        at.sheet < row.sheet
            || at.sheet == row.sheet
                && (at.across + wide + KERF <= row.from || at.across == row.from && wide <= row.wide && at.along + long + KERF <= row.used)
    };
    kani::assume(holds(row));
    let (long, wide): (u32, u32) = (kani::any(), kani::any());
    kani::assume(long > 0 && wide > 0 && row.sheet < u32::MAX);
    let Some((after, at)) = put_on_sheet(row, long, wide, size) else {
        assert!(long > size.long || wide > size.wide);
        return;
    };
    assert!(holds(after) && is_behind(after, at, long, wide));
    assert!(at.along <= size.long - long && at.across <= size.wide - wide);
    // A piece from before, which is on a sheet.
    let (before, its_long, its_wide): (OnSheet, u32, u32) = (OnSheet { sheet: kani::any(), along: kani::any(), across: kani::any() }, kani::any(), kani::any());
    kani::assume(row != NO_ROW && its_long <= size.long && its_wide <= size.wide);
    kani::assume(before.along <= size.long - its_long && before.across <= size.wide - its_wide);
    kani::assume(is_behind(row, before, its_long, its_wide));
    assert!(is_behind(after, before, its_long, its_wide));
    // There is room for the saw between them.
    let is_clear = before.sheet != at.sheet || before.along + its_long + KERF <= at.along || before.across + its_wide + KERF <= at.across;
    assert!(is_clear);
}
