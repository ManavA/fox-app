//! Which of the windows that System Settings shows over its page comes now. After + it first asks
//! whether the app may pass the protections, then lists points to read.
use crate::model::Rect;
use std::time::Duration;

/// One sheet goes before the next comes. After a longer time the person went back to the page.
const BETWEEN: Duration = Duration::from_millis(1_500);

/// A sheet hangs in the middle of the window that it belongs to.
pub fn is_sheet(window: Rect, settings: Rect) -> bool {
    let middle = |area: Rect| area.x + area.width / 2.0;
    window.width >= 240.0
        && window.height >= 120.0
        && window.width <= settings.width - 20.0
        && (middle(window) - middle(settings)).abs() <= 12.0
        && window.y >= settings.y
        && window.y < settings.y + settings.height / 2.0
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Sheet {
    #[default]
    None,
    /// The app may pass the protections.
    First,
    /// The points to read, and what follows.
    Later,
}

#[derive(Default)]
pub struct Sheets {
    now: Sheet,
    /// The first sheet once it stands still, and the last reading.
    first: Option<(u32, Rect)>,
    last: Option<(u32, Rect)>,
    gone: Option<Duration>,
}

impl Sheets {
    pub fn see(&mut self, now: Duration, seen: Option<(u32, Rect)>) -> Sheet {
        let still = self.last == seen;
        self.last = seen;
        let Some(sheet) = seen else {
            let since = *self.gone.get_or_insert(now);
            if now.saturating_sub(since) >= BETWEEN {
                (self.now, self.first) = (Sheet::None, None);
            }
            return self.now;
        };
        self.gone = None;
        match self.first {
            None => {
                self.now = Sheet::First;
                // It grows while it opens.
                self.first = still.then_some(sheet);
            }
            Some((number, area)) => {
                let same = number == sheet.0
                    && (area.width - sheet.1.width).abs() <= 2.0
                    && (area.height - sheet.1.height).abs() <= 2.0;
                if !same {
                    self.now = Sheet::Later;
                }
            }
        }
        self.now
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn only_a_window_in_the_middle_of_settings_is_a_sheet() {
        let settings = rect(300.0, 96.0, 630.0, 532.0);
        assert!(is_sheet(rect(385.0, 226.0, 460.0, 272.0), settings));
        for other in [
            settings,
            rect(520.0, 300.0, 200.0, 90.0),
            rect(700.0, 226.0, 300.0, 272.0),
            rect(385.0, 500.0, 460.0, 272.0),
        ] {
            assert!(!is_sheet(other, settings), "{other:?}");
        }
    }

    #[test]
    fn the_points_come_after_the_first_sheet_and_cancel_starts_over() {
        let ms = Duration::from_millis;
        let first = rect(385.0, 226.0, 460.0, 272.0);
        let mut sheets = Sheets::default();
        assert_eq!(sheets.see(ms(0), None), Sheet::None);
        // It opens in steps.
        let opening = rect(400.0, 226.0, 430.0, 200.0);
        for (at, area) in [(300, opening), (600, first), (900, first), (1_200, first)] {
            assert_eq!(sheets.see(ms(at), Some((7, area))), Sheet::First);
        }
        // A moved window is the same sheet.
        let moved = rect(485.0, 326.0, 460.0, 272.0);
        assert_eq!(sheets.see(ms(1_500), Some((7, moved))), Sheet::First);
        let mut other = Sheets::default();
        for at in [0, 300] {
            other.see(ms(at), Some((7, first)));
        }
        let points = rect(385.0, 226.0, 460.0, 420.0);
        assert_eq!(other.see(ms(600), Some((7, points))), Sheet::Later);

        // The next sheet can be another window, with nothing in between.
        assert_eq!(sheets.see(ms(1_800), None), Sheet::First);
        assert_eq!(sheets.see(ms(2_100), Some((8, first))), Sheet::Later);
        assert_eq!(sheets.see(ms(2_400), None), Sheet::Later);
        assert_eq!(sheets.see(ms(4_000), None), Sheet::None);
        assert_eq!(sheets.see(ms(4_300), Some((9, first))), Sheet::First);
    }
}
