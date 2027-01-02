//! Shows the permission card and keeps it beside System Settings.
mod layers;
mod overview;
mod read;
mod view;

use super::{Listed, listed, on_screen};
use crate::card::flow::{Do, Event, Flow, Line, Look, Picker};
use crate::card::place::{self, Display, Place, Side};
use crate::card::sheet::{Sheet, Sheets, is_sheet};
use crate::card::{Message, Setup, Source};
use crate::model::{Point, Rect};
use layers::{Dark, Ghost, Pointer};
use objc2::rc::Retained;
use objc2::{AllocAnyThread, MainThreadMarker, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSHapticFeedbackManager, NSHapticFeedbackPattern,
    NSHapticFeedbackPerformanceTime, NSHapticFeedbackPerformer, NSImage, NSRunningApplication,
    NSScreen, NSWorkspace,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGEventSource, CGEventSourceStateID, CGEventType, CGMouseButton, CGWindowListOption,
};
use objc2_foundation::{
    NSData, NSPoint, NSProcessInfo, NSRunLoop, NSRunLoopCommonModes, NSString, NSTimer, NSURL,
    ns_string,
};
use objc2_quartz_core::CADisplayLink;
use read::{Answers, Signals};
pub use read::{PERMISSIONS, print_permissions};
use serde_json::json;
use std::cell::RefCell;
use std::io::{BufRead, Write};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};
use view::{Handler, View};

pub const PERMISSION_CARD: &str = "--permission-card";
const TICKS: f64 = 30.0;
const SEARCH: Duration = Duration::from_secs(6);
const GLIDE: Duration = Duration::from_millis(300);
/// macOS moves windows itself after a display comes or goes.
const DISPLAYS_SETTLE: Duration = Duration::from_secs(2);
/// By then an opened System Settings shows its page.
const PAGE_SETTLES: Duration = Duration::from_millis(600);
/// Between two looks at the overview.
const LOOK_AGAIN: Duration = Duration::from_millis(500);
/// Two equal readings this far apart: the window has finished opening.
const STILL: Duration = Duration::from_millis(90);
const PICKER_LAYER: i64 = 8;

pub enum In {
    Message(Message),
    Read(Answers),
    Page(overview::Seen),
    /// The desktop app went away.
    Gone,
}

struct Target {
    window: u32,
    rect: Rect,
    covered: bool,
    picker: Option<Rect>,
}

struct Glide {
    from: Point,
    to: Point,
    start: Instant,
}

pub struct Card {
    main: MainThreadMarker,
    setup: Setup,
    flow: Flow,
    opened: Instant,
    view: View,
    image: Retained<NSImage>,
    dark: Dark,
    ghost: Ghost,
    pointer: Pointer,
    inbox: Receiver<In>,
    signals: Arc<Signals>,
    link: Option<Retained<CADisplayLink>>,
    ticks: u64,
    search_until: Instant,
    /// The last sight of a window that is not known to stand still yet.
    seen: Option<(u32, Rect, Instant)>,
    target: Option<Target>,
    needs_picker: bool,
    /// System Settings was told to quit, and this page opens after that.
    anew: Option<Instant>,
    page: Option<usize>,
    page_opened: Option<Instant>,
    overview: overview::Overview,
    sheets: Sheets,
    /// The fewest windows that System Settings had.
    windows: Option<usize>,
    /// What the desktop app knows of `Flow::missing`.
    missing: Option<String>,
    displays: Vec<Display>,
    displays_settle: Instant,
    side: Option<Side>,
    size: CGSize,
    /// Where Fox last put the card. Another place means that the person moved it.
    at: Option<Point>,
    glide: Option<Glide>,
    drawn: Option<(Look, Option<Side>, Vec<bool>, Option<String>)>,
    over_list: bool,
    /// The way was shown once for this page. The compact card shows it no more.
    flown: bool,
    /// The flight starts again only when both windows have been still for a moment.
    moved_at: Instant,
}

thread_local! {
    static CARD: RefCell<Option<Card>> = const { RefCell::new(None) };
}

/// Nothing happens for an event that arrives while another one is handled.
fn with(change: impl FnOnce(&mut Card)) {
    CARD.with(|card| {
        if let Ok(mut card) = card.try_borrow_mut()
            && let Some(card) = card.as_mut()
        {
            change(card);
        }
    });
}

fn emit(value: &serde_json::Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{value}").and_then(|()| out.flush());
}

fn end(event: &str, done: bool) -> ! {
    emit(&json!({ "event": event, "done": done }));
    std::process::exit(0);
}

fn finish(close_settings: bool) -> ! {
    if close_settings {
        for app in settings_apps() {
            app.terminate();
        }
    }
    end("end", true);
}

/// AppKit counts from the bottom of the first display.
fn flip(main: MainThreadMarker, y: f64) -> f64 {
    let first = NSScreen::screens(main).firstObject();
    first.map_or(0.0, |screen| screen.frame().size.height) - y
}

fn to_screen(main: MainThreadMarker, area: Rect) -> CGRect {
    CGRect::new(
        CGPoint::new(area.x, flip(main, area.y + area.height)),
        CGSize::new(area.width, area.height),
    )
}

fn from_screen(main: MainThreadMarker, area: CGRect) -> Rect {
    Rect {
        x: area.origin.x,
        y: flip(main, area.origin.y + area.size.height),
        width: area.size.width,
        height: area.size.height,
    }
}

fn displays(main: MainThreadMarker) -> Vec<Display> {
    NSScreen::screens(main)
        .iter()
        .map(|screen| Display {
            frame: from_screen(main, screen.frame()),
            free: from_screen(main, screen.visibleFrame()),
        })
        .collect()
}

fn settings_apps() -> Vec<Retained<NSRunningApplication>> {
    NSRunningApplication::runningApplicationsWithBundleIdentifier(ns_string!(
        "com.apple.systempreferences"
    ))
    .to_vec()
}

fn is_window(window: &Listed, pids: &[i32]) -> bool {
    pids.contains(&window.pid)
        && window.layer == 0
        && window.alpha > 0.05
        && window.rect.width >= 300.0
        && window.rect.height >= 200.0
}

/// The programs of macOS that ask for a password or Touch ID, or whether an app may do something.
fn is_question(owner: &str) -> bool {
    [
        "SecurityAgent",
        "coreautha",
        "coreauthd",
        "LocalAuthenticationRemoteService",
        "UserNotificationCenter",
        "universalAccessAuthWarn",
    ]
    .contains(&owner)
}

fn find_settings() -> Option<Listed> {
    let pids: Vec<i32> = settings_apps()
        .iter()
        .map(|app| app.processIdentifier())
        .collect();
    if pids.is_empty() {
        return None;
    }
    let area = |window: &Listed| window.rect.width * window.rect.height;
    on_screen()
        .into_iter()
        .filter(|window| is_window(window, &pids))
        .max_by(|a, b| area(a).total_cmp(&area(b)))
}

/// Works for a window in another space too, which is then not shown.
fn read_window(window: u32) -> Option<Listed> {
    listed(CGWindowListOption::OptionIncludingWindow, window)
        .into_iter()
        .next()
}

fn is_button_down() -> bool {
    CGEventSource::button_state(
        CGEventSourceStateID::CombinedSessionState,
        CGMouseButton::Left,
    )
}

fn contains(area: Rect, point: Point) -> bool {
    point.x >= area.x
        && point.x < area.x + area.width
        && point.y >= area.y
        && point.y < area.y + area.height
}

fn ease(part: f64) -> f64 {
    1.0 - (1.0 - part).powi(3)
}

impl Card {
    fn now(&self) -> Duration {
        self.opened.elapsed()
    }

    fn event(&mut self, event: Event) {
        let now = self.opened.elapsed();
        let action = match self.flow.on(now, event) {
            None => return,
            Some(Do::OpenPage(id)) => (id.to_owned(), true),
            Some(Do::OpenAnew(id)) => {
                self.anew = Some(Instant::now());
                (id.to_owned(), true)
            }
            Some(Do::AskSystem(id)) => (id.to_owned(), false),
            Some(Do::End { close_settings }) => finish(close_settings),
            Some(Do::GiveUp) => end("end", false),
        };
        if let Event::Grant(id) | Event::Anew(id) = event {
            emit(&json!({ "event": "focus", "id": id }));
        }
        self.signals.soon.store(true, Ordering::Relaxed);
        match action {
            (id, true) => {
                if let Some(index) = self.setup.rows.iter().position(|row| row.id == id) {
                    if self.anew.is_some() {
                        self.target = None;
                        self.page = Some(index);
                        for app in settings_apps() {
                            app.terminate();
                        }
                    } else {
                        self.open_page(index);
                    }
                }
            }
            (id, false) => emit(&json!({ "event": "ask", "id": id })),
        }
    }

    /// Whether the person does something in System Settings, or a question is open.
    fn happens(&mut self) -> bool {
        const JUST_NOW: f64 = 1.0;
        const ANY_INPUT: CGEventType = CGEventType(u32::MAX);
        let settings = settings_apps();
        let pids: Vec<i32> = settings.iter().map(|app| app.processIdentifier()).collect();
        let windows = on_screen();
        let own = windows
            .iter()
            .filter(|window| pids.contains(&window.pid) && window.alpha > 0.05)
            .count();
        // System Settings may always have a second window that nobody sees.
        let least = self.windows.map_or(own, |least| least.min(own));
        self.windows = (own > 0).then_some(least);
        own > least
            || windows.iter().any(|window| is_question(&window.owner))
            || settings.iter().any(|app| app.isActive())
                && CGEventSource::seconds_since_last_event_type(
                    CGEventSourceStateID::CombinedSessionState,
                    ANY_INPUT,
                ) < JUST_NOW
    }

    /// Opens the page once System Settings has quit, or refused to.
    fn open_anew(&mut self) {
        const QUITS: Duration = Duration::from_secs(3);
        if let (Some(since), Some(index)) = (self.anew, self.page)
            && (settings_apps().is_empty() || since.elapsed() >= QUITS)
        {
            (self.anew, self.page) = (None, None);
            self.open_page(index);
        }
    }

    fn open_page(&mut self, index: usize) {
        if let Some(url) = NSURL::URLWithString(&NSString::from_str(&self.setup.rows[index].page)) {
            NSWorkspace::sharedWorkspace().openURL(&url);
        }
        self.search_until = Instant::now() + SEARCH;
        self.page_opened = Some(Instant::now());
        self.overview.forget();
        self.flown = false;
    }

    /// Looks whether the page is open, or only the overview that leads to it, and where its + is.
    fn check_page(&mut self) {
        let (None, Some(target), Some(opened)) = (self.anew, &self.target, self.page_opened) else {
            return;
        };
        let line = self.flow.look(self.now()).line;
        if opened.elapsed() < PAGE_SETTLES
            || !matches!(line, Some(Line::Choose | Line::Plus))
            || self.overview.looked_since(LOOK_AGAIN)
        {
            return;
        }
        let Some(window) = read_window(target.window) else {
            return;
        };
        if line == Some(Line::Plus) {
            self.overview.look_for_plus(window.pid);
            return;
        }
        let id = self.flow.led().map(|row| row.id.clone());
        let Some(row) = self
            .setup
            .rows
            .iter()
            .find(|row| Some(&row.id) == id.as_ref())
        else {
            return;
        };
        if row.titles.contains(&window.title) {
            self.event(Event::Confirmed);
            return;
        }
        let asked = on_screen().iter().any(|window| is_question(&window.owner));
        let active = settings_apps().iter().any(|app| app.isActive());
        self.overview
            .look(window.pid, row.titles.clone(), active && !asked);
    }

    fn saw_page(&mut self, seen: overview::Seen) {
        if self.overview.take(seen) && self.flow.look(self.now()).line == Some(Line::Choose) {
            self.event(Event::Confirmed);
        }
    }

    fn receive(&mut self) {
        while let Ok(message) = self.inbox.try_recv() {
            match message {
                In::Gone => std::process::exit(0),
                In::Message(Message::Start { id, anew: false }) => self.event(Event::Grant(&id)),
                In::Message(Message::Start { id, anew: true }) => self.event(Event::Anew(&id)),
                In::Message(Message::Finish) => {
                    if let Do::End { close_settings } = self.flow.finish() {
                        finish(close_settings);
                    }
                }
                In::Message(Message::Focus { id }) => self.flow.focus(Some(id)),
                In::Message(Message::State {
                    id,
                    granted,
                    refused,
                }) => {
                    if refused {
                        self.event(Event::Refused(&id));
                    }
                    self.event(Event::Read { id: &id, granted });
                }
                In::Page(seen) => self.saw_page(seen),
                In::Read(answers) => {
                    self.overview.allowed = answers.accessibility;
                    let rows: Vec<_> = self
                        .setup
                        .rows
                        .iter()
                        .filter_map(|row| {
                            let granted = match row.source {
                                Source::Accessibility => answers.accessibility,
                                Source::Screen => answers.screen,
                                Source::Disk => answers.disk,
                                Source::App => return None,
                            };
                            let part = row.source == Source::Accessibility && answers.part;
                            Some((row.id.clone(), granted, part))
                        })
                        .collect();
                    for (id, granted, part) in rows {
                        let was = self.flow.rows().iter().find(|row| row.id == id);
                        if was.is_some_and(|row| (row.granted, row.part) != (granted, part)) {
                            emit(
                                &json!({ "event": "read", "id": id, "granted": granted, "part": part }),
                            );
                        }
                        self.event(Event::Part { id: &id, part });
                        self.event(Event::Read { id: &id, granted });
                    }
                }
            }
        }
    }

    /// Everything but following. That is also done here when nothing moves.
    fn tick(&mut self) {
        self.ticks += 1;
        self.receive();
        self.event(Event::Tick);
        self.open_anew();
        if self.ticks.is_multiple_of(8) && self.happens() {
            self.event(Event::Active);
        }
        if self.ticks.is_multiple_of(8) {
            self.check_page();
        }
        let missing = self.flow.missing(self.now()).map(str::to_owned);
        if missing != self.missing {
            emit(&json!({ "event": "missing", "id": missing }));
            self.missing = missing;
        }
        let displays = displays(self.main);
        if displays != self.displays {
            self.displays = displays;
            self.displays_settle = Instant::now() + DISPLAYS_SETTLE;
        }
        self.notice_person();
        if self.anew.is_some() {
            self.seen = None;
        } else if self.target.is_none() {
            let every = if Instant::now() < self.search_until {
                3
            } else {
                30
            };
            if self.ticks.is_multiple_of(every) {
                self.search();
            }
        } else if self.ticks.is_multiple_of(8) {
            self.look_around();
        }
        self.frame();
        if let Some(link) = &self.link {
            link.setPaused(self.glide.is_none() && !is_button_down());
        }
        self.show_flight();
        self.show_pointer();
    }

    fn search(&mut self) {
        let Some(found) = find_settings() else {
            self.seen = None;
            return;
        };
        match self.seen {
            Some((window, rect, at)) if (window, rect) == (found.number, found.rect) => {
                if at.elapsed() >= STILL {
                    self.seen = None;
                    self.follow(found);
                }
            }
            _ => self.seen = Some((found.number, found.rect, Instant::now())),
        }
    }

    fn follow(&mut self, window: Listed) {
        self.target = Some(Target {
            window: window.number,
            rect: window.rect,
            covered: false,
            picker: None,
        });
        self.look_around();
    }

    /// What lies over System Settings, and whether it shows a window that chooses an app.
    fn look_around(&mut self) {
        let Some(target) = &mut self.target else {
            return;
        };
        let pids: Vec<i32> = settings_apps()
            .iter()
            .map(|app| app.processIdentifier())
            .collect();
        let own = std::process::id() as i32;
        let windows = on_screen();
        target.picker = if self.needs_picker {
            windows
                .iter()
                .find(|window| {
                    window.layer == PICKER_LAYER
                        && window.rect.width >= 300.0
                        && (pids.contains(&window.pid) || window.owner.contains("Open and Save"))
                })
                .map(|window| window.rect)
        } else {
            None
        };
        let above: Vec<Rect> = windows
            .iter()
            .take_while(|window| window.number != target.window)
            .filter(|window| {
                (0..=3).contains(&window.layer)
                    && window.alpha > 0.05
                    && window.pid != own
                    && !pids.contains(&window.pid)
            })
            .map(|window| window.rect)
            .collect();
        target.covered = place::is_covered(target.rect, &above);
        let sheet = windows
            .iter()
            .take_while(|window| window.number != target.window)
            .find(|window| {
                target.picker.is_none()
                    && pids.contains(&window.pid)
                    && (0..=3).contains(&window.layer)
                    && window.alpha > 0.05
                    && is_sheet(window.rect, target.rect)
            })
            .map(|window| (window.number, window.rect));
        let picker = match (self.needs_picker, target.picker) {
            (false, _) => Picker::NotNeeded,
            (true, None) => Picker::Closed,
            (true, Some(_)) => Picker::Open,
        };
        self.event(Event::Picker(picker));
        let sheet = self.sheets.see(self.opened.elapsed(), sheet);
        self.event(Event::Sheet(sheet));
    }

    fn top_left(&self) -> Point {
        let area = from_screen(self.main, self.view.panel.frame());
        Point {
            x: area.x,
            y: area.y,
        }
    }

    fn notice_person(&mut self) {
        let (None, Some(at)) = (&self.glide, self.at) else {
            return;
        };
        let real = self.top_left();
        if (real.x - at.x).abs() <= 1.0 && (real.y - at.y).abs() <= 1.0 {
            return;
        }
        self.at = Some(real);
        self.moved_at = Instant::now();
        if Instant::now() >= self.displays_settle {
            self.event(Event::MovedByPerson);
        }
    }

    /// Runs in step with the display while something moves.
    fn frame(&mut self) {
        if let Some(target) = &mut self.target {
            match read_window(target.window) {
                Some(window) => {
                    if target.rect != window.rect {
                        target.rect = window.rect;
                        self.overview.moved();
                        self.moved_at = Instant::now();
                    }
                    let covered = target.covered || !window.shown;
                    self.event(Event::Settings {
                        open: true,
                        covered,
                    });
                }
                None => {
                    self.target = None;
                    self.event(Event::Picker(Picker::NotNeeded));
                    self.sheets = Sheets::default();
                    self.event(Event::Sheet(Sheet::None));
                    self.event(Event::Settings {
                        open: false,
                        covered: false,
                    });
                }
            }
        }
        self.draw();
        self.place();
    }

    fn draw(&mut self) {
        let look = self.flow.look(self.now());
        let granted: Vec<bool> = self.flow.rows().iter().map(|row| row.granted).collect();
        let led = self.flow.led().map(|row| row.id.clone());
        let drawing = Some((look, self.side, granted, led));
        if self.drawn != drawing {
            let side = self.side.unwrap_or(Side::Right);
            self.size = self.view.draw(&self.setup, &self.flow, look, side);
            self.drawn = drawing;
            let at = self.at.unwrap_or_else(|| self.top_left());
            self.move_to(at);
        }
        if look.dark {
            self.dark.show(self.main, self.list(), self.over_list);
        } else {
            self.dark.hide();
        }
        let panel = &self.view.panel;
        if look.shown != panel.isVisible() {
            if look.shown {
                self.glide = None;
                panel.orderFrontRegardless();
            } else {
                panel.orderOut(None);
            }
        }
    }

    /// Where the icon must go.
    fn list(&self) -> Option<Rect> {
        let target = self.target.as_ref()?;
        Some(target.picker.unwrap_or_else(|| place::pane(target.rect)))
    }

    fn place_at(&self, settings: Rect) -> Option<Place> {
        let size = (self.size.width, self.size.height);
        let below = self
            .setup
            .compact
            .then(|| place::below(settings, size, &self.displays))
            .flatten();
        below.map_or_else(
            || {
                let beside = if self.setup.compact {
                    place::beside_foot
                } else {
                    place::beside
                };
                beside(settings, size, &self.displays, self.side)
            },
            |at| {
                Some(Place {
                    at,
                    side: self.side.unwrap_or(Side::Right),
                })
            },
        )
    }

    fn place(&mut self) {
        let follows = self.flow.look(self.now()).follows;
        if let (true, Some(target)) = (follows, &self.target)
            && let Some(place) = self.place_at(target.rect)
        {
            self.side = Some(place.side);
            let goal = self.glide.as_ref().map_or(self.at, |glide| Some(glide.to));
            if goal != Some(place.at) {
                self.moved_at = Instant::now();
                if is_button_down() || !self.view.panel.isVisible() {
                    self.glide = None;
                    self.move_to(place.at);
                } else {
                    self.glide = Some(Glide {
                        from: self.top_left(),
                        to: place.at,
                        start: Instant::now(),
                    });
                }
            }
        } else if !follows {
            self.glide = None;
        }
        if let Some(Glide { from, to, start }) = &self.glide {
            let part = (start.elapsed().as_secs_f64() / GLIDE.as_secs_f64()).min(1.0);
            let along = |from: f64, to: f64| from + (to - from) * ease(part);
            let at = Point {
                x: along(from.x, to.x),
                y: along(from.y, to.y),
            };
            let at = if part >= 1.0 { *to } else { at };
            self.move_to(at);
            if part >= 1.0 {
                self.glide = None;
            }
        }
    }

    fn move_to(&mut self, at: Point) {
        let frame = to_screen(
            self.main,
            Rect {
                x: at.x,
                y: at.y,
                width: self.size.width,
                height: self.size.height,
            },
        );
        if self.view.panel.frame() != frame {
            self.view.panel.setFrame_display(frame, true);
        }
        self.at = Some(at);
    }

    fn show_pointer(&mut self) {
        const REST: Duration = Duration::from_millis(250);
        let look = self.flow.look(self.now());
        let wanted = self.setup.compact
            && look.shown
            && matches!(look.line, Some(Line::Plus | Line::Choose))
            && self.glide.is_none()
            && !is_button_down()
            && self.moved_at.elapsed() >= REST;
        let goal = self.target.as_ref().and_then(|target| {
            if target.picker.is_some() {
                None
            } else if look.line == Some(Line::Choose) {
                self.overview.row_in(target.rect)
            } else {
                self.overview.plus_in(target.rect)
            }
        });
        match (goal, self.at) {
            (Some(goal), Some(at)) if wanted => {
                let card = Rect {
                    x: at.x,
                    y: at.y,
                    width: self.size.width,
                    height: self.size.height,
                };
                self.pointer.show(self.main, card, goal);
            }
            _ => self.pointer.hide(),
        }
    }

    fn show_flight(&mut self) {
        const REST: Duration = Duration::from_millis(400);
        self.flown |= self.ghost.has_arrived();
        let wanted = self.flow.look(self.now()).flight
            && !(self.setup.compact && self.flown)
            && self.glide.is_none()
            && self.moved_at.elapsed() >= REST
            && !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion();
        match self.list() {
            Some(list) if wanted => {
                let center = self.view.icon_center();
                let icon = Point {
                    x: center.x,
                    y: flip(self.main, center.y),
                };
                self.ghost.show(self.main, &self.image, icon, list);
            }
            _ => self.ghost.hide(),
        }
    }

    fn picked_up(&mut self) {
        self.glide = None;
        self.over_list = false;
        self.event(Event::PickedUp);
        self.ghost.hide();
        self.pointer.hide();
        self.draw();
    }

    fn is_over(&self, area: Option<Rect>, point: NSPoint) -> bool {
        let point = Point {
            x: point.x,
            y: flip(self.main, point.y),
        };
        area.is_some_and(|area| contains(area, point))
    }

    fn dragged(&mut self, point: NSPoint) {
        let over = self.is_over(self.list(), point);
        if over && !self.over_list {
            NSHapticFeedbackManager::defaultPerformer().performFeedbackPattern_performanceTime(
                NSHapticFeedbackPattern::Alignment,
                NSHapticFeedbackPerformanceTime::Now,
            );
        }
        if over != self.over_list {
            self.over_list = over;
            self.draw();
        }
    }

    fn dropped(&mut self, point: NSPoint, accepted: bool) {
        // Finder accepts the icon too, and the list may be larger than Fox thinks.
        let settings = self.target.as_ref().map(|target| target.rect);
        let taken = accepted && (self.is_over(settings, point) || self.is_over(self.list(), point));
        self.moved_at = Instant::now();
        self.event(Event::Dropped { taken });
        self.signals.soon.store(true, Ordering::Relaxed);
        self.signals.poke.store(true, Ordering::Relaxed);
        self.draw();
    }
}

/// Finder can give a plain icon for an app that it does not know yet, so Fox sends its own.
fn picture(setup: &Setup) -> Retained<NSImage> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(&setup.icon)
        .ok()
        .and_then(|bytes| NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&bytes)))
        .unwrap_or_else(|| {
            NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(&setup.subject))
        })
}

pub fn run(main: MainThreadMarker) {
    let mut first = String::new();
    let setup = std::io::stdin()
        .read_line(&mut first)
        .ok()
        .and_then(|_| serde_json::from_str::<Setup>(&first).ok());
    let Some(setup) = setup.filter(|_| crate::parent::is_fox_app()) else {
        eprintln!("The permission card needs its setup from the Fox app.");
        std::process::exit(2);
    };
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);

    let (send, inbox) = channel();
    let signals = Arc::new(Signals::default());
    read::start(signals.clone(), send.clone());
    let overview = overview::Overview::new(send.clone());
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if let Ok(message) = serde_json::from_str(&line) {
                let _ = send.send(In::Message(message));
            }
        }
        let _ = send.send(In::Gone);
    });

    let handler = Handler::new(main);
    let image = picture(&setup);
    let view = View::new(main, &handler, &setup, &image);
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    let needs_picker = (version.majorVersion, version.minorVersion) >= (27, 3);
    let mut flow = setup.flow();
    if needs_picker {
        flow.starts_with_plus();
    }
    let start = setup.start.clone();
    let now = Instant::now();
    let mut card = Card {
        main,
        flow,
        setup,
        opened: now,
        view,
        image,
        dark: Dark::default(),
        ghost: Ghost::default(),
        pointer: Pointer::default(),
        inbox,
        signals,
        link: None,
        ticks: 0,
        search_until: now + SEARCH,
        seen: None,
        target: None,
        needs_picker,
        anew: None,
        page: None,
        page_opened: None,
        overview,
        sheets: Sheets::default(),
        windows: None,
        missing: None,
        displays: displays(main),
        displays_settle: now,
        side: None,
        size: CGSize::ZERO,
        at: None,
        glide: None,
        drawn: None,
        over_list: false,
        flown: false,
        moved_at: now,
    };
    let look = card.flow.look(Duration::ZERO);
    card.size = card.view.draw(&card.setup, &card.flow, look, Side::Right);
    if let Some(free) =
        NSScreen::mainScreen(main).map(|screen| from_screen(main, screen.visibleFrame()))
    {
        card.move_to(Point {
            x: (free.x + (free.width - card.size.width) / 2.0).round(),
            y: (free.y + (free.height - card.size.height) / 3.0).round(),
        });
    }
    // Known before the first page opens: only a window that the card opened is closed at the end.
    if find_settings().is_some() {
        card.event(Event::Settings {
            open: true,
            covered: false,
        });
    }
    if let Some(id) = start {
        card.event(Event::Grant(&id));
    }
    card.draw();

    // SAFETY: the handler has these methods and lives as long as the program.
    unsafe {
        let timer = NSTimer::timerWithTimeInterval_target_selector_userInfo_repeats(
            1.0 / TICKS,
            &handler,
            sel!(tick:),
            None,
            true,
        );
        let run_loop = NSRunLoop::mainRunLoop();
        run_loop.addTimer_forMode(&timer, NSRunLoopCommonModes);
        let link = card
            .view
            .icon
            .displayLinkWithTarget_selector(&handler, sel!(frame:));
        link.addToRunLoop_forMode(&run_loop, NSRunLoopCommonModes);
        card.link = Some(link);
    }
    CARD.with(|slot| *slot.borrow_mut() = Some(card));
    app.run();
}
