use crate::protocol::*;

/// Nobody is told that a report is private while there is a link, or while nobody knows. That a link shows an older one is
/// said only where it is so.
#[kani::proof]
fn private_is_said_only_when_it_is_known() {
    let word: ArtifactWord = kani::any();
    let stand = artifact_stand(word);
    if stand == ArtifactStand::Private {
        assert!(matches!(word, ArtifactWord::NoCloud | ArtifactWord::NoLink));
    }
    assert!((stand == ArtifactStand::LinkedOlder) == (word == ArtifactWord::Link { is_newest: Some(false) }));
    assert!((stand == ArtifactStand::NotKnown) == (word == ArtifactWord::NotKnown));
}

/// The list of what others may see leaves out only what surely nobody else sees. The whole list leaves out nothing.
#[kani::proof]
fn no_link_is_out_of_sight() {
    let (kind, word): (ArtifactKind, ArtifactWord) = (kani::any(), kani::any());
    if !is_on_shelf(kind, artifact_stand(word)) {
        assert!(kind == ArtifactKind::Linked && !matches!(word, ArtifactWord::Link { .. } | ArtifactWord::NotKnown));
    }
}

/// Every report of the device and everything Tau shows is in one line and only one, and what stands in one line is the
/// same report. An id is there once in each list, because both make it of the project and the folder.
#[kani::proof]
#[kani::unwind(8)]
fn every_artifact_has_one_line() {
    let (kept, shown): ([u8; 3], [u8; 3]) = (kani::any(), kani::any());
    let (reports, links) = (crate::any_below(4), crate::any_below(4));
    let (kept, shown) = (&kept[..reports], &shown[..links]);
    kani::assume(is_distinct(kept) && is_distinct(shown));
    let lines: [Option<ArtifactLine>; 6] = core::array::from_fn(|place| if place < reports + links { artifact_line(kept, shown, place) } else { None });

    if reports > 0 {
        let one = crate::any_below(reports);
        assert!(count(&lines, |line| line.kept == Some(one)) == 1);
    }
    if links > 0 {
        let one = crate::any_below(links);
        assert!(count(&lines, |line| line.shown == Some(one)) == 1);
    }
    let line = lines[crate::any_below(6)];
    if let Some(line) = line {
        assert!(line.kept.is_some() || line.shown.is_some());
        if let (Some(mine), Some(theirs)) = (line.kept, line.shown) {
            assert!(kept[mine] == shown[theirs]);
        }
    }
}

fn is_distinct(ids: &[u8]) -> bool {
    (0..ids.len()).all(|one| (one + 1..ids.len()).all(|other| ids[one] != ids[other]))
}

fn count(lines: &[Option<ArtifactLine>; 6], is_it: impl Fn(&ArtifactLine) -> bool) -> usize {
    lines.iter().flatten().filter(|line| is_it(line)).count()
}
