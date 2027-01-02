//! Finds the one row of the overview of System Settings that leads to a page.
//! From macOS 27.3 the address of Full Disk Access opens only that overview.
use crate::model::Rect;

pub trait Node: Clone {
    fn role(&self) -> String;
    /// What it says itself, without its children.
    fn words(&self) -> Vec<String>;
    fn children(&self) -> Vec<Self>;
    fn can_press(&self) -> bool;
    fn rect(&self) -> Option<Rect>;
}

pub struct Found<N> {
    pub rect: Option<Rect>,
    /// Missing where only a person can open the row.
    pub press: Option<N>,
}

const DEEPEST: usize = 24;
const MOST: usize = 3_000;

/// Nothing where no row has exactly this name, or more than one has.
pub fn find<N: Node>(window: &N, names: &[String]) -> Option<Found<N>> {
    let mut hits = Vec::new();
    let mut left = MOST;
    search(window, names, None, DEEPEST, &mut left, &mut hits);
    (hits.len() == 1).then(|| hits.remove(0))
}

fn search<N: Node>(
    node: &N,
    names: &[String],
    around: Option<&N>,
    depth: usize,
    left: &mut usize,
    hits: &mut Vec<Found<N>>,
) {
    if depth == 0 || *left == 0 {
        return;
    }
    *left -= 1;
    let role = node.role();
    // A switch, a text field or the window itself is never the row, whatever it is called.
    let leads = matches!(role.as_str(), "AXButton" | "AXLink" | "AXRow" | "AXCell");
    let around = if leads && node.can_press() {
        Some(node)
    } else {
        around
    };
    if (leads || role == "AXStaticText") && node.words().iter().any(|word| names.contains(word)) {
        hits.push(Found {
            rect: around.unwrap_or(node).rect(),
            press: around.cloned(),
        });
        return;
    }
    for child in node.children() {
        search(&child, names, around, depth - 1, left, hits);
    }
}

/// What macOS calls the button that adds an app.
const ADD: [&str; 13] = [
    "+",
    "Add",
    "Hinzufügen",
    "Añadir",
    "Agregar",
    "Ajouter",
    "追加",
    "추가",
    "Dodaj",
    "Adicionar",
    "Добавить",
    "Lägg till",
    "添加",
];
const LARGEST_PLUS: f64 = 44.0;

/// The + under the list in `pane`. Known by its name, or as the left one of the two small buttons
/// that touch. Nothing where that is not certain.
pub fn find_plus<N: Node>(window: &N, pane: Rect) -> Option<Rect> {
    let mut small = Vec::new();
    let mut left = MOST;
    small_buttons(window, pane, DEEPEST, &mut left, &mut small);
    let mut named = small.iter().filter(|(_, named)| *named);
    if let Some((rect, _)) = named.next() {
        return named.next().is_none().then_some(*rect);
    }
    let touch = |a: Rect, b: Rect| {
        (a.y - b.y).abs() <= 3.0
            && (a.height - b.height).abs() <= 3.0
            && (-2.0..=12.0).contains(&(b.x - a.x - a.width))
    };
    let mut pairs = small
        .iter()
        .flat_map(|(a, _)| small.iter().map(move |(b, _)| (*a, *b)))
        .filter(|(a, b)| touch(*a, *b));
    let (plus, _) = pairs.next()?;
    pairs.next().is_none().then_some(plus)
}

fn small_buttons<N: Node>(
    node: &N,
    pane: Rect,
    depth: usize,
    left: &mut usize,
    found: &mut Vec<(Rect, bool)>,
) {
    if depth == 0 || *left == 0 {
        return;
    }
    *left -= 1;
    if matches!(
        node.role().as_str(),
        "AXButton" | "AXMenuButton" | "AXPopUpButton"
    ) {
        if let Some(rect) = node.rect().filter(|rect| {
            let (x, y) = (rect.x + rect.width / 2.0, rect.y + rect.height / 2.0);
            rect.width > 0.0
                && rect.height > 0.0
                && rect.width <= LARGEST_PLUS
                && rect.height <= LARGEST_PLUS
                && (pane.x..pane.x + pane.width).contains(&x)
                && (pane.y..pane.y + pane.height).contains(&y)
        }) {
            let named = node.words().iter().any(|word| {
                let word = word.trim().to_lowercase();
                ADD.iter().any(|name| name.to_lowercase() == word)
            });
            found.push((rect, named));
        }
        return;
    }
    for child in node.children() {
        small_buttons(&child, pane, depth - 1, left, found);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone)]
    struct Fake {
        role: &'static str,
        says: &'static str,
        press: bool,
        children: Vec<Fake>,
        at: Option<Rect>,
    }

    impl Node for Fake {
        fn role(&self) -> String {
            self.role.into()
        }
        fn words(&self) -> Vec<String> {
            vec![self.says.into()]
        }
        fn children(&self) -> Vec<Self> {
            self.children.clone()
        }
        fn can_press(&self) -> bool {
            self.press
        }
        fn rect(&self) -> Option<Rect> {
            self.at.or(Some(Rect {
                x: self.says.len() as f64,
                y: 0.0,
                width: 10.0,
                height: 10.0,
            }))
        }
    }

    fn node(role: &'static str, says: &'static str, children: Vec<Fake>) -> Fake {
        Fake {
            role,
            says,
            press: role != "AXStaticText" && role != "AXGroup" && role != "AXWindow",
            children,
            at: None,
        }
    }

    fn small(role: &'static str, says: &'static str, x: f64, y: f64) -> Fake {
        let at = Some(Rect {
            x,
            y,
            width: 21.0,
            height: 20.0,
        });
        Fake {
            at,
            ..node(role, says, vec![])
        }
    }

    const PANE: Rect = Rect {
        x: 544.0,
        y: 148.0,
        width: 484.0,
        height: 560.0,
    };

    #[test]
    fn the_plus_is_where_the_list_ends_and_not_at_the_foot_of_the_window() {
        for role in ["AXButton", "AXMenuButton", "AXPopUpButton"] {
            for y in [297.0, 340.0] {
                let list = vec![
                    small("AXButton", "", 505.0, 107.0),
                    small("AXButton", "", 527.0, 107.0),
                    small("AXSwitch", "Add", 880.0, 270.0),
                    small(role, "add", 552.0, y),
                    small("AXButton", "remove", 573.0, y),
                ];
                let found = find_plus(&overview(list), PANE).unwrap();
                assert_eq!((found.x, found.y), (552.0, y));
            }
        }
    }

    #[test]
    fn a_plus_without_a_name_is_the_left_of_two_that_touch() {
        let pair = |x, y| {
            vec![
                small("AXButton", "", x, y),
                small("AXButton", "", x + 22.0, y),
            ]
        };
        let found = find_plus(&overview(pair(552.0, 297.0)), PANE).unwrap();
        assert_eq!(found.x, 552.0);
        let twice = [pair(552.0, 297.0), pair(552.0, 400.0)].concat();
        assert!(find_plus(&overview(twice), PANE).is_none());
        let alone = vec![small("AXButton", "", 552.0, 297.0)];
        assert!(find_plus(&overview(alone), PANE).is_none());
        let two = vec![
            small("AXButton", "Add", 552.0, 297.0),
            small("AXButton", "Add", 552.0, 400.0),
        ];
        assert!(find_plus(&overview(two), PANE).is_none());
        // The buttons for back and forward touch too.
        assert!(find_plus(&overview(pair(505.0, 107.0)), PANE).is_none());
    }

    fn row(name: &'static str) -> Fake {
        node("AXButton", "", vec![node("AXStaticText", name, vec![])])
    }

    fn overview(rows: Vec<Fake>) -> Fake {
        node(
            "AXWindow",
            "Privacy & Security",
            vec![node("AXGroup", "", rows)],
        )
    }

    fn names() -> Vec<String> {
        vec!["Full Disk Access".into(), "Festplattenvollzugriff".into()]
    }

    #[test]
    fn the_row_with_exactly_this_name_is_the_one_to_press() {
        for name in ["Full Disk Access", "Festplattenvollzugriff"] {
            let window = overview(vec![row("Files & Folders"), row(name), row("Microphone")]);
            let press = find(&window, &names()).unwrap().press.unwrap();
            assert_eq!(press.role, "AXButton");
            assert_eq!(press.children[0].says, name);
        }
        let window = overview(vec![node("AXButton", "Full Disk Access", vec![])]);
        assert!(find(&window, &names()).unwrap().press.is_some());
    }

    #[test]
    fn a_switch_a_field_and_the_plus_are_never_it() {
        for role in ["AXCheckBox", "AXSwitch", "AXTextField", "AXMenuItem"] {
            let window = overview(vec![node(role, "Full Disk Access", vec![])]);
            assert!(find(&window, &names()).is_none(), "{role}");
        }
        let window = overview(vec![node("AXButton", "Add", vec![]), row("Microphone")]);
        assert!(find(&window, &names()).is_none());
        // A switch around the name does not count as the row either.
        let label = node("AXStaticText", "Full Disk Access", vec![]);
        let window = overview(vec![node("AXCheckBox", "", vec![label])]);
        assert!(find(&window, &names()).unwrap().press.is_none());
    }

    #[test]
    fn two_rows_or_a_part_of_the_name_are_no_answer() {
        let twice = overview(vec![row("Full Disk Access"), row("Full Disk Access")]);
        assert!(find(&twice, &names()).is_none());
        let part = overview(vec![row("About Full Disk Access"), row("Disk")]);
        assert!(find(&part, &names()).is_none());
    }

    #[test]
    fn a_name_that_nothing_can_press_still_has_a_place() {
        let window = overview(vec![node(
            "AXGroup",
            "",
            vec![node("AXStaticText", "Full Disk Access", vec![])],
        )]);
        let found = find(&window, &names()).unwrap();
        assert!(found.press.is_none() && found.rect.is_some());
    }
}
