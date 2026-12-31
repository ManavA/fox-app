//! Where the card, the drop area and the flight of the icon go. Points from the top left of the
//! first display, as macOS reports windows.
use crate::model::{Point, Rect};

pub const GAP: f64 = 14.0;
/// The part of System Settings beside its list of pages.
const SIDEBAR: f64 = 232.0;
/// The bar with the page's name.
const TITLE_BAR: f64 = 52.0;
const PANE_INSET: f64 = 12.0;
/// From the left edge of the list and from the bottom edge of the window.
const PLUS: (f64, f64) = (17.0, 11.5);
/// The room that the line leaves free around the button.
pub const PLUS_RADIUS: f64 = 15.0;
const POINTER_LEAN: f64 = 64.0;
const POINTER_RISE: f64 = 24.0;
const CARD_CORNER: f64 = 28.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Display {
    pub frame: Rect,
    /// Without the menu bar and the Dock.
    pub free: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub at: Point,
    pub side: Side,
}

fn shared(left: Rect, right: Rect) -> f64 {
    let width = (left.x + left.width).min(right.x + right.width) - left.x.max(right.x);
    let height = (left.y + left.height).min(right.y + right.height) - left.y.max(right.y);
    width.max(0.0) * height.max(0.0)
}

/// The display that shows most of `window`.
pub fn display_of(window: Rect, displays: &[Display]) -> Option<Display> {
    displays
        .iter()
        .copied()
        .max_by(|a, b| shared(window, a.frame).total_cmp(&shared(window, b.frame)))
}

/// Beside `settings`, tops aligned. `now` keeps its side as long as it has room there, so that the
/// card does not jump while the window moves.
pub fn beside(
    settings: Rect,
    card: (f64, f64),
    displays: &[Display],
    now: Option<Side>,
) -> Option<Place> {
    let Display { free, .. } = display_of(settings, displays)?;
    let (width, height) = card;
    let right = settings.x + settings.width + GAP;
    let left = settings.x - GAP - width;
    let room = |side| match side {
        Side::Right => free.x + free.width - (right + width),
        Side::Left => left - free.x,
    };
    let first = now.unwrap_or(Side::Right);
    let second = match first {
        Side::Left => Side::Right,
        Side::Right => Side::Left,
    };
    let side = if room(first) >= 0.0 || (room(second) < 0.0 && room(first) >= room(second)) {
        first
    } else {
        second
    };
    let x = match side {
        Side::Right => right,
        Side::Left => left,
    };
    let within = |value: f64, start: f64, length: f64, size: f64| {
        value.min(start + length - size).max(start)
    };
    Some(Place {
        at: Point {
            x: within(x, free.x, free.width, width).round(),
            y: within(settings.y, free.y, free.height, height).round(),
        },
        side,
    })
}

/// Beside `settings` with the feet aligned, next to the button under the list.
pub fn beside_foot(
    settings: Rect,
    card: (f64, f64),
    displays: &[Display],
    now: Option<Side>,
) -> Option<Place> {
    let Display { free, .. } = display_of(settings, displays)?;
    let mut place = beside(settings, card, displays, now)?;
    place.at.y = (settings.y + settings.height - card.1)
        .min(free.y + free.height - card.1)
        .max(free.y)
        .round();
    Some(place)
}

/// Under `settings`, in the middle of its list. Nothing when the display has no room there.
pub fn below(settings: Rect, card: (f64, f64), displays: &[Display]) -> Option<Point> {
    let Display { free, .. } = display_of(settings, displays)?;
    let (width, height) = card;
    let list = pane(settings);
    let y = (settings.y + settings.height + GAP).round();
    if y < free.y || y + height > free.y + free.height {
        return None;
    }
    let x = list.x + (list.width - width) / 2.0;
    Some(Point {
        x: x.min(free.x + free.width - width).max(free.x).round(),
        y,
    })
}

/// The list of apps, which takes the icon.
pub fn pane(settings: Rect) -> Rect {
    let sidebar = SIDEBAR.min(settings.width / 3.0);
    Rect {
        x: settings.x + sidebar + PANE_INSET,
        y: settings.y + TITLE_BAR,
        width: settings.width - sidebar - PANE_INSET * 2.0,
        height: settings.height - TITLE_BAR - PANE_INSET,
    }
}

/// The button under the list that adds an app. It stays at the bottom edge of the window.
pub fn plus(settings: Rect) -> Point {
    let list = pane(settings);
    Point {
        x: list.x + PLUS.0,
        y: settings.y + settings.height - PLUS.1,
    }
}

/// The line from the card to the “+”: its start at the edge of the card, its bend and its end.
pub fn pointer(card: Rect, plus: Point) -> [Point; 3] {
    let start = if card.y > plus.y {
        Point {
            x: (plus.x + POINTER_LEAN).clamp(card.x + CARD_CORNER, card.x + card.width / 2.0),
            y: card.y,
        }
    } else {
        Point {
            x: if card.x > plus.x {
                card.x
            } else {
                card.x + card.width
            },
            y: (plus.y - POINTER_RISE)
                .clamp(card.y + CARD_CORNER, card.y + card.height - CARD_CORNER),
        }
    };
    let bend = if card.y > plus.y {
        Point {
            x: start.x,
            y: plus.y + (start.y - plus.y) * 0.3,
        }
    } else {
        Point {
            x: plus.x + (start.x - plus.x).signum() * POINTER_LEAN,
            y: plus.y - POINTER_RISE - 6.0,
        }
    };
    let (dx, dy) = (bend.x - plus.x, bend.y - plus.y);
    let far = dx.hypot(dy).max(1.0);
    let end = Point {
        x: plus.x + dx / far * PLUS_RADIUS,
        y: plus.y + dy / far * PLUS_RADIUS,
    };
    [start, bend, end]
}

/// The arc of the icon: its start, the point it bends towards, and its end in the list.
pub fn flight(icon: Point, pane: Rect) -> [Point; 3] {
    let end = Point {
        x: pane.x + pane.width / 2.0,
        y: pane.y + (pane.height * 0.4).min(180.0),
    };
    let rise = ((end.x - icon.x).abs() * 0.3).clamp(40.0, 140.0);
    let bend = Point {
        x: icon.x + (end.x - icon.x) * 0.4,
        y: icon.y.min(end.y) - rise,
    };
    [icon, bend, end]
}

/// Whether so much of `window` lies under other windows that a card beside it makes no sense.
pub fn is_covered(window: Rect, above: &[Rect]) -> bool {
    const CELLS: usize = 12;
    let mut hidden = 0;
    for column in 0..CELLS {
        for row in 0..CELLS {
            let part = |cell: usize| (cell as f64 + 0.5) / CELLS as f64;
            let x = window.x + window.width * part(column);
            let y = window.y + window.height * part(row);
            hidden += usize::from(above.iter().any(|other| {
                x >= other.x
                    && x < other.x + other.width
                    && y >= other.y
                    && y < other.y + other.height
            }));
        }
    }
    hidden * 10 >= CELLS * CELLS * 6
}

#[cfg(test)]
mod tests {
    use super::*;

    const CARD: (f64, f64) = (320.0, 480.0);

    const fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn display(x: f64, width: f64, height: f64) -> Display {
        Display {
            frame: rect(x, 0.0, width, height),
            free: rect(x, 25.0, width, height - 25.0 - 70.0),
        }
    }

    fn place(settings: Rect, displays: &[Display], now: Option<Side>) -> (f64, f64, Side) {
        let Place { at, side } = beside(settings, CARD, displays, now).unwrap();
        (at.x, at.y, side)
    }

    #[test]
    fn stands_right_with_the_tops_aligned_and_left_without_room() {
        let one = [display(0.0, 1_600.0, 1_000.0)];
        let middle = rect(400.0, 100.0, 720.0, 600.0);
        assert_eq!(place(middle, &one, None), (1_134.0, 100.0, Side::Right));
        let far = rect(700.0, 100.0, 720.0, 600.0);
        assert_eq!(place(far, &one, None), (366.0, 100.0, Side::Left));
    }

    #[test]
    fn lies_under_the_list_and_only_where_it_fits() {
        let one = [display(0.0, 1_600.0, 1_000.0)];
        let card = (380.0, 190.0);
        let settings = rect(400.0, 60.0, 720.0, 600.0);
        let at = below(settings, card, &one).unwrap();
        let list = pane(settings);
        assert_eq!(at.y, 674.0);
        assert!((at.x + 190.0 - (list.x + list.width / 2.0)).abs() <= 1.0);
        let edge = below(rect(1_200.0, 60.0, 720.0, 600.0), card, &one).unwrap();
        assert_eq!(edge.x, 1_220.0);
        assert_eq!(below(rect(400.0, 200.0, 720.0, 600.0), card, &one), None);
        assert_eq!(below(settings, card, &[]), None);
    }

    #[test]
    fn the_small_card_stands_at_the_foot_of_settings() {
        let one = [display(0.0, 1_600.0, 1_000.0)];
        let card = (380.0, 170.0);
        let place = beside_foot(rect(400.0, 200.0, 720.0, 600.0), card, &one, None).unwrap();
        assert_eq!((place.at.x, place.at.y), (1_134.0, 630.0));
        let low = beside_foot(rect(400.0, 500.0, 720.0, 600.0), card, &one, None).unwrap();
        assert_eq!(low.at.y, 760.0);
    }

    #[test]
    fn keeps_its_side_while_that_has_room() {
        let one = [display(0.0, 1_600.0, 1_000.0)];
        let middle = rect(400.0, 100.0, 720.0, 600.0);
        assert_eq!(place(middle, &one, Some(Side::Left)).2, Side::Left);
        let near = rect(200.0, 100.0, 720.0, 600.0);
        assert_eq!(place(near, &one, Some(Side::Left)).2, Side::Right);
    }

    #[test]
    fn stays_on_the_screen_on_the_roomier_side_when_neither_fits() {
        let small = [display(0.0, 1_000.0, 700.0)];
        let wide = rect(150.0, 300.0, 720.0, 380.0);
        assert_eq!(place(wide, &small, None), (0.0, 150.0, Side::Left));
        assert_eq!(
            place(rect(100.0, 0.0, 720.0, 380.0), &small, None),
            (680.0, 25.0, Side::Right)
        );
    }

    #[test]
    fn moves_to_the_display_that_shows_most_of_settings() {
        let two = [
            display(0.0, 1_440.0, 900.0),
            display(1_440.0, 1_920.0, 1_080.0),
        ];
        let across = rect(1_300.0, 80.0, 720.0, 600.0);
        assert_eq!(place(across, &two, None), (2_034.0, 80.0, Side::Right));
        let left = rect(-1_500.0, 80.0, 720.0, 600.0);
        let beside_main = [
            display(0.0, 1_440.0, 900.0),
            display(-1_920.0, 1_920.0, 1_080.0),
        ];
        assert_eq!(place(left, &beside_main, None), (-766.0, 80.0, Side::Right));
        assert_eq!(beside(across, CARD, &[], None), None);
    }

    #[test]
    fn the_icon_rises_and_ends_in_the_list_from_either_side() {
        let settings = rect(400.0, 100.0, 720.0, 600.0);
        let list = pane(settings);
        for icon in [
            Point {
                x: 1_300.0,
                y: 180.0,
            },
            Point { x: 200.0, y: 500.0 },
        ] {
            let [start, bend, end] = flight(icon, list);
            assert_eq!(start, icon);
            assert!(bend.y < start.y.min(end.y));
            assert!(end.x > list.x && end.x < list.x + list.width);
            assert!(end.y > list.y && end.y < list.y + list.height);
        }
    }

    #[test]
    fn the_line_leaves_the_card_and_stops_before_the_plus() {
        let settings = rect(694.0, 665.0, 736.0, 622.0);
        let button = plus(settings);
        assert!((button.x - 955.5).abs() <= 1.0 && (button.y - 1_276.0).abs() <= 1.0);
        for card in [
            rect(1_444.0, 1_117.0, 380.0, 170.0),
            rect(300.0, 665.0, 380.0, 170.0),
            rect(1_000.0, 1_301.0, 380.0, 170.0),
        ] {
            let [start, bend, end] = pointer(card, button);
            assert!(start.x >= card.x && start.x <= card.x + card.width);
            assert!(start.y >= card.y && start.y <= card.y + card.height);
            let left = (end.x - button.x).hypot(end.y - button.y);
            assert!((left - PLUS_RADIUS).abs() < 0.01);
            assert!((bend.x - button.x).hypot(bend.y - button.y) > left);
        }
    }

    #[test]
    fn counts_as_covered_from_about_60_percent() {
        let window = rect(0.0, 0.0, 700.0, 600.0);
        assert!(!is_covered(window, &[rect(0.0, 0.0, 350.0, 600.0)]));
        assert!(is_covered(window, &[rect(0.0, 0.0, 460.0, 600.0)]));
        // Two windows on the same place hide no more than one.
        let half = rect(0.0, 0.0, 350.0, 600.0);
        assert!(!is_covered(window, &[half, half]));
        assert!(is_covered(window, &[half, rect(350.0, 0.0, 350.0, 300.0)]));
    }
}
