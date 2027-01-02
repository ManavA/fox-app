//! What the permission card does and shows, apart from drawing. Times count from its opening.
use super::sheet::Sheet;
use std::time::Duration;

/// Long enough to see the last row turn green.
const SHOW_LAST: Duration = Duration::from_millis(700);
/// By then a person has typed a password and found the switch.
const OFFER_RESTART: Duration = Duration::from_secs(25);
/// With nothing done on the page. macOS lets the person read and confirm several points.
const MISSING: Duration = Duration::from_secs(90);
/// System Settings may be gone for a moment while it changes its page.
const SETTINGS_GONE: Duration = Duration::from_millis(1_500);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    /// The app goes into a list in System Settings.
    List,
    /// The system asks the person. After a no it never asks again, and its page has a switch.
    Question,
}

#[derive(Clone, Debug)]
pub struct Row {
    pub id: String,
    pub way: Way,
    pub granted: bool,
    /// The answer to the system's question was no.
    pub refused: bool,
    /// The card does not wait for it.
    pub optional: bool,
    /// The icon went into its list, but macOS has not confirmed it.
    pub tried: bool,
    /// Asking macOS put the app into this list, so only its switch is left.
    pub listed: bool,
    /// Allowed for some apps only.
    pub part: bool,
    /// Its address opens only the overview, where the person chooses its row.
    pub chooses: bool,
    /// macOS asks in a sheet whether the app may pass its protections.
    pub guarded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event<'a> {
    Grant(&'a str),
    /// The person agreed that System Settings may quit for this.
    Anew(&'a str),
    /// The page itself is open, and not only the overview that leads to it.
    Confirmed,
    /// The person does something in System Settings, or macOS asks them something.
    Active,
    Read {
        id: &'a str,
        granted: bool,
    },
    Part {
        id: &'a str,
        part: bool,
    },
    Refused(&'a str),
    /// `covered`: other windows hide most of it.
    Settings {
        open: bool,
        covered: bool,
    },
    Picker(Picker),
    Sheet(Sheet),
    PickedUp,
    Dropped {
        taken: bool,
    },
    MovedByPerson,
    Tick,
}

/// The window that chooses an app. From macOS 27.3 the list itself takes no icons.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Picker {
    NotNeeded,
    Closed,
    Open,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Do<'a> {
    OpenPage(&'a str),
    /// The same after System Settings quit. One that runs for long can know an older app at this path.
    OpenAnew(&'a str),
    AskSystem(&'a str),
    /// Close this card, and System Settings when the card opened it.
    End {
        close_settings: bool,
    },
    /// The person closed System Settings, and this card has no buttons to open it again.
    GiveUp,
}

/// The one highlighted line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Line {
    /// Choose the page in the overview.
    Choose,
    Drag,
    /// Press + below the list, which opens the picker.
    Plus,
    /// The sheet that asks whether the app may pass the protections.
    Bypass,
    /// The picker has the app and waits for its button.
    Add,
    /// The icon is in the list. macOS may ask for a password, or want the switch.
    Confirm,
    Answer,
    Switch,
    /// Allowed for some apps only.
    Part,
    /// Nothing came for a long time.
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Look {
    pub shown: bool,
    pub line: Option<Line>,
    /// A copy of the icon shows the way into the list.
    pub flight: bool,
    /// Everything but the card and the list is dark.
    pub dark: bool,
    pub follows: bool,
    pub offers_restart: bool,
}

impl Look {
    /// The line is about one place in System Settings: a row of the overview, or the +.
    pub const fn points(self) -> bool {
        self.shown && matches!(self.line, Some(Line::Plus | Line::Choose))
    }
}

pub struct Flow {
    rows: Vec<Row>,
    active: Option<usize>,
    focus: Option<String>,
    settings: bool,
    covered: bool,
    picker: Picker,
    sheet: Sheet,
    /// System Settings was closed when the card first opened a page.
    opened_settings: bool,
    dragging: bool,
    dropped: Option<Duration>,
    /// The page opened, or something happened on it.
    waits: Option<Duration>,
    moved: bool,
    all_since: Option<Duration>,
    ended: bool,
    /// Its lists take no icons, so the way begins with + before System Settings is open.
    plus_first: bool,
    /// The card ends when the person closes the page that it opened.
    needs_settings: bool,
    page_seen: bool,
    settings_gone: Option<Duration>,
    confirmed: bool,
}

impl Flow {
    pub fn new(rows: Vec<Row>) -> Self {
        Self {
            rows,
            active: None,
            focus: None,
            settings: false,
            covered: false,
            picker: Picker::NotNeeded,
            sheet: Sheet::None,
            opened_settings: false,
            dragging: false,
            dropped: None,
            waits: None,
            moved: false,
            all_since: None,
            ended: false,
            plus_first: false,
            needs_settings: false,
            page_seen: false,
            settings_gone: None,
            confirmed: false,
        }
    }

    pub fn starts_with_plus(&mut self) {
        self.plus_first = true;
    }

    pub fn ends_with_settings(&mut self) {
        self.needs_settings = true;
    }

    /// The desktop app knows that nothing is left to do.
    pub fn finish(&mut self) -> Do<'_> {
        self.ended = true;
        Do::End {
            close_settings: self.opened_settings && self.settings,
        }
    }

    pub fn focus(&mut self, id: Option<String>) {
        self.focus = id;
    }

    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    /// The first row that is missing. Its button stands out. One that macOS does not confirm
    /// goes to the end, so that it does not hold up the others.
    pub fn next(&self) -> Option<&Row> {
        self.rows
            .iter()
            .filter(|row| !row.granted && !row.optional)
            .min_by_key(|row| (self.focus.as_ref() != Some(&row.id), row.tried))
    }

    /// The row that the words are about.
    pub fn led(&self) -> Option<&Row> {
        self.open().or_else(|| self.next())
    }

    /// The row whose page is open for long with nothing done and no grant. Only the lists that
    /// take no icons need this: an older one shows the app after the drop.
    pub fn missing(&self, now: Duration) -> Option<&str> {
        let since = self
            .waits
            .filter(|_| self.plus_first && self.picker != Picker::Open)?;
        self.open()
            .filter(|row| {
                row.way == Way::List
                    && !row.part
                    && !row.listed
                    && now.saturating_sub(since) >= MISSING
            })
            .map(|row| row.id.as_str())
    }

    fn open(&self) -> Option<&Row> {
        self.active
            .map(|index| &self.rows[index])
            .filter(|row| !row.granted)
    }

    pub fn on(&mut self, now: Duration, event: Event) -> Option<Do<'_>> {
        match event {
            Event::Grant(id) | Event::Anew(id) => {
                let anew = matches!(event, Event::Anew(_));
                let index = self.rows.iter().position(|row| row.id == id)?;
                if self.rows[index].granted {
                    return None;
                }
                self.focus = None;
                self.active = Some(index);
                self.dropped = None;
                self.waits = Some(now);
                self.page_seen = false;
                self.settings_gone = None;
                // A person who asks for the next page wants the card there.
                self.moved = false;
                self.confirmed = false;
                let row = &self.rows[index];
                if row.way == Way::Question && !row.refused {
                    return Some(Do::AskSystem(&row.id));
                }
                self.opened_settings |= anew || !self.settings;
                return Some(if anew {
                    Do::OpenAnew(&row.id)
                } else {
                    Do::OpenPage(&row.id)
                });
            }
            Event::Part { id, part } => {
                let row = self.rows.iter_mut().find(|row| row.id == id)?;
                row.part = part;
            }
            Event::Refused(id) => {
                let index = self.rows.iter().position(|row| row.id == id)?;
                let first = !std::mem::replace(&mut self.rows[index].refused, true);
                if first && self.active == Some(index) {
                    self.opened_settings |= !self.settings;
                    return Some(Do::OpenPage(&self.rows[index].id));
                }
            }
            Event::Read { id, granted } => {
                let row = self.rows.iter_mut().find(|row| row.id == id)?;
                let was = std::mem::replace(&mut row.granted, granted);
                if self.next().is_some() || self.open().is_some() {
                    self.all_since = None;
                } else if granted && !was {
                    self.all_since = Some(now);
                }
            }
            Event::Settings { open, covered } => {
                self.settings = open;
                self.page_seen |= open && self.active.is_some();
                self.settings_gone = if open || !self.page_seen {
                    None
                } else {
                    self.settings_gone.or(Some(now))
                };
                self.covered = covered;
            }
            Event::Confirmed => self.confirmed = true,
            Event::Active => self.waits = self.waits.and(Some(now)),
            Event::Picker(picker) => {
                if self.picker == Picker::Open {
                    self.waits = self.waits.and(Some(now));
                }
                // Only the page itself has the + that opens it.
                self.confirmed |= picker == Picker::Open;
                self.picker = picker;
            }
            Event::Sheet(sheet) => {
                // It comes only from the page itself.
                self.confirmed |= sheet != Sheet::None && self.active.is_some();
                if sheet != self.sheet {
                    self.waits = self.waits.and(Some(now));
                }
                self.sheet = sheet;
            }
            Event::PickedUp => self.dragging = true,
            Event::Dropped { taken } => {
                self.dragging = false;
                if taken {
                    self.dropped = Some(now);
                    self.waits = Some(now);
                    if let Some(index) = self.active {
                        self.rows[index].tried = true;
                    }
                }
            }
            Event::MovedByPerson => self.moved = true,
            Event::Tick => {
                if self.needs_settings
                    && !self.ended
                    && !self.dragging
                    // macOS asks some questions itself. They need no page.
                    && self
                        .open()
                        .is_some_and(|row| row.way == Way::List || row.refused)
                    && self
                        .settings_gone
                        .is_some_and(|since| now.saturating_sub(since) >= SETTINGS_GONE)
                {
                    self.ended = true;
                    return Some(Do::GiveUp);
                }
                if !self.ended
                    && self
                        .all_since
                        .is_some_and(|since| now.saturating_sub(since) >= SHOW_LAST)
                {
                    self.ended = true;
                    return Some(Do::End {
                        close_settings: self.opened_settings && self.settings,
                    });
                }
            }
        }
        None
    }

    pub fn look(&self, now: Duration) -> Look {
        let open = self.open();
        let list_left = self
            .rows
            .iter()
            .any(|row| row.way == Way::List && !row.granted);
        let line = match open {
            Some(row) if row.way == Way::Question && row.refused => Some(Line::Switch),
            Some(row) if row.way == Way::Question => Some(Line::Answer),
            Some(row) if row.part => Some(Line::Part),
            Some(row) if row.guarded && self.sheet == Sheet::First => Some(Line::Bypass),
            Some(row) if row.guarded && self.sheet == Sheet::Later => Some(Line::Confirm),
            Some(_) if self.missing(now).is_some() => Some(Line::Missing),
            Some(_) if self.dropped.is_some() && self.picker == Picker::Open => Some(Line::Add),
            Some(_) if self.dropped.is_some() => Some(Line::Confirm),
            Some(row) if row.listed && self.picker != Picker::Open => Some(Line::Switch),
            Some(row) if row.chooses && !self.confirmed => Some(Line::Choose),
            Some(_) if self.settings && self.picker == Picker::Closed => Some(Line::Plus),
            _ if self.plus_first && self.picker != Picker::Open => list_left.then_some(Line::Plus),
            _ => list_left.then_some(Line::Drag),
        };
        // Settings may be open behind other windows from before; it matters only after a Grant.
        let led = self.active.is_some();
        let beside = led && self.settings && !self.moved;
        Look {
            shown: self.dragging || !led || !self.settings || !self.covered,
            line,
            flight: self.settings
                && !self.covered
                && !self.dragging
                && line == Some(Line::Drag)
                && open.is_some(),
            dark: self.dragging,
            follows: beside && !self.dragging,
            offers_restart: open.is_some_and(|row| row.way == Way::List)
                && self
                    .dropped
                    .is_some_and(|at| now.saturating_sub(at) >= OFFER_RESTART),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(value: u64) -> Duration {
        Duration::from_millis(value)
    }

    fn flow(rows: &[(&str, Way)]) -> Flow {
        Flow::new(
            rows.iter()
                .map(|(id, way)| Row {
                    id: (*id).to_owned(),
                    way: *way,
                    granted: false,
                    refused: false,
                    optional: *id == "microphone",
                    tried: false,
                    listed: false,
                    part: false,
                    chooses: *id == "disk",
                    guarded: *id != "screen",
                })
                .collect(),
        )
    }

    fn two() -> Flow {
        flow(&[("accessibility", Way::List), ("screen", Way::List)])
    }

    const BESIDE: Event = Event::Settings {
        open: true,
        covered: false,
    };

    #[test]
    fn a_drag_darkens_the_screen_only_until_the_drop() {
        let mut card = two();
        assert_eq!(card.look(ms(0)).line, Some(Line::Drag));
        assert!(!card.look(ms(0)).flight);
        assert_eq!(
            card.on(ms(0), Event::Grant("accessibility")),
            Some(Do::OpenPage("accessibility"))
        );
        card.on(ms(300), BESIDE);
        let look = card.look(ms(300));
        assert!(look.flight && look.follows && !look.dark);

        card.on(ms(900), Event::PickedUp);
        let look = card.look(ms(900));
        assert!(look.dark && !look.flight && !look.follows);

        card.on(ms(1_500), Event::Dropped { taken: true });
        let look = card.look(ms(1_500));
        assert!(!look.dark && !look.flight);
        assert_eq!(look.line, Some(Line::Confirm));

        card.on(ms(1_600), read("accessibility", true));
        // The icon is still needed for the second list.
        assert_eq!(card.look(ms(1_600)).line, Some(Line::Drag));
        assert_eq!(card.next().unwrap().id, "screen");
    }

    fn read(id: &str, granted: bool) -> Event<'_> {
        Event::Read { id, granted }
    }

    #[test]
    fn a_page_behind_the_overview_begins_with_its_row() {
        let mut card = flow(&[("disk", Way::List), ("screen", Way::List)]);
        card.starts_with_plus();
        card.on(ms(0), Event::Grant("disk"));
        card.on(ms(1), BESIDE);
        card.on(ms(2), Event::Picker(Picker::Closed));
        assert_eq!(card.look(ms(3)).line, Some(Line::Choose));
        assert!(card.look(ms(3)).points());
        card.on(ms(4), Event::Confirmed);
        assert_eq!(card.look(ms(5)).line, Some(Line::Plus));
        assert!(card.look(ms(5)).points());

        // Asked for anew, it is the overview again. Nobody has to tell that the + was there.
        card.on(ms(6), Event::Grant("disk"));
        assert_eq!(card.look(ms(7)).line, Some(Line::Choose));
        card.on(ms(8), Event::Picker(Picker::Open));
        card.on(ms(9), Event::Picker(Picker::Closed));
        assert_eq!(card.look(ms(10)).line, Some(Line::Plus));

        card.on(ms(11), Event::Grant("screen"));
        assert_eq!(card.look(ms(12)).line, Some(Line::Plus));
    }

    #[test]
    fn a_grant_that_macos_does_not_confirm_does_not_hold_up_the_next() {
        let mut card = two();
        card.on(ms(0), Event::Grant("accessibility"));
        card.on(ms(1), Event::Dropped { taken: true });
        assert_eq!(card.next().unwrap().id, "screen");
        card.on(ms(2), read("screen", true));
        assert_eq!(card.next().unwrap().id, "accessibility");
    }

    #[test]
    fn a_drop_outside_the_list_starts_over() {
        let mut card = two();
        card.on(ms(0), Event::Grant("screen"));
        card.on(ms(1), BESIDE);
        card.on(ms(2), Event::PickedUp);
        card.on(ms(3), Event::Dropped { taken: false });
        let look = card.look(ms(3));
        assert!(look.flight && !look.dark);
        assert_eq!(look.line, Some(Line::Drag));
    }

    #[test]
    fn ends_once_after_the_last_grant_and_closes_only_the_settings_it_opened() {
        for (was_open, closes) in [(false, true), (true, false)] {
            let mut card = two();
            if was_open {
                card.on(ms(0), BESIDE);
            }
            card.on(ms(0), Event::Grant("screen"));
            card.on(ms(1), BESIDE);
            card.on(ms(10), read("accessibility", true));
            card.on(ms(20), read("screen", true));
            assert_eq!(card.look(ms(20)).line, None);
            assert_eq!(card.on(ms(300), Event::Tick), None);
            card.on(ms(310), read("screen", true));
            assert_eq!(
                card.on(ms(730), Event::Tick),
                Some(Do::End {
                    close_settings: closes
                })
            );
            assert_eq!(card.on(ms(900), Event::Tick), None);
        }
    }

    #[test]
    fn waits_for_an_optional_permission_only_when_the_person_asked_for_it() {
        for (asked, ends) in [(false, true), (true, false)] {
            let mut card = flow(&[("screen", Way::List), ("microphone", Way::Question)]);
            if asked {
                card.on(ms(0), Event::Grant("microphone"));
            }
            card.on(ms(10), read("screen", true));
            assert!(card.next().is_none());
            assert_eq!(card.on(ms(1_000), Event::Tick).is_some(), ends);
            card.on(ms(1_100), read("microphone", true));
            assert_eq!(card.on(ms(2_000), Event::Tick).is_some(), !ends);
        }
    }

    #[test]
    fn stays_open_when_nothing_was_missing() {
        let mut card = two();
        card.rows.iter_mut().for_each(|row| row.granted = true);
        card.on(ms(10), read("screen", true));
        assert_eq!(card.on(ms(5_000), Event::Tick), None);
    }

    #[test]
    fn a_permission_that_is_taken_away_again_keeps_the_card() {
        let mut card = flow(&[("screen", Way::List)]);
        card.on(ms(0), read("screen", true));
        card.on(ms(100), read("screen", false));
        assert_eq!(card.on(ms(5_000), Event::Tick), None);
    }

    #[test]
    fn a_refused_question_opens_its_page_once() {
        let mut card = flow(&[("notifications", Way::Question)]);
        assert_eq!(card.look(ms(0)).line, None);
        assert_eq!(
            card.on(ms(0), Event::Grant("notifications")),
            Some(Do::AskSystem("notifications"))
        );
        assert_eq!(card.look(ms(0)).line, Some(Line::Answer));
        assert_eq!(
            card.on(ms(50), Event::Refused("notifications")),
            Some(Do::OpenPage("notifications"))
        );
        assert_eq!(card.on(ms(1_050), Event::Refused("notifications")), None);
        let look = card.look(ms(1_050));
        assert_eq!(look.line, Some(Line::Switch));
        assert!(!look.flight);
        assert_eq!(
            card.on(ms(2_000), Event::Grant("notifications")),
            Some(Do::OpenPage("notifications"))
        );
    }

    #[test]
    fn stays_where_the_person_puts_it_until_the_next_page() {
        let mut card = two();
        card.on(ms(0), Event::Grant("accessibility"));
        card.on(ms(1), BESIDE);
        card.on(ms(2), Event::MovedByPerson);
        assert!(!card.look(ms(2)).follows);
        card.on(ms(3), Event::Grant("screen"));
        assert!(card.look(ms(3)).follows);
    }

    #[test]
    fn opens_in_view_while_settings_is_behind_other_windows() {
        let mut card = two();
        let covered = Event::Settings {
            open: true,
            covered: true,
        };
        card.on(ms(0), covered);
        let look = card.look(ms(0));
        assert!(look.shown && !look.follows);
        card.on(ms(1), Event::Grant("accessibility"));
        assert!(!card.look(ms(1)).shown);
    }

    #[test]
    fn hides_under_other_windows_and_stays_without_settings() {
        let mut card = two();
        card.on(ms(0), Event::Grant("accessibility"));
        let covered = Event::Settings {
            open: true,
            covered: true,
        };
        card.on(ms(1), covered);
        assert!(!card.look(ms(1)).shown);
        card.on(ms(2), Event::PickedUp);
        assert!(card.look(ms(2)).shown);
        card.on(ms(3), Event::Dropped { taken: false });
        let closed = Event::Settings {
            open: false,
            covered: false,
        };
        card.on(ms(4), closed);
        let look = card.look(ms(4));
        assert!(look.shown && !look.follows && !look.flight);
    }

    #[test]
    fn says_only_what_the_sheet_over_the_page_needs() {
        for id in ["accessibility", "disk"] {
            let mut card = flow(&[(id, Way::List), ("screen", Way::List)]);
            card.starts_with_plus();
            card.on(ms(0), Event::Grant(id));
            card.on(ms(1), BESIDE);
            card.on(ms(2), Event::Picker(Picker::Closed));
            card.on(ms(3), Event::Sheet(Sheet::First));
            assert_eq!(card.look(ms(4)).line, Some(Line::Bypass));
            card.on(ms(5), Event::Sheet(Sheet::Later));
            assert_eq!(card.look(ms(6)).line, Some(Line::Confirm));
            // Cancelled, the page is there again with its +.
            card.on(ms(7), Event::Sheet(Sheet::None));
            assert_eq!(card.look(ms(8)).line, Some(Line::Plus));
            // After the chooser the same sheet comes.
            card.on(ms(9), Event::Picker(Picker::Open));
            card.on(ms(10), Event::Dropped { taken: true });
            card.on(ms(11), Event::Picker(Picker::Closed));
            card.on(ms(12), Event::Sheet(Sheet::First));
            assert_eq!(card.look(ms(13)).line, Some(Line::Bypass));
            card.on(ms(14), Event::Sheet(Sheet::None));
            card.on(ms(15), Event::Grant("screen"));
            card.on(ms(16), Event::Sheet(Sheet::First));
            assert_eq!(card.look(ms(17)).line, Some(Line::Plus));
        }
    }

    #[test]
    fn leads_through_the_picker_where_the_list_takes_no_icons() {
        let mut card = two();
        card.on(ms(0), Event::Grant("screen"));
        card.on(ms(1), BESIDE);
        let mut line = |event| {
            card.on(ms(2), event);
            let look = card.look(ms(2));
            assert_eq!(look.flight, look.line == Some(Line::Drag));
            look.line
        };
        assert_eq!(line(Event::Picker(Picker::Closed)), Some(Line::Plus));
        assert_eq!(line(Event::Picker(Picker::Open)), Some(Line::Drag));
        assert_eq!(line(Event::Dropped { taken: true }), Some(Line::Add));
        assert_eq!(line(Event::Picker(Picker::Closed)), Some(Line::Confirm));
    }

    #[test]
    fn says_plus_from_the_start_where_the_list_takes_no_icons() {
        let mut card = two();
        card.starts_with_plus();
        assert_eq!(card.look(ms(0)).line, Some(Line::Plus));
        card.on(ms(0), Event::Grant("screen"));
        assert_eq!(card.look(ms(0)).line, Some(Line::Plus));
        card.on(ms(1), BESIDE);
        card.on(ms(2), Event::Picker(Picker::Open));
        assert_eq!(card.look(ms(2)).line, Some(Line::Drag));
    }

    #[test]
    fn a_card_without_buttons_ends_when_the_person_closes_settings() {
        let closed = Event::Settings {
            open: false,
            covered: false,
        };
        for compact in [true, false] {
            let mut card = two();
            if compact {
                card.ends_with_settings();
            }
            card.on(ms(0), Event::Grant("accessibility"));
            card.on(ms(10), closed);
            assert_eq!(card.on(ms(9_000), Event::Tick), None);
            card.on(ms(9_100), BESIDE);
            card.on(ms(9_200), closed);
            assert_eq!(card.on(ms(9_900), Event::Tick), None);
            card.on(ms(10_000), BESIDE);
            card.on(ms(11_000), closed);
            card.on(ms(11_900), closed);
            let end = card.on(ms(12_600), Event::Tick);
            assert_eq!(end, compact.then_some(Do::GiveUp));
            assert_eq!(card.on(ms(20_000), Event::Tick), None);
        }
    }

    #[test]
    fn finishing_closes_only_the_settings_it_opened() {
        let mut card = two();
        card.on(ms(0), Event::Grant("screen"));
        card.on(ms(1), BESIDE);
        let closes = Do::End {
            close_settings: true,
        };
        assert_eq!(card.finish(), closes);
    }

    #[test]
    fn offers_a_restart_when_the_drop_does_not_count() {
        let mut card = two();
        card.on(ms(0), Event::Grant("screen"));
        card.on(ms(1_000), Event::Dropped { taken: true });
        assert!(!card.look(ms(20_000)).offers_restart);
        assert!(card.look(ms(26_000)).offers_restart);
        card.on(ms(26_500), read("screen", true));
        assert!(!card.look(ms(26_500)).offers_restart);
    }

    #[test]
    fn a_question_outlives_system_settings() {
        let mut flow = flow(&[("notifications", Way::Question), ("screen", Way::List)]);
        flow.ends_with_settings();
        flow.on(ms(0), Event::Grant("notifications"));
        flow.on(ms(10), BESIDE);
        flow.on(
            ms(20),
            Event::Settings {
                open: false,
                covered: false,
            },
        );
        assert_eq!(flow.on(ms(5_000), Event::Tick), None);
        flow.on(
            ms(5_100),
            Event::Read {
                id: "notifications",
                granted: true,
            },
        );
        assert_eq!(
            flow.on(ms(5_200), Event::Grant("screen")),
            Some(Do::OpenPage("screen"))
        );
    }

    fn new_lists() -> Flow {
        let mut card = two();
        card.starts_with_plus();
        card.rows[1].listed = true;
        card
    }

    #[test]
    fn a_list_that_has_the_app_already_asks_for_its_switch() {
        let mut card = new_lists();
        card.on(ms(0), Event::Grant("screen"));
        card.on(ms(1), BESIDE);
        card.on(ms(2), Event::Picker(Picker::Closed));
        assert_eq!(card.look(ms(2)).line, Some(Line::Switch));
        card.on(ms(3), Event::Picker(Picker::Open));
        assert_eq!(card.look(ms(3)).line, Some(Line::Drag));
        card.on(ms(4), Event::Picker(Picker::Closed));
        card.on(ms(5), Event::Grant("accessibility"));
        assert_eq!(card.look(ms(5)).line, Some(Line::Plus));
    }

    #[test]
    fn a_grant_for_some_apps_is_not_complete_and_says_what_to_do() {
        let mut card = new_lists();
        card.on(ms(0), read("screen", true));
        card.on(ms(1), Event::Grant("accessibility"));
        card.on(ms(2), BESIDE);
        let part = |part| Event::Part {
            id: "accessibility",
            part,
        };
        card.on(ms(3), part(true));
        assert_eq!(card.look(ms(3)).line, Some(Line::Part));
        assert_eq!(card.on(ms(200_000), Event::Tick), None);
        assert_eq!(card.missing(ms(200_000)), None);
        card.on(ms(200_001), part(false));
        card.on(ms(200_001), read("accessibility", true));
        assert!(card.on(ms(201_000), Event::Tick).is_some());
    }

    #[test]
    fn a_grant_that_never_comes_is_said_and_show_again_opens_settings_anew() {
        let mut card = new_lists();
        card.on(ms(0), BESIDE);
        assert_eq!(card.missing(ms(900_000)), None);
        assert_eq!(
            card.on(ms(0), Event::Grant("accessibility")),
            Some(Do::OpenPage("accessibility"))
        );
        assert_eq!(card.missing(ms(89_000)), None);
        card.on(ms(80_000), Event::Dropped { taken: true });
        assert_eq!(card.missing(ms(100_000)), None);
        assert_eq!(card.missing(ms(170_000)), Some("accessibility"));
        assert_eq!(card.look(ms(170_000)).line, Some(Line::Missing));
        assert_eq!(
            card.on(ms(171_000), Event::Anew("accessibility")),
            Some(Do::OpenAnew("accessibility"))
        );
        assert_eq!(card.missing(ms(171_001)), None);
        assert_eq!(card.look(ms(171_001)).line, Some(Line::Plus));
        assert_eq!(
            card.finish(),
            Do::End {
                close_settings: true
            }
        );
    }

    #[test]
    fn nothing_is_missing_while_something_happens() {
        let mut card = new_lists();
        card.on(ms(0), Event::Grant("accessibility"));
        card.on(ms(1), BESIDE);
        card.on(ms(60_000), Event::Active);
        assert_eq!(card.missing(ms(149_000)), None);
        card.on(ms(149_000), Event::Picker(Picker::Open));
        assert_eq!(card.missing(ms(900_000)), None);
        assert_eq!(card.look(ms(900_000)).line, Some(Line::Drag));
        card.on(ms(900_000), Event::Picker(Picker::Closed));
        assert_eq!(card.missing(ms(989_000)), None);
        assert_eq!(card.look(ms(989_000)).line, Some(Line::Plus));
        assert_eq!(card.missing(ms(990_000)), Some("accessibility"));
    }

    #[test]
    fn only_a_yes_of_the_person_lets_settings_quit() {
        let mut card = new_lists();
        card.on(ms(0), Event::Grant("accessibility"));
        assert!(card.missing(ms(100_000)).is_some());
        assert_eq!(
            card.on(ms(100_000), Event::Grant("accessibility")),
            Some(Do::OpenPage("accessibility"))
        );
    }

    #[test]
    fn a_list_with_the_app_and_an_older_one_are_never_missing() {
        let mut card = new_lists();
        card.on(ms(0), Event::Grant("screen"));
        assert_eq!(card.missing(ms(900_000)), None);
        assert_eq!(card.look(ms(900_000)).line, Some(Line::Switch));

        let mut old = two();
        old.on(ms(0), Event::Grant("accessibility"));
        old.on(ms(1), BESIDE);
        assert!(old.look(ms(900_000)).flight);
        old.on(ms(900_000), Event::Dropped { taken: true });
        assert_eq!(old.look(ms(1_800_000)).line, Some(Line::Confirm));
    }

    #[test]
    fn a_question_of_macos_is_never_missing_in_a_list() {
        let mut card = flow(&[("notifications", Way::Question)]);
        card.on(ms(0), Event::Grant("notifications"));
        assert_eq!(card.missing(ms(900_000)), None);
        assert_eq!(card.look(ms(900_000)).line, Some(Line::Answer));
    }
}
