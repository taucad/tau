//! The list as a table for other programs (D1032). Nothing here decides: `protocol/bom_table.rs` writes each row.

use super::{BomEntry, BomList, BomStock};
use crate::protocol::{BOM_TABLE_START, BomLine, BomPlaced, PartWay, bom_row};

/// The list as comma-separated values, one row for each line.
#[uniffi::export]
pub fn bom_table(list: &BomList) -> Vec<u8> {
    let mut out = BOM_TABLE_START.to_vec();
    let mut row = |fields: [String; 12]| {
        let fields: Vec<&[u8]> = fields.iter().map(String::as_bytes).collect();
        bom_row(&fields, |byte| out.push(byte));
    };
    row(["List", "Name", "Count", "How", "Material", "Size", "Goes to", "Order number", "Link", "In a pack", "Packs", "Note"].map(str::to_owned));
    let number = |count: Option<u32>| count.map(|count| count.to_string()).unwrap_or_default();
    let text = |text: &Option<String>| text.clone().unwrap_or_default();
    let to = |to: &Option<String>, placed: BomPlaced| match placed {
        BomPlaced::Given => text(to),
        BomPlaced::Nobody | BomPlaced::Open => String::new(),
        BomPlaced::Missing => format!("{} (not in the project)", text(to)),
        BomPlaced::Unfit => format!("{} (does not make or sell this)", text(to)),
    };
    for entry in &list.entries {
        let BomEntry { title, count, line, way, material, is_assumed, size, trouble, package, .. } = entry;
        let part = match line {
            BomLine::Inside | BomLine::Buy => "To buy",
            BomLine::Make => "To make",
            BomLine::Unclear => "Not known how",
            BomLine::NotBuilt => "Not built",
        };
        let package = package.as_ref();
        let order = package.and_then(|package| package.mpn.clone());
        let material = material.as_ref().map(|material| if *is_assumed { format!("{material} (assumed)") } else { material.clone() });
        let size = [package.and_then(|package| package.designation.clone()), size.clone()].into_iter().flatten().collect::<Vec<_>>().join(", ");
        let note = [trouble.clone(), entry.note.clone()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        row([
            part.to_owned(),
            title.clone(),
            count.to_string(),
            way.map(PartWay::word).unwrap_or_default().to_owned(),
            material.unwrap_or_default(),
            size,
            to(&entry.to, entry.placed),
            entry.sku.clone().or(order).unwrap_or_default(),
            text(&entry.url),
            number(entry.pack),
            number(entry.packs),
            note,
        ]);
    }
    for stock in &list.stock {
        let BomStock { title, amount, count, .. } = stock;
        let (none, buy) = (String::new, "Material to buy".to_owned());
        row([buy, title.clone(), number(*count), none(), none(), amount.clone(), to(&stock.to, stock.placed), text(&stock.sku), text(&stock.url), none(), none(), text(&stock.note)]);
    }
    for extra in &list.extras {
        let none = String::new;
        row(["To buy".to_owned(), extra.name.clone(), number(extra.count), none(), none(), text(&extra.unit), to(&extra.to, extra.placed), text(&extra.sku), text(&extra.url), none(), none(), text(&extra.note)]);
    }
    out
}
