//! Reads the overview of System Settings, and opens the one row that the person asked for.
//! Both need the permission to control apps. Without it the card only says the row in words.
use super::super::ax::{Attribute, Ax, LIST_LIMIT};
use super::In;
use crate::card::page::{Node, find, find_plus};
use crate::card::place;
use crate::model::{Point, Rect};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

impl Node for Ax {
    fn role(&self) -> String {
        self.text("AXRole").unwrap_or_default()
    }

    fn words(&self) -> Vec<String> {
        ["AXTitle", "AXDescription", "AXValue"]
            .iter()
            .filter_map(|name| match self.get(name) {
                Some(Attribute::Text(text)) => Some(text),
                _ => None,
            })
            .collect()
    }

    fn children(&self) -> Vec<Self> {
        self.elements("AXChildren")
    }

    fn can_press(&self) -> bool {
        self.actions().iter().any(|action| action == "AXPress")
    }

    fn rect(&self) -> Option<Rect> {
        Ax::rect(self)
    }
}

#[derive(Default)]
pub struct Seen {
    opening: u64,
    /// The page is open.
    there: bool,
    row: Option<Rect>,
    plus: Option<Rect>,
    pressed: bool,
}

pub struct Overview {
    send: Sender<In>,
    /// Fox may control every app.
    pub allowed: bool,
    /// Counts the openings, so that an answer about an earlier one is dropped.
    opening: u64,
    looking: bool,
    looked: Option<Instant>,
    /// The row is pressed once for each Allow. After that it is up to the person.
    pressed: bool,
    row: Option<Rect>,
    /// The button under the list of the page.
    plus: Option<Rect>,
}

impl Overview {
    pub const fn new(send: Sender<In>) -> Self {
        Self {
            send,
            allowed: false,
            opening: 0,
            looking: false,
            looked: None,
            pressed: false,
            row: None,
            plus: None,
        }
    }

    pub fn forget(&mut self) {
        self.opening += 1;
        (self.looked, self.pressed) = (None, false);
        self.moved();
    }

    /// The places do not count after the window moved.
    pub fn moved(&mut self) {
        (self.row, self.plus) = (None, None);
    }

    pub fn looked_since(&self, time: Duration) -> bool {
        self.looking || self.looked.is_some_and(|at| at.elapsed() < time)
    }

    /// An app that hangs must not hold the card, so this runs beside it.
    pub fn look(&mut self, pid: i32, names: Vec<String>, may_press: bool) {
        let press = may_press && !self.pressed;
        self.ask(move || read(pid, &names, press));
    }

    /// Where the + is. Its place depends on how many apps the list has.
    pub fn look_for_plus(&mut self, pid: i32) {
        self.ask(move || read_plus(pid));
    }

    fn ask(&mut self, read: impl FnOnce() -> Seen + Send + 'static) {
        self.looked = Some(Instant::now());
        if !self.allowed {
            self.moved();
            return;
        }
        self.looking = true;
        let (send, opening) = (self.send.clone(), self.opening);
        std::thread::spawn(move || {
            let _ = send.send(In::Page(Seen { opening, ..read() }));
        });
    }

    /// Whether the page itself is open.
    pub fn take(&mut self, seen: Seen) -> bool {
        self.looking = false;
        if seen.opening != self.opening {
            return false;
        }
        self.pressed |= seen.pressed;
        (self.row, self.plus) = (seen.row, seen.plus);
        seen.there
    }

    /// The middle of the row, when it is in sight.
    pub fn row_in(&self, window: Rect) -> Option<Point> {
        middle(self.row?, window)
    }

    pub fn plus_in(&self, window: Rect) -> Option<Point> {
        middle(self.plus?, window)
    }
}

fn middle(area: Rect, window: Rect) -> Option<Point> {
    let at = Point {
        x: area.x + area.width / 2.0,
        y: area.y + area.height / 2.0,
    };
    super::contains(window, at).then_some(at)
}

fn window(pid: i32) -> Option<Ax> {
    let app = Ax::app(pid);
    app.set_timeout(LIST_LIMIT);
    app.element("AXMainWindow")
        .or_else(|| app.elements("AXWindows").into_iter().next())
}

fn read_plus(pid: i32) -> Seen {
    let plus = window(pid).and_then(|window| {
        let pane = place::pane(Ax::rect(&window)?);
        find_plus(&window, pane)
    });
    Seen {
        plus,
        ..Seen::default()
    }
}

fn read(pid: i32, names: &[String], press: bool) -> Seen {
    let Some(window) = window(pid) else {
        return Seen::default();
    };
    if window
        .text("AXTitle")
        .is_some_and(|title| names.contains(&title))
    {
        return Seen {
            there: true,
            ..Seen::default()
        };
    }
    let Some(found) = find(&window, names) else {
        return Seen::default();
    };
    let pressed = press
        && found
            .press
            .is_some_and(|row| row.perform("AXPress").is_ok());
    Seen {
        row: found.rect,
        pressed,
        ..Seen::default()
    }
}

#[cfg(test)]
#[test]
fn the_row_is_pressed_once_for_each_allow_and_old_answers_do_not_count() {
    let (send, _inbox) = std::sync::mpsc::channel();
    let mut overview = Overview::new(send);
    let seen = |opening, there, pressed| Seen {
        opening,
        there,
        pressed,
        ..Seen::default()
    };
    overview.forget();
    assert!(!overview.take(seen(0, true, true)) && !overview.pressed);
    assert!(!overview.take(seen(1, false, true)) && overview.pressed);
    assert!(overview.take(seen(1, true, false)) && overview.pressed);
    let area = Rect {
        x: 552.0,
        y: 297.0,
        width: 21.0,
        height: 20.0,
    };
    let settings = Rect {
        x: 300.0,
        y: 96.0,
        width: 740.0,
        height: 625.0,
    };
    assert!(overview.plus_in(settings).is_none());
    overview.take(Seen {
        plus: Some(area),
        ..seen(1, false, false)
    });
    assert_eq!(overview.plus_in(settings).map(|at| at.y), Some(307.0));
    overview.moved();
    assert!(overview.plus_in(settings).is_none());
    overview.forget();
    assert!(!overview.pressed);
    // Without the permission nothing is read.
    overview.look(1, Vec::new(), true);
    assert!(!overview.looking);
}
