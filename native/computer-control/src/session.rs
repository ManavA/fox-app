//! Runs an agent's requests against a backend: ids, batches, waiting, refusals and changes.
use crate::backend::{Backend, Button, ElementAction, MenuBarItem, Pointer};
use crate::image::{self, Frame, Shot};
use crate::keys;
use crate::model::{Ability, App, Point, Rect, Result, Via, Window, fail};
use crate::refuse::{self, Own};
use crate::settle::Settle;
use crate::timing;
use crate::tree::{self, Compact, Element, Ids, Line};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

mod map;
mod repeat;
pub use map::MapInput;

pub const MAX_STEPS: usize = 50;
const MAX_EDGE: usize = 1_280;
const LARGEST_EDGE: usize = 2_560;
/// What every current vision model takes without shrinking, and what the newer ones take.
const MAX_PATCHES: usize = 1_568;
const LARGEST_PATCHES: usize = 4_784;
/// For a picture that only answers one question. `region` shows a part of it in full detail.
const SMALL_EDGE: usize = 800;
/// Points around a changed part.
const MARGIN: f64 = 40.0;
/// Twice what a line usually scrolls, so that half a page stays in view.
const POINTS_PER_LINE: f64 = 40.0;
const NO_PICTURE: &str = "The list shows this window, so no picture was sent. Ask with `picture` if only one can tell, such as a colour.";
/// How long to wait for an app that never stops changing, such as one that plays a video.
const RESTLESS: Duration = Duration::from_millis(250);
const MAX_SEEN: usize = 150;
/// How long an app that reports nothing may take to repaint.
const REPAINT: Duration = Duration::from_millis(300);
/// GTK presses a button a quarter of a second after it is told to.
const LATE: Duration = Duration::from_millis(400);

const REMOTE: &str = "This window shows another computer. Fox cannot tell there when a password or permission is asked for: leave those to the user, and ask before you do something that cannot be undone.";
const REMOTE_NO_LIMITS: &str = "This window shows another computer.";
const FOR_PEOPLE: &str = "The system may accept some steps in this window only from a person, such as Touch ID, a password it protects or a permission switch. If a step has no effect here, tell the user exactly which one and ask them to do it on that computer.";
const READ_FROM_PICTURE: &str = "This window hides most of what it shows from other apps. The t… lines are text read from its picture. Click them like elements, and send several steps in one call.";
const NOT_READABLE: &str = "This window hides most of what it shows from other apps, so work from its picture and send several steps in one call. If you cannot see pictures, tell the user that you cannot read this window.";
const FIND_LIMIT: Duration = Duration::from_secs(5);
const OPEN_LIMIT: Duration = Duration::from_secs(15);
const LONGEST_WAIT: Duration = Duration::from_secs(60);
const SETTLE_LIMIT: Duration = Duration::from_millis(1_500);
/// How often a wait notices that the user pressed Stop.
const TICK: Duration = Duration::from_millis(50);

/// Models often send an empty string for a field they mean to leave out.
fn filled<'de, D: serde::Deserializer<'de>>(
    from: D,
) -> std::result::Result<Option<String>, D::Error> {
    let text = Option::<String>::deserialize(from)?;
    Ok(text.filter(|text| !text.trim().is_empty()))
}

#[derive(Debug, Default, Deserialize)]
pub struct ListInput {
    /// Read the window of the app whose name contains this instead of the front one.
    #[serde(default, deserialize_with = "filled")]
    pub app: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct LookInput {
    #[serde(default, deserialize_with = "filled")]
    pub window: Option<String>,
    #[serde(default, deserialize_with = "filled")]
    pub app: Option<String>,
    /// What only a picture can tell. Left out, a picture comes only with a window whose elements
    /// say too little; `none` keeps that away too.
    #[serde(default, deserialize_with = "filled")]
    pub picture: Option<String>,
    pub region: Option<Rect>,
    pub max_edge: Option<usize>,
    #[serde(default, deserialize_with = "filled")]
    pub find: Option<String>,
    #[serde(default, deserialize_with = "filled")]
    pub inside: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct ActInput {
    #[serde(default, deserialize_with = "filled")]
    pub window: Option<String>,
    #[serde(default, deserialize_with = "filled")]
    pub app: Option<String>,
    pub steps: Vec<Step>,
    /// As for `look`, and then only the part that changed.
    #[serde(default, deserialize_with = "filled")]
    pub picture: Option<String>,
    pub max_edge: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Do {
    Click,
    Type,
    Key,
    Scroll,
    Drag,
    Set,
    Menu,
    Open,
    Focus,
    Wait,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Place {
    #[serde(default, deserialize_with = "filled")]
    pub on: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Step {
    #[serde(rename = "do")]
    pub action: Do,
    #[serde(flatten)]
    pub at: Place,
    pub to: Option<Place>,
    /// drag: pixels of the last picture to pass on the way.
    #[serde(default)]
    pub through: Vec<[f64; 2]>,
    pub text: Option<String>,
    #[serde(default, deserialize_with = "filled")]
    pub keys: Option<String>,
    pub path: Option<Vec<String>>,
    #[serde(default, deserialize_with = "filled")]
    pub app: Option<String>,
    pub button: Option<Button>,
    pub count: Option<u32>,
    #[serde(default)]
    pub modifiers: Vec<String>,
    pub direction: Option<Direction>,
    #[serde(default)]
    pub gone: bool,
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub foreground: bool,
    /// Do it up to this many times, until nothing changes.
    pub repeat: Option<u32>,
    #[serde(default, deserialize_with = "filled")]
    pub until: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
enum Target {
    Window(String),
    Screen(usize),
}

impl Target {
    fn key(&self) -> String {
        match self {
            Self::Window(key) => format!("window:{key}"),
            Self::Screen(index) => format!("screen:{index}"),
        }
    }
}

enum Spot<H> {
    Element(String, Element<H>),
    Point(Point),
}

/// How the title of Fox's test window begins. The desktop app adds a number.
const TEST_WINDOW: &str = "Fox test ";

pub struct Session<B: Backend> {
    pub backend: B,
    own: Own,
    cancelled: Arc<AtomicBool>,
    elements: Ids<B::Handle>,
    /// Every element an agent was told about, and the window it is in.
    known: HashMap<String, (String, Element<B::Handle>)>,
    window_ids: Ids<String>,
    seen: HashMap<String, Vec<Line>>,
    shots: HashMap<String, Shot>,
    /// The last picture of each window, to notice when a step changed nothing in it.
    pictures: HashMap<String, Frame>,
    last_text: usize,
    /// Text read from a window's picture: id, text and place within the window.
    texts: HashMap<String, Vec<Seen>>,
    /// Ids from `texts` that an agent has been told.
    told: HashSet<String>,
    /// Windows where a click in the background did nothing.
    deaf: HashSet<String>,
    current: Option<Target>,
    /// The app the last step acted on, to find its next window when one closes.
    last_pid: Option<i32>,
    /// The elements this batch names by id, as the agent knew them when it wrote the batch.
    meant: HashMap<String, Element<B::Handle>>,
    repeats: repeat::Repeats,
    /// The app of every window that got an id.
    owners: HashMap<String, i32>,
    /// Apps that did not stop changing within the limit.
    restless: HashSet<i32>,
    /// The element the last step used.
    acted: Option<String>,
    /// Windows whose first answer said why there is no picture.
    explained: HashSet<String>,
    /// The last capture, while nothing can have changed since.
    latest: Option<(String, Frame)>,
    /// The picture of each window that `texts` was read from.
    scanned: HashMap<String, Frame>,
    /// The current step typed into a password field.
    typed_secret: bool,
    /// How long this batch has waited for the user to let go of the pointer.
    gave_way: Duration,
    /// Tells Fox when such a wait starts and ends.
    pub on_pause: fn(bool),
}

/// The user counts as done with the pointer once it has been still this long.
const POINTER_REST: Duration = Duration::from_secs(1);
/// Some agents give up on a tool after a minute.
const MOST_GIVING_WAY: Duration = Duration::from_secs(20);
const MOST_THROUGH: usize = 256;

/// What an agent wants a picture for, `None` without a wish, `Some(false)` for never.
fn wants(picture: Option<&str>) -> Option<bool> {
    picture.map(|reason| !reason.trim().eq_ignore_ascii_case("none"))
}

impl<B: Backend> Session<B> {
    pub fn new(backend: B, own: Own, cancelled: Arc<AtomicBool>) -> Self {
        Self {
            backend,
            own,
            cancelled,
            elements: Ids::new('e'),
            known: HashMap::new(),
            window_ids: Ids::new('w'),
            seen: HashMap::new(),
            shots: HashMap::new(),
            pictures: HashMap::new(),
            last_text: 0,
            texts: HashMap::new(),
            told: HashSet::new(),
            deaf: HashSet::new(),
            current: None,
            last_pid: None,
            meant: HashMap::new(),
            repeats: repeat::Repeats::default(),
            owners: HashMap::new(),
            restless: HashSet::new(),
            acted: None,
            explained: HashSet::new(),
            latest: None,
            scanned: HashMap::new(),
            typed_secret: false,
            gave_way: Duration::ZERO,
            on_pause: |_| {},
        }
    }

    /// Waits while the user moves the pointer that the next step would take. Returns whether it did.
    fn give_way(&mut self) -> Result<bool> {
        let start = Instant::now();
        let busy = |backend: &mut B| {
            backend
                .pointer_idle()
                .is_some_and(|idle| idle < POINTER_REST)
        };
        if !busy(&mut self.backend) {
            return Ok(false);
        }
        (self.on_pause)(true);
        let result = loop {
            if let Err(error) = self.stopped() {
                break Err(error);
            }
            if !busy(&mut self.backend) {
                break Ok(true);
            }
            if self.gave_way + start.elapsed() > MOST_GIVING_WAY {
                break Err(fail(
                    "user_active",
                    "The user is using the pointer, so this step did not run. Do what works without `foreground`, or ask them when you may use it.",
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        self.gave_way += start.elapsed();
        (self.on_pause)(false);
        result
    }

    /// The title of the window Fox opens at the end of its setup. No agent's call leads here.
    pub fn test_title(&mut self) -> Result<Option<String>> {
        for pid in self.own.pids.clone() {
            let windows = self.backend.app_windows(pid)?;
            if let Some(window) = windows
                .into_iter()
                .find(|window| window.title.starts_with(TEST_WINDOW))
            {
                return Ok(Some(window.title));
            }
        }
        Ok(None)
    }

    /// Forgets what the last agent saw. Ids are not reused, so an old one cannot hit a new element.
    pub fn release(&mut self) {
        self.backend.release();
        self.elements.forget();
        self.known.clear();
        self.seen.clear();
        self.shots.clear();
        self.pictures.clear();
        self.texts.clear();
        self.told.clear();
        self.owners.clear();
        self.restless.clear();
        self.explained.clear();
        self.latest = None;
        self.scanned.clear();
        self.current = None;
        self.last_pid = None;
    }

    pub fn list(&mut self, input: &ListInput) -> Result<Value> {
        self.latest = None;
        self.stopped()?;
        let windows = self.backend.windows()?;
        let displays = self.backend.displays()?;
        let mut apps: Vec<(i32, Value, Vec<Value>)> = Vec::new();
        for window in &windows {
            let id = self.window_ids.id(&window.key);
            self.owners.insert(window.key.clone(), window.app.pid);
            let mut entry = json!({ "id": id, "title": tree::clip(&window.title, 120) });
            if window.focused {
                entry["focused"] = json!(true);
            }
            if window.minimized {
                entry["minimized"] = json!(true);
            }
            match apps.iter_mut().find(|(pid, ..)| *pid == window.app.pid) {
                Some((_, _, list)) => list.push(entry),
                None => {
                    let mut app = json!({ "name": window.app.name, "id": window.app.id });
                    if window.app.active {
                        app["active"] = json!(true);
                    }
                    if refuse::check(&window.app, &self.own).is_err() {
                        app["off_limits"] = json!(true);
                    }
                    apps.push((window.app.pid, app, vec![entry]));
                }
            }
        }
        let apps: Vec<Value> = apps
            .into_iter()
            .map(|(_, mut app, windows)| {
                app["windows"] = json!(windows);
                app
            })
            .collect();
        let screens: Vec<Value> = displays
            .iter()
            .enumerate()
            .map(|(index, rect)| {
                json!({ "id": format!("screen{}", index + 1), "width": rect.width, "height": rect.height })
            })
            .collect();
        let mut out = json!({ "apps": apps, "screens": screens });
        if let Some(window) = self.likely_window(&windows, input.app.as_deref())
            && let Ok(root) = self.backend.tree(&window)
        {
            let compact = tree::brief(&root, window.rect, &mut self.elements);
            self.learn(&window, &compact);
            out["front"] = self.describe(&window);
            let mut text = compact.text();
            if compact.poor {
                self.picture_poor(&window, None, &mut out, &mut text);
            } else {
                self.explain(&window, &mut out);
            }
            self.note(&window, &mut out);
            out["front"]["screen_text"] = json!(text);
            if !compact.truncated {
                self.seen.insert(window.key.clone(), compact.lines);
            }
            self.last_pid = Some(window.app.pid);
            self.current = Some(Target::Window(window.key));
        }
        Ok(out)
    }

    /// The window the user most likely means: the front one, or the one behind Fox.
    /// Nothing is read when a dialog that only the user may answer is in front.
    fn likely_window(&self, windows: &[Window], app: Option<&str>) -> Option<Window> {
        let candidates = windows.iter().filter(|window| {
            !window.minimized
                && match app {
                    Some(app) => window.app.name.to_lowercase().contains(&app.to_lowercase()),
                    None => !refuse::is_own(&window.app, &self.own),
                }
        });
        pick(candidates)
            .filter(|window| refuse::check(&window.app, &self.own).is_ok())
            .cloned()
    }

    fn menu_bar_items(&mut self) -> Result<Vec<MenuBarItem<B::Handle>>> {
        let own = &self.own;
        let cancelled = self.cancelled.clone();
        self.backend
            .menu_bar_items(&|app| refuse::check(app, own).is_ok(), &|| {
                not_stopped(&cancelled)
            })
    }

    fn click_menu_bar(&mut self, input: &ActInput) -> Result<Value> {
        let [step] = input.steps.as_slice() else {
            return Err(fail("invalid", "Send one menu bar click at a time."));
        };
        let name = step
            .at
            .on
            .as_deref()
            .filter(|_| {
                step.action == Do::Click
                    && step.button.unwrap_or(Button::Left) == Button::Left
                    && step.count.unwrap_or(1) == 1
                    && step.modifiers.is_empty()
                    && step.at.x.is_none()
                    && step.at.y.is_none()
                    && step.repeat.is_none()
            })
            .ok_or_else(|| fail("invalid", "Click a menu bar icon by name."))?;
        self.stopped()?;
        let items = self.menu_bar_items()?;
        let mut matching = items.iter().filter(|item| {
            item.name.eq_ignore_ascii_case(name) || menu_bar_label(item).eq_ignore_ascii_case(name)
        });
        let item = matching.next().ok_or_else(|| {
            fail(
                "not_found",
                format!(r#"No menu bar icon is named "{name}"."#),
            )
        })?;
        if matching.next().is_some() {
            return Err(fail(
                "ambiguous",
                "Use the icon name and owner shown by look.",
            ));
        }
        refuse::check_act(&item.app, &self.own)?;
        let before = self.backend.app_windows(item.app.pid)?;
        let cancelled = self.cancelled.clone();
        let confirmed = self
            .backend
            .press_menu_bar_item(item, &|| not_stopped(&cancelled))?;
        self.settle(Settle::between_steps(SETTLE_LIMIT));
        self.stopped()?;
        if let Some(menu) = self.backend.menu_bar_contents(item) {
            self.stopped()?;
            let text = tree::all(&menu, &mut Ids::new('m'))
                .lines
                .into_iter()
                .map(|line| format!("{}{}", "  ".repeat(line.depth), line.text))
                .collect::<Vec<_>>()
                .join("\n");
            if !text.is_empty() {
                return Ok(json!({ "done": 1, "screen_text": text }));
            }
        }

        self.stopped()?;
        let after = self.backend.app_windows(item.app.pid)?;
        self.stopped()?;
        let opened = after.iter().find(|window| {
            !window.minimized
                && !before.iter().any(|old| {
                    old.key == window.key
                        && !old.minimized
                        && (!window.focused || old.focused)
                        && (!window.app.active || old.app.active)
                })
        });
        if let Some(window) = opened {
            refuse::check(&window.app, &self.own)?;
            self.current = Some(Target::Window(window.key.clone()));
            self.last_pid = Some(window.app.pid);
            let mut out = json!({
                "done": 1,
                "window": self.describe(window),
                "screen_text": self.read(window)?.text(),
            });
            self.note(window, &mut out);
            return Ok(out);
        }
        if !confirmed {
            return Err(fail(
                "failed",
                "The icon did not respond and no menu or window appeared.",
            ));
        }
        Ok(json!({ "done": 1, "screen_text": "No menu or window was reported." }))
    }

    pub fn look(&mut self, input: &LookInput) -> Result<Value> {
        self.latest = None;
        self.stopped()?;
        if input.window.is_none() && is_menu_bar(input.app.as_deref()) {
            if input.inside.is_some()
                || input.region.is_some()
                || wants(input.picture.as_deref()) == Some(true)
            {
                return Err(fail("invalid", "Menu bar look lists icons by name."));
            }
            let items = self.menu_bar_items()?;
            self.stopped()?;
            let query = input.find.as_deref().map(str::to_lowercase);
            let list = items
                .iter()
                .map(menu_bar_label)
                .filter(|label| {
                    query
                        .as_ref()
                        .is_none_or(|query| label.to_lowercase().contains(query))
                })
                .collect::<Vec<_>>();
            return Ok(json!({ "screen_text": list.join("\n") }));
        }
        let named = input.window.is_some() || input.app.is_some();
        let (target, left_out) = if named {
            let target = self.target(input.window.as_deref(), input.app.as_deref())?;
            (target, None)
        } else {
            self.open_target()?
        };
        self.current = Some(target.clone());
        let mut out = json!({});
        if let Some(left_out) = left_out {
            out["left_out"] = json!(left_out);
        }
        match &target {
            Target::Screen(index) => {
                if input.find.is_some() || input.inside.is_some() {
                    return Err(fail(
                        "invalid",
                        "find and inside read one window. Pass its window id instead of a screen.",
                    ));
                }
                out["window"] = json!({ "id": format!("screen{}", index + 1) });
            }
            Target::Window(key) => {
                let window = self.window(key)?;
                refuse::check(&window.app, &self.own)?;
                out["window"] = self.describe(&window);
                if !(input.region.is_some() && input.find.is_none() && input.inside.is_none()) {
                    let mut poor = false;
                    let mut text = if let Some(query) = &input.find {
                        let root = self.backend.tree(&window)?;
                        let found = tree::search(&root, query, &mut self.elements);
                        self.learn(&window, &found);
                        if found.lines.is_empty() {
                            format!("Nothing in this window matches \"{query}\".")
                        } else {
                            found.text()
                        }
                    } else if let Some(id) = &input.inside {
                        let element = self.known_element(id)?.1;
                        let root = self.backend.tree(&window)?;
                        let found = tree::inside(&root, &element.handle, &mut self.elements)
                            .ok_or_else(|| gone(id, &element))?;
                        self.learn(&window, &found);
                        found.text()
                    } else {
                        let compact = self.read(&window)?;
                        self.seen.insert(key.clone(), compact.lines.clone());
                        poor = compact.poor;
                        compact.text()
                    };
                    let wish = wants(input.picture.as_deref());
                    if poor && input.region.is_none() && wish != Some(true) {
                        self.picture_poor(&window, wish, &mut out, &mut text);
                    } else if !poor && wish.is_none() && input.region.is_none() {
                        self.explain(&window, &mut out);
                    } else if poor {
                        self.add_seen_text(&window, &mut out, &mut text);
                    }
                    out["screen_text"] = json!(text);
                }
                self.note(&window, &mut out);
            }
        }
        let wish = wants(input.picture.as_deref()) == Some(true);
        if wish || input.region.is_some() || matches!(target, Target::Screen(_)) {
            let small = wish && input.region.is_none() && out.get("note").is_none();
            let edge = input.max_edge.or(small.then_some(SMALL_EDGE));
            out["screenshot"] = self.shoot(&target, input.region, edge)?;
        }
        Ok(out)
    }

    pub fn act(&mut self, input: &ActInput) -> Result<Value> {
        self.latest = None;
        if input.window.is_none() && is_menu_bar(input.app.as_deref()) {
            return self.click_menu_bar(input);
        }
        if input.steps.is_empty() || input.steps.len() > MAX_STEPS {
            return Err(fail("invalid", format!("Pass 1 to {MAX_STEPS} steps.")));
        }
        // An app that is not open yet is what an open step is for.
        let opens = input.steps[0].action == Do::Open;
        let closed = opens
            && match input.app.as_deref() {
                Some(app) => self
                    .backend
                    .windows_where(&|known| is_app(known, app))?
                    .is_empty(),
                None => true,
            };
        if input.window.is_some() || !closed {
            let target = self.target(input.window.as_deref(), input.app.as_deref())?;
            if let Target::Window(key) = &target {
                self.last_pid = Some(self.window(key)?.app.pid);
            }
            self.current = Some(target);
        }
        // The picture before the steps shows afterwards which part changed.
        if wants(input.picture.as_deref()) == Some(true)
            && let Some(target @ Target::Window(key)) = &self.current.clone()
            && !self.pictures.contains_key(key)
            && let Ok(window) = self.window(key)
            && refuse::check(&window.app, &self.own).is_ok()
            && let Ok(frame) = self.grab(target, false)
        {
            self.keep(key, &frame);
        }
        self.acted = None;
        self.repeats = repeat::Repeats::default();
        self.gave_way = Duration::ZERO;
        self.meant = input
            .steps
            .iter()
            .filter_map(|step| step.at.on.as_deref())
            .filter_map(|id| Some((id.to_owned(), self.known.get(id)?.1.clone())))
            .collect();
        let mut used = BTreeSet::new();
        let mut done = 0;
        let mut failed = None;
        let mut settled = true;
        let mut secret = Vec::new();
        for (index, step) in input.steps.iter().enumerate() {
            self.typed_secret = false;
            let focused = self.focused_window(self.last_pid);
            let started = Instant::now();
            let front = self.backend.front_app();
            let result = self
                .stopped()
                .and_then(|()| self.step_or_repeat(index + 1, step, &mut used));
            if let Err(error) = result {
                failed = Some((index, step.action, error));
                break;
            }
            done += 1;
            if self.typed_secret {
                secret.push(index + 1);
            }
            let limit = SETTLE_LIMIT;
            // A wait step has already seen what it waited for.
            let last = index + 1 == input.steps.len() && step.action != Do::Wait;
            settled = self.settle(if last {
                Settle::after_last_step(limit)
            } else {
                Settle::between_steps(limit)
            });
            if step.action != Do::Open {
                self.follow(focused);
            }
            // An app that opens a dialog brings itself to the front, over what the user is doing.
            let invited = step.foreground || (step.action == Do::Focus && !has_place(&step.at));
            if let Some(front) = front.filter(|_| !invited)
                && self.last_pid != Some(front)
                && self.backend.front_app() == self.last_pid
            {
                self.backend.give_back(front, started.elapsed());
            }
        }
        let mut out = json!({ "done": done, "of": input.steps.len() });
        if !self.gave_way.is_zero() {
            out["waited_for_user"] = json!(format!(
                "{:.1} s, because the user was moving the pointer. They may have changed something.",
                self.gave_way.as_secs_f64()
            ));
        }
        if !self.repeats.done.is_empty() {
            out["repeated"] = json!(self.repeats.done);
            if self.repeats.skipped {
                out["rows_skipped"] = json!(
                    "It scrolled more than a page at a time. Leave `count` out to read every row."
                );
            }
        }
        if !secret.is_empty() {
            out["typed_into_a_password_field"] = json!(secret);
        }
        if let Some((index, action, error)) = &failed {
            out["failed"] = json!({
                "step": index + 1,
                "do": action,
                "code": error.code,
                "message": error.message,
            });
            if !error.missing.is_empty() {
                out["failed"]["missing"] = json!(error.missing);
            }
            // The user took control back, so nothing more is read from their screen.
            if error.code == "stopped" {
                return Ok(out);
            }
        }
        if self.stopped().is_err() {
            return Ok(out);
        }
        if !settled {
            out["still_changing"] = json!(true);
        }
        if used.contains("pointer") {
            out["used_real_pointer"] = json!(true);
        }
        if used.contains("keyboard") {
            out["used_real_keyboard"] = json!(true);
        }
        let Some(target) = self.current.clone() else {
            return Ok(out);
        };
        let mut acted = input.steps.iter().take(done);
        let acted = acted.any(|step| step.action != Do::Wait);
        let mut pictured = wants(input.picture.as_deref()) != Some(true);
        match &target {
            Target::Window(key) => match self.window(key) {
                Ok(window) if refuse::check(&window.app, &self.own).is_err() => return Ok(out),
                Ok(window) => {
                    match self.read_changed(&window, acted) {
                        Ok(compact) => {
                            let before = self.seen.insert(key.clone(), compact.lines.clone());
                            let elements = match before {
                                None => Some(compact.text()),
                                Some(before) => tree::diff(&before, &compact.lines),
                            };
                            out["changes"] = json!(if compact.poor {
                                pictured = true;
                                self.poor_changes(&window, elements, input, &used, &mut out)
                            } else {
                                elements.unwrap_or_else(|| {
                                    if used.contains("background") {
                                        out["unconfirmed"] = json!(true);
                                    }
                                    nothing_changed(&used)
                                })
                            });
                            if !compact.poor && input.picture.is_none() {
                                self.explain(&window, &mut out);
                            }
                            if let Some(line) = self.now_reads(&compact, &out) {
                                let changes = out["changes"].as_str().unwrap_or_default();
                                out["changes"] = json!(format!("{changes}\n{line}"));
                            }
                        }
                        Err(error) => out["changes"] = json!(error.message),
                    }
                    out["window"] = self.describe(&window);
                    if let Some(about) = self.about(&window) {
                        out["note"] = json!(about);
                    }
                }
                Err(_) => out["changes"] = json!("The window closed."),
            },
            Target::Screen(index) => {
                out["window"] = json!({ "id": format!("screen{}", index + 1) });
            }
        }
        let key = match &target {
            Target::Window(key) => Some(key.as_str()),
            Target::Screen(_) => None,
        };
        let changes = out["changes"].as_str().unwrap_or_default();
        if let Some(changes) = self.add_passed(key, changes) {
            out["changes"] = json!(changes);
        }
        if !pictured {
            match self.shoot_changed(&target, input.max_edge) {
                Ok(Some(shot)) => out["screenshot"] = shot,
                Ok(None) => {
                    out["no_picture"] = json!("The window looks the same as before the steps.");
                }
                Err(error) => out["screenshot_failed"] = json!(error.message),
            }
        }
        Ok(out)
    }

    /// The control that was used last, when the changes do not name it: that it stayed as it was
    /// is an answer too.
    fn now_reads(&self, compact: &Compact<B::Handle>, out: &Value) -> Option<String> {
        let id = self.acted.as_deref()?;
        let line = compact.lines.iter().find(|line| line.id == id)?;
        let changes = out["changes"].as_str()?;
        let named = changes
            .lines()
            .any(|change| change.split_whitespace().any(|word| word == id));
        (!named).then(|| format!("= {id} {}", line.text))
    }

    fn explain(&mut self, window: &Window, out: &mut Value) {
        if self.explained.insert(window.key.clone()) {
            out["no_picture"] = json!(NO_PICTURE);
        }
    }

    /// Reads a window after a step. Some buttons act only a moment after they are pressed, so a
    /// window that looks unchanged is read again until `LATE` has passed.
    fn read_changed(&mut self, window: &Window, acted: bool) -> Result<Compact<B::Handle>> {
        let start = Instant::now();
        loop {
            let compact = self.read(window)?;
            let left = LATE.saturating_sub(start.elapsed());
            let same = self
                .seen
                .get(&window.key)
                .is_some_and(|before| tree::diff(before, &compact.lines).is_none());
            if !acted || compact.poor || !same || left.is_zero() {
                return Ok(compact);
            }
            if self.wait(left)? {
                self.settle(Settle::between_steps(SETTLE_LIMIT));
            }
        }
    }

    fn stopped(&self) -> Result<()> {
        not_stopped(&self.cancelled)
    }

    /// Waits up to `limit` for a change, and notices Stop within a tick.
    fn wait(&mut self, limit: Duration) -> Result<bool> {
        self.latest = None;
        let start = Instant::now();
        loop {
            self.stopped()?;
            let left = limit.saturating_sub(start.elapsed());
            if left.is_zero() {
                return Ok(false);
            }
            if self.backend.wait_event(left.min(TICK)) {
                return Ok(true);
            }
        }
    }

    fn settle(&mut self, settle: Settle) -> bool {
        let _span = timing::span("settle");
        let restless = self.last_pid.filter(|pid| self.restless.contains(pid));
        let settle = Settle {
            limit: restless.map_or(settle.limit, |_| settle.limit.min(RESTLESS)),
            ..settle
        };
        let start = Instant::now();
        let mut last = None;
        loop {
            let left = settle.due(last).saturating_sub(start.elapsed());
            if left.is_zero() {
                let settled = settle.settled(last);
                if let Some(pid) = self.last_pid {
                    if settled {
                        self.restless.remove(&pid);
                    } else {
                        self.restless.insert(pid);
                    }
                }
                return settled;
            }
            match self.wait(left) {
                Ok(true) => last = Some(start.elapsed()),
                Ok(false) => {}
                Err(_) => return true,
            }
        }
    }

    fn describe(&mut self, window: &Window) -> Value {
        self.owners.insert(window.key.clone(), window.app.pid);
        let mut out = json!({
            "id": self.window_ids.id(&window.key),
            "app": window.app.name,
            "title": tree::clip(&window.title, 200),
        });
        if refuse::is_remote(&window.app) {
            out["remote"] = json!(true);
        }
        if self.deaf.contains(&window.key) {
            out["background_clicks"] = json!("ignored");
        }
        out
    }

    fn note(&self, window: &Window, out: &mut Value) {
        if let Some(about) = self.about(window) {
            let before = out["note"].as_str().map(|note| format!(" {note}"));
            out["note"] = json!(format!("{about}{}", before.unwrap_or_default()));
        }
    }

    fn about(&self, window: &Window) -> Option<&'static str> {
        if refuse::is_remote(&window.app) {
            Some(if self.own.no_limits {
                REMOTE_NO_LIMITS
            } else {
                REMOTE
            })
        } else {
            refuse::is_access_dialog(&window.app).then_some(FOR_PEOPLE)
        }
    }

    pub fn set_no_limits(&mut self, no_limits: bool) {
        self.own.no_limits = no_limits;
    }

    /// Adds what a picture tells about a window whose elements say too little.
    fn picture_poor(
        &mut self,
        window: &Window,
        wish: Option<bool>,
        out: &mut Value,
        text: &mut String,
    ) {
        if wish != Some(false) {
            let target = Target::Window(window.key.clone());
            match self.shoot(&target, None, None) {
                Ok(shot) => out["screenshot"] = shot,
                Err(error) => out["screenshot_failed"] = json!(error.message),
            }
        }
        self.add_seen_text(window, out, text);
    }

    fn add_seen_text(&mut self, window: &Window, out: &mut Value, text: &mut String) {
        self.scan(window);
        let seen = self.texts.get(&window.key).map_or(&[][..], Vec::as_slice);
        out["note"] = json!(if seen.is_empty() {
            NOT_READABLE
        } else {
            READ_FROM_PICTURE
        });
        for (id, words, _) in seen {
            self.told.insert(id.clone());
            text.push_str(&format!("\n{id} seen \"{words}\""));
        }
    }

    /// Reads the text in a window's picture. Empty where this system cannot.
    fn scan(&mut self, window: &Window) -> Option<Frame> {
        if self.stopped().is_err() {
            self.texts.remove(&window.key);
            return None;
        }
        let Ok(frame) = self.grab(&Target::Window(window.key.clone()), false) else {
            self.texts.remove(&window.key);
            return None;
        };
        // Reading takes longer than everything else, and the same picture has the same text.
        let known = self.scanned.get(&window.key).is_some_and(|known| {
            (known.width, known.height, known.rect) == (frame.width, frame.height, frame.rect)
                && known.rgba == frame.rgba
        });
        if known && self.texts.contains_key(&window.key) {
            return Some(frame);
        }
        let before = self.texts.remove(&window.key).unwrap_or_default();
        let mut texts = self.backend.read_text(&frame);
        texts.truncate(MAX_SEEN);
        let now: Vec<(String, Rect)> = texts
            .into_iter()
            .map(|(words, rect)| {
                let place = Rect {
                    x: rect.x - window.rect.x,
                    y: rect.y - window.rect.y,
                    ..rect
                };
                (tree::clip(&words, 120).replace('"', "'"), place)
            })
            .collect();
        let texts = now.iter().map(|(words, place)| {
            let id = same_text(&before, &now, words, place).map_or_else(
                || {
                    self.last_text += 1;
                    format!("t{}", self.last_text)
                },
                |(id, ..)| id.clone(),
            );
            (id, words.clone(), *place)
        });
        let texts = texts.collect();
        self.texts.insert(window.key.clone(), texts);
        self.scanned.insert(window.key.clone(), frame.clone());
        Some(frame)
    }

    /// Reads the window's picture again and says where a text is now, by id or by its exact words.
    fn seen_spot(&mut self, window: &Window, on: &str) -> Result<Option<Point>> {
        self.scan(window);
        self.stopped()?;
        let now = self.texts.get(&window.key).map_or(&[][..], Vec::as_slice);
        let wanted = on.trim().to_lowercase().replace('"', "");
        let wanted = wanted.strip_prefix("seen ").unwrap_or(&wanted);
        let mut hits = now
            .iter()
            .filter(|(id, words, _)| id == wanted || words.to_lowercase() == wanted);
        match (hits.next(), hits.next()) {
            (Some((_, _, place)), None) => {
                let center = place.center();
                Ok(Some(Point {
                    x: window.rect.x + center.x,
                    y: window.rect.y + center.y,
                }))
            }
            (Some(_), Some(_)) => Err(fail(
                "ambiguous",
                format!(
                    "\"{on}\" is in the picture more than once. Use an id:{}",
                    listed(now)
                ),
            )),
            (None, _) if is_text_id(wanted) => Err(fail(
                "stale",
                format!(
                    "The window changed and {on} is gone or not certain any more, so nothing was clicked. Text in the picture now:{}",
                    listed(now)
                ),
            )),
            (None, _) => Ok(None),
        }
    }

    /// After a batch in a window that reports little: its picture, if that changed.
    fn poor_changes(
        &mut self,
        window: &Window,
        elements: Option<String>,
        input: &ActInput,
        used: &BTreeSet<&'static str>,
        out: &mut Value,
    ) -> String {
        let target = Target::Window(window.key.clone());
        let before = self.pictures.get(&window.key).cloned();
        let mut frame = self.grab(&target, false);
        if let Ok(frame) = &frame {
            self.keep(&window.key, frame);
        }
        let mut unchanged = self.looks_like(window, before.as_ref());
        if unchanged && elements.is_none() && !used.is_empty() {
            let _ = self.wait(REPAINT);
            if self.stopped().is_err() {
                return String::new();
            }
            frame = self.grab(&target, false);
            if let Ok(frame) = &frame {
                self.keep(&window.key, frame);
            }
            unchanged = self.looks_like(window, before.as_ref());
        }
        let unmoved = unchanged && elements.is_none();
        if used.contains("background") {
            if unmoved && !used.contains("pointer") {
                self.deaf.insert(window.key.clone());
            } else if !unmoved && !used.contains("pointer") {
                self.deaf.remove(&window.key);
            }
        }
        let wanted =
            wants(input.picture.as_deref()) != Some(false) && !(unchanged && before.is_some());
        match frame {
            Ok(frame) if wanted => {
                let area = match before.as_ref().zip(self.pictures.get(&window.key)) {
                    Some((before, now)) => image::changed(before, now).unwrap_or(frame.rect),
                    None => frame.rect,
                };
                match self.part(&target, area, frame, input.max_edge) {
                    Ok(shot) => out["screenshot"] = shot,
                    Err(error) => out["screenshot_failed"] = json!(error.message),
                }
            }
            Ok(_) => {}
            Err(error) => out["screenshot_failed"] = json!(error.message),
        }
        if unmoved {
            if used.contains("background") {
                out["unconfirmed"] = json!(true);
                return "Nothing changed, in the picture either. This window seems to ignore the background: repeat the step with foreground.".to_owned();
            }
            return "Nothing changed, in the picture either.".to_owned();
        }
        self.scan(window);
        let fresh = self
            .texts
            .get(&window.key)
            .into_iter()
            .flatten()
            .filter(|(id, ..)| self.told.insert(id.clone()))
            .map(|(id, words, _)| format!("+ {id} seen \"{words}\""));
        let mut lines: Vec<String> = elements.into_iter().chain(fresh).collect();
        if lines.is_empty() {
            let text = if out.get("screenshot_failed").is_some() {
                "The elements did not change. Without a picture Fox cannot tell whether anything else did."
            } else {
                "The picture changed, the elements did not."
            };
            lines.push(text.to_owned());
        }
        lines.join("\n")
    }

    fn looks_like(&self, window: &Window, before: Option<&Frame>) -> bool {
        match (before, self.pictures.get(&window.key)) {
            (Some(before), Some(now)) => image::same(before, now),
            _ => false,
        }
    }

    fn window(&mut self, key: &str) -> Result<Window> {
        if let Some(pid) = self.last_pid
            && let Ok(windows) = self.backend.app_windows(pid)
            && let Some(window) = windows.into_iter().find(|window| window.key == key)
        {
            return Ok(window);
        }
        self.backend
            .windows()?
            .into_iter()
            .find(|window| window.key == key)
            .ok_or_else(|| {
                fail(
                    "not_found",
                    "That window is closed. List the windows again.",
                )
            })
    }

    fn target(&mut self, id: Option<&str>, app: Option<&str>) -> Result<Target> {
        if let Some(id) = id {
            if let Some(number) = id.strip_prefix("screen") {
                let index = number.parse::<usize>().unwrap_or(1).max(1) - 1;
                if index >= self.backend.displays()?.len() {
                    return Err(fail("not_found", format!("There is no display \"{id}\".")));
                }
                return Ok(Target::Screen(index));
            }
            let owner = self.owners.iter().find_map(|(key, pid)| {
                (self.window_ids.known(key).as_deref() == Some(id)).then(|| (key.clone(), *pid))
            });
            if let Some((key, pid)) = owner
                && let Ok(windows) = self.backend.app_windows(pid)
                && windows.iter().any(|window| window.key == key)
            {
                return Ok(Target::Window(key));
            }
            for window in self.backend.windows()? {
                if self.window_ids.id(&window.key) == id {
                    return Ok(Target::Window(window.key));
                }
            }
            return Err(fail(
                "not_found",
                format!("There is no window \"{id}\". List the windows again."),
            ));
        }
        if let Some(app) = app {
            let windows = self.backend.windows_where(&|known| is_app(known, app))?;
            let window = pick(windows.iter());
            return window
                .map(|window| Target::Window(window.key.clone()))
                .ok_or_else(|| {
                    fail(
                        "not_found",
                        format!("\"{app}\" has no open window. Use an open step to start it."),
                    )
                });
        }
        if let Some(Target::Window(key)) = &self.current
            && let Some(pid) = self.owners.get(key)
            && let Ok(windows) = self.backend.app_windows(*pid)
            && windows.iter().any(|window| window.key == *key)
        {
            return Ok(Target::Window(key.clone()));
        }
        let windows = self.backend.windows()?;
        match &self.current {
            Some(Target::Window(key)) if windows.iter().any(|window| window.key == *key) => {
                return Ok(Target::Window(key.clone()));
            }
            Some(Target::Screen(index)) => return Ok(Target::Screen(*index)),
            _ => {}
        }
        let own = &self.own;
        pick(
            windows
                .iter()
                .filter(|window| !refuse::is_own(&window.app, own)),
        )
        .map(|window| Target::Window(window.key.clone()))
        .ok_or_else(|| fail("not_found", "No window is open."))
    }

    /// The window a look without a name means, and what it passed over because only the user may use it.
    fn open_target(&mut self) -> Result<(Target, Option<String>)> {
        let target = self.target(None, None)?;
        let Target::Window(key) = &target else {
            return Ok((target, None));
        };
        let front = self.window(key)?;
        if refuse::check(&front.app, &self.own).is_ok() {
            return Ok((target, None));
        }
        let left_out = format!(
            "\"{}\" is left out, because only the user may use it. Other apps work: name one in `app`, or start it with an open step of computer_act.",
            front.app.name
        );
        let windows = self.backend.windows()?;
        let open = windows
            .iter()
            .filter(|window| refuse::check(&window.app, &self.own).is_ok());
        match pick(open) {
            Some(window) => Ok((Target::Window(window.key.clone()), Some(left_out))),
            None => Err(fail("not_found", left_out)),
        }
    }

    fn read(&mut self, window: &Window) -> Result<Compact<B::Handle>> {
        let root = self.backend.tree(window)?;
        let compact = tree::compact(&root, window.rect, &mut self.elements);
        self.learn(window, &compact);
        Ok(compact)
    }

    fn learn(&mut self, window: &Window, compact: &Compact<B::Handle>) {
        for (id, element) in &compact.elements {
            self.known
                .insert(id.clone(), (window.key.clone(), element.clone()));
        }
    }

    fn known_element(&self, id: &str) -> Result<(String, Element<B::Handle>)> {
        self.known.get(id).cloned().ok_or_else(|| {
            fail(
                "not_found",
                format!("There is no element \"{id}\". Look at the window again."),
            )
        })
    }

    fn shoot(
        &mut self,
        target: &Target,
        region: Option<Rect>,
        max_edge: Option<usize>,
    ) -> Result<Value> {
        let area = region
            .map(|region| self.shot(target)?.region(region))
            .transpose()?;
        let frame = self.grab(target, area.is_some())?;
        if let Target::Window(key) = target
            && area.is_none()
        {
            self.keep(key, &frame);
        }
        let frame = match area {
            Some(area) => image::crop(&frame, area)?,
            None => frame,
        };
        self.send(target, frame, max_edge)
    }

    fn grab(&mut self, target: &Target, full: bool) -> Result<Frame> {
        match target {
            Target::Window(key) => {
                if !full
                    && let Some((known, frame)) = &self.latest
                    && known == key
                {
                    return Ok(frame.clone());
                }
                let window = self.window(key)?;
                let frame = self.backend.capture_window(&window, full)?;
                if !full {
                    self.latest = Some((key.clone(), frame.clone()));
                }
                Ok(frame)
            }
            Target::Screen(index) => self.backend.capture_display(*index, &self.own.pids, full),
        }
    }

    /// Remembers what a window looks like, to find what the next steps change.
    fn keep(&mut self, key: &str, frame: &Frame) {
        let _span = timing::span("shrink");
        let small = image::shrink(frame.clone(), MAX_EDGE, MAX_PATCHES);
        self.pictures.insert(key.to_owned(), small);
    }

    /// The part of a window that the steps changed. `None` when it looks the same.
    fn shoot_changed(&mut self, target: &Target, max_edge: Option<usize>) -> Result<Option<Value>> {
        let Target::Window(key) = target else {
            return self.shoot(target, None, max_edge).map(Some);
        };
        let before = self.pictures.get(key).cloned();
        let frame = self.grab(target, false)?;
        self.keep(key, &frame);
        let area = match before.as_ref().zip(self.pictures.get(key)) {
            Some((before, now)) => image::changed(before, now),
            None => Some(frame.rect),
        };
        area.map(|area| self.part(target, area, frame, max_edge))
            .transpose()
    }

    fn part(
        &mut self,
        target: &Target,
        area: Rect,
        frame: Frame,
        max_edge: Option<usize>,
    ) -> Result<Value> {
        let whole = frame.rect;
        // A little of what is around tells the agent where it is.
        let area = Rect {
            x: area.x - MARGIN,
            y: area.y - MARGIN,
            width: area.width + 2.0 * MARGIN,
            height: area.height + 2.0 * MARGIN,
        };
        if area.width * area.height >= 0.6 * whole.width * whole.height {
            return self.send(target, frame, max_edge);
        }
        let frame = image::crop(&frame, area)?;
        self.send(target, frame, max_edge.or(Some(SMALL_EDGE)))
    }

    fn send(&mut self, target: &Target, frame: Frame, max_edge: Option<usize>) -> Result<Value> {
        let _span = timing::span("encode");
        let edge = max_edge.unwrap_or(MAX_EDGE).clamp(64, LARGEST_EDGE);
        let patches = if max_edge.is_some_and(|edge| edge > MAX_EDGE) {
            LARGEST_PATCHES
        } else {
            MAX_PATCHES
        };
        let frame = image::shrink(frame, edge, patches);
        let png = image::encode(&frame)?;
        self.shots.insert(
            target.key(),
            Shot {
                width: frame.width,
                height: frame.height,
                rect: frame.rect,
            },
        );
        let shot = json!({
            "mimeType": "image/png",
            "width": frame.width,
            "height": frame.height,
            "data": base64::engine::general_purpose::STANDARD.encode(png),
        });
        Ok(shot)
    }

    fn shot(&self, target: &Target) -> Result<&Shot> {
        self.shots.get(&target.key()).ok_or_else(|| {
            fail(
                "invalid",
                "x and y are positions in the last picture of this window. Look with `picture` first.",
            )
        })
    }

    fn focused_window(&mut self, pid: Option<i32>) -> Option<String> {
        let windows = self.backend.app_windows(pid?).ok()?;
        windows
            .into_iter()
            .find(|window| window.focused)
            .map(|window| window.key)
    }

    /// Moves on to a dialog or window the last step opened, or away from one it closed.
    fn follow(&mut self, focused_before: Option<String>) {
        let Some(Target::Window(key)) = &self.current else {
            return;
        };
        let Some(Ok(windows)) = self.last_pid.map(|pid| self.backend.app_windows(pid)) else {
            return;
        };
        let focused = windows.iter().find(|window| window.focused);
        let next = if windows.iter().any(|window| window.key == *key) {
            focused.filter(|window| Some(&window.key) != focused_before.as_ref())
        } else {
            focused.or_else(|| windows.first())
        };
        if let Some(window) = next {
            self.current = Some(Target::Window(window.key.clone()));
            self.backend.watch(window);
        }
    }

    fn step(&mut self, step: &Step, used: &mut BTreeSet<&'static str>) -> Result<()> {
        self.latest = None;
        self.acted = None;
        if step.action == Do::Open {
            let app = require(step.app.as_deref(), "app", "open")?;
            return self.open(app);
        }
        if step.action == Do::Wait && step.text.is_none() {
            let limit = Duration::from_millis(step.timeout_ms.unwrap_or(1_000)).min(LONGEST_WAIT);
            self.settle(Settle {
                first: limit,
                quiet: Duration::from_millis(250),
                limit,
            });
            return self.stopped();
        }
        let target = self
            .current
            .clone()
            .ok_or_else(|| fail("not_found", "Name a window or an app first."))?;
        let window = match &target {
            Target::Window(key) => self.window(key)?,
            Target::Screen(_) => match step.action {
                Do::Click | Do::Scroll | Do::Drag => {
                    let at = self.point(&target, &step.at)?;
                    self.backend
                        .window_at(at)?
                        .ok_or_else(|| fail("not_found", "No window is at that position."))?
                }
                Do::Type | Do::Key => pick(self.backend.windows()?.iter())
                    .cloned()
                    .ok_or_else(|| fail("not_found", "No window is open."))?,
                _ => {
                    return Err(fail(
                        "invalid",
                        "This step needs a window. Pass its window id instead of a screen.",
                    ));
                }
            },
        };
        refuse::check_act(&window.app, &self.own)?;
        self.last_pid = Some(window.app.pid);
        self.backend.watch(&window);
        if step.foreground {
            self.give_way()?;
            self.raise(&window)?;
            self.settle(Settle::between_steps(SETTLE_LIMIT));
        }
        match step.action {
            Do::Click => self.click(&target, &window, step, used),
            Do::Set => {
                let text = require(step.text.as_deref(), "text", "set")?;
                self.set(&target, &window, step, text, used)
            }
            Do::Type => {
                let text = require(step.text.as_deref(), "text", "type")?;
                if has_place(&step.at) {
                    self.focus(&target, &window, step, used)?;
                }
                self.type_text(&window, text, used)
            }
            Do::Key => {
                let chord = keys::parse(require(step.keys.as_deref(), "keys", "key")?)?;
                if has_place(&step.at) {
                    self.focus(&target, &window, step, used)?;
                }
                for _ in 0..step.count.unwrap_or(1).clamp(1, 100) {
                    self.key(&window, chord, used)?;
                }
                Ok(())
            }
            Do::Scroll => {
                let at = if has_place(&step.at) {
                    self.spot_point(&target, &window, step)?
                } else {
                    window.rect.center()
                };
                let lines = step.count.unwrap_or_else(|| self.lines(&window, step));
                let lines = lines.clamp(1, 1_000) as i32;
                let (right, down) = match step.direction.unwrap_or(Direction::Down) {
                    Direction::Up => (0, -lines),
                    Direction::Down => (0, lines),
                    Direction::Left => (-lines, 0),
                    Direction::Right => (lines, 0),
                };
                let event = Pointer::Scroll { at, right, down };
                self.pointer(&window, &event, step.foreground, used)
            }
            Do::Drag => {
                let from = self.spot_point(&target, &window, step)?;
                let place = step
                    .to
                    .as_ref()
                    .ok_or_else(|| fail("invalid", "A drag step needs \"to\"."))?;
                let to = match self.spot(&target, &window, place, Do::Drag, FIND_LIMIT)? {
                    Spot::Point(point) => point,
                    Spot::Element(id, element) => center(&id, &element)?,
                };
                if step.through.len() > MOST_THROUGH {
                    return Err(fail(
                        "invalid",
                        format!("Pass at most {MOST_THROUGH} points in \"through\"."),
                    ));
                }
                let mut path = vec![from];
                for [x, y] in &step.through {
                    let at = self.shot(&target)?.to_screen(*x, *y)?;
                    if !window.rect.contains(at) {
                        return Err(fail(
                            "invalid",
                            format!("[{x}, {y}] in \"through\" is outside the window."),
                        ));
                    }
                    path.push(at);
                }
                path.push(to);
                self.pointer(&window, &Pointer::Drag { path }, step.foreground, used)
            }
            Do::Menu => {
                let path = step.path.as_deref().unwrap_or_default();
                if path.is_empty() {
                    return Err(fail(
                        "invalid",
                        "A menu step needs \"path\", such as [\"File\", \"Save\"].",
                    ));
                }
                let flag = self.cancelled.clone();
                self.backend.menu(&window, path, &|| not_stopped(&flag))
            }
            Do::Focus => {
                if has_place(&step.at) {
                    self.focus(&target, &window, step, used)
                } else {
                    self.raise(&window)
                }
            }
            Do::Wait => self.wait_for(&window, step),
            Do::Open => unreachable!("handled above"),
        }
    }

    fn open(&mut self, app: &str) -> Result<()> {
        let running = self.backend.windows_where(&|known| is_app(known, app))?;
        if let Some(window) = running.first() {
            refuse::check_act(&window.app, &self.own)?;
        }
        // The name alone must be enough to refuse, before anything starts.
        let named = App {
            pid: -1,
            id: app.to_owned(),
            name: app.to_owned(),
            active: false,
        };
        refuse::check_act(&named, &self.own)?;
        if let Some(installed) = self.backend.installed(app) {
            refuse::check_act(&installed, &self.own)?;
        }
        self.stopped()?;
        self.backend.open(app)?;
        let start = Instant::now();
        loop {
            let windows = self.backend.windows_where(&|known| is_app(known, app))?;
            if let Some(window) = pick(windows.iter()) {
                refuse::check_act(&window.app, &self.own)?;
                self.last_pid = Some(window.app.pid);
                self.current = Some(Target::Window(window.key.clone()));
                self.backend.watch(window);
                return Ok(());
            }
            if start.elapsed() >= OPEN_LIMIT {
                return Err(fail(
                    "timeout",
                    format!("\"{app}\" did not show a window. List the windows to see its name."),
                ));
            }
            self.wait(Duration::from_millis(100))?;
        }
    }

    fn wait_for(&mut self, window: &Window, step: &Step) -> Result<()> {
        let text = step.text.as_deref().unwrap_or_default();
        let limit = Duration::from_millis(step.timeout_ms.unwrap_or(10_000)).min(LONGEST_WAIT);
        let start = Instant::now();
        loop {
            let present = match self.backend.tree(window) {
                Ok(root) => {
                    window.title.contains(text)
                        || !tree::search(&root, text, &mut self.elements)
                            .lines
                            .is_empty()
                        || (tree::is_poor(&root, window.rect) && self.is_seen(window, text))
                }
                Err(_) if step.gone => false,
                Err(error) => return Err(error),
            };
            if present != step.gone {
                return Ok(());
            }
            let left = limit.saturating_sub(start.elapsed());
            if left.is_zero() {
                return Err(fail(
                    "timeout",
                    format!(
                        "\"{text}\" {} within {} seconds.",
                        if step.gone {
                            "did not go away"
                        } else {
                            "did not appear"
                        },
                        limit.as_secs_f32()
                    ),
                ));
            }
            // Not every toolkit reports every change, so read again after a second regardless.
            self.wait(left.min(Duration::from_secs(1)))?;
        }
    }

    fn is_seen(&mut self, window: &Window, text: &str) -> bool {
        self.scan(window);
        let wanted = text.to_lowercase();
        self.texts.get(&window.key).is_some_and(|texts| {
            texts
                .iter()
                .any(|(_, words, _)| words.to_lowercase().contains(&wanted))
        })
    }

    fn point(&self, target: &Target, place: &Place) -> Result<Point> {
        match (place.x, place.y) {
            (Some(x), Some(y)) => self.shot(target)?.to_screen(x, y),
            _ => Err(fail(
                "invalid",
                "Say where: pass \"on\" with an element, or x and y.",
            )),
        }
    }

    fn spot(
        &mut self,
        target: &Target,
        window: &Window,
        place: &Place,
        action: Do,
        limit: Duration,
    ) -> Result<Spot<B::Handle>> {
        let Some(on) = place.on.as_deref() else {
            return self.point(target, place).map(Spot::Point);
        };
        if is_id(on) {
            let (key, element) = self.known_element(on)?;
            if key != window.key {
                return Err(fail(
                    "not_found",
                    format!("{on} is in another window. Pass that window's id."),
                ));
            }
            let element = if matches!(action, Do::Scroll | Do::Drag) {
                element
            } else {
                self.still_meant(window, on, element)?
            };
            self.acted = Some(on.to_owned());
            return Ok(Spot::Element(on.to_owned(), element));
        }
        if is_text_id(on.trim())
            && let Some(point) = self.seen_spot(window, on)?
        {
            return Ok(Spot::Point(point));
        }
        let start = Instant::now();
        loop {
            let root = self.backend.tree(window)?;
            let all = tree::all(&root, &mut self.elements);
            self.learn(window, &all);
            match named(&all, on, action) {
                Named::One(id) => {
                    let element = all.elements[&id].clone();
                    self.acted = Some(id.clone());
                    return Ok(Spot::Element(id, element));
                }
                Named::Many(lines) => {
                    return Err(fail(
                        "ambiguous",
                        format!("Several elements are called \"{on}\". Use an id:\n{lines}"),
                    ));
                }
                Named::None if tree::is_poor(&root, window.rect) => {
                    if let Some(point) = self.seen_spot(window, on)? {
                        return Ok(Spot::Point(point));
                    }
                }
                Named::None => {}
            }
            let left = limit.saturating_sub(start.elapsed());
            if left.is_zero() {
                let texts = self
                    .texts
                    .get(&window.key)
                    .filter(|texts| !texts.is_empty());
                let seen = texts.map_or_else(String::new, |texts| {
                    format!(" Text in the picture now:{}", listed(texts))
                });
                return Err(fail(
                    "not_found",
                    format!("Nothing in \"{}\" is called \"{on}\".{seen}", window.title),
                ));
            }
            self.wait(left.min(Duration::from_secs(1)))?;
        }
    }

    /// Reads an element again right before a step uses it. Apps reuse a button for something else,
    /// and the agent chose it by what it said.
    fn still_meant(
        &mut self,
        window: &Window,
        id: &str,
        element: Element<B::Handle>,
    ) -> Result<Element<B::Handle>> {
        let root = self.backend.tree(window)?;
        let mut all = tree::all(&root, &mut self.elements);
        // One that is gone is looked up by its name when the step fails.
        let Some(now) = all.elements.remove(id) else {
            return Ok(element);
        };
        let meant = self.meant.get(id).unwrap_or(&element);
        if now.role != meant.role || now.name != meant.name || now.secure != meant.secure {
            return Err(fail(
                "changed",
                format!(
                    "{id} is now {} \"{}\", not {} \"{}\", so nothing was done with it. Repeat the step if you still want it.",
                    now.role,
                    tree::clip(&now.name, 120),
                    meant.role,
                    tree::clip(&meant.name, 120),
                ),
            ));
        }
        Ok(now)
    }

    fn spot_point(&mut self, target: &Target, window: &Window, step: &Step) -> Result<Point> {
        match self.spot(target, window, &step.at, step.action, find_limit(step))? {
            Spot::Point(point) => Ok(point),
            Spot::Element(id, element) => {
                let element = self.reveal(window, &id, element)?;
                center(&id, &element)
            }
        }
    }

    /// How far to scroll when the agent does not say. A repeated scroll skips no row.
    fn lines(&self, window: &Window, step: &Step) -> u32 {
        if step.repeat.is_none() && step.until.is_none() {
            return 10;
        }
        let area = self
            .acted
            .as_ref()
            .and_then(|id| self.known.get(id)?.1.rect);
        let height = area.unwrap_or(window.rect).height.min(window.rect.height);
        (height / POINTS_PER_LINE).clamp(1.0, 30.0) as u32
    }

    /// Scrolls an element into view and reads where it ended up.
    fn reveal(
        &mut self,
        window: &Window,
        id: &str,
        element: Element<B::Handle>,
    ) -> Result<Element<B::Handle>> {
        let visible = element
            .rect
            .is_some_and(|rect| window.rect.contains(rect.center()));
        if visible {
            return Ok(element);
        }
        self.element(window, id, &element, &ElementAction::Reveal)?;
        self.settle(Settle::between_steps(SETTLE_LIMIT));
        let root = self.backend.tree(window)?;
        let all = tree::all(&root, &mut self.elements);
        self.learn(window, &all);
        all.elements
            .get(id)
            .filter(|now| now.role == element.role && now.name == element.name)
            .cloned()
            .ok_or_else(|| gone(id, &element))
    }

    /// Runs an action. Pages often rebuild an element under the same name, so a
    /// lost one is looked up again if exactly one element still matches it.
    fn element(
        &mut self,
        window: &Window,
        id: &str,
        element: &Element<B::Handle>,
        action: &ElementAction,
    ) -> Result<()> {
        match self.act_on(window, &element.handle, action) {
            Err(error) if error.code == "stale" && !element.name.is_empty() => {
                let root = self.backend.tree(window)?;
                let all = tree::all(&root, &mut self.elements);
                self.learn(window, &all);
                let mut same = all.elements.values().filter(|other| {
                    other.role == element.role
                        && other.name == element.name
                        && other.secure == element.secure
                });
                match (same.next(), same.next()) {
                    (Some(only), None) => {
                        let handle = only.handle.clone();
                        self.act_on(window, &handle, action)
                    }
                    _ => Err(gone(id, element)),
                }
            }
            Err(error) if error.code == "stale" => Err(gone(id, element)),
            result => result,
        }
    }

    /// Finding an element takes time, so Stop is checked again right before the action.
    fn act_on(
        &mut self,
        window: &Window,
        handle: &B::Handle,
        action: &ElementAction,
    ) -> Result<()> {
        self.stopped()?;
        self.backend.element(window, handle, action)
    }

    fn raise(&mut self, window: &Window) -> Result<()> {
        self.stopped()?;
        self.backend.raise(window)
    }

    fn key(
        &mut self,
        window: &Window,
        chord: keys::Chord,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        self.check_keyboard(window)?;
        self.stopped()?;
        note(used, self.backend.key(window, chord)?);
        Ok(())
    }

    fn click(
        &mut self,
        target: &Target,
        window: &Window,
        step: &Step,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        let button = step.button.unwrap_or(Button::Left);
        let count = step.count.unwrap_or(1).clamp(1, 3);
        let modifiers = keys::parse_modifiers(&step.modifiers)?;
        let plain = count == 1 && step.modifiers.is_empty() && !step.foreground;
        let at = match self.spot(target, window, &step.at, step.action, find_limit(step))? {
            Spot::Point(point) => {
                if plain
                    && button == Button::Left
                    && let Some(handle) = self.backend.control_at(window, point)?
                {
                    return self.act_on(window, &handle, &ElementAction::Press);
                }
                point
            }
            Spot::Element(id, element) => {
                if element.disabled {
                    return Err(fail(
                        "disabled",
                        format!("{id} \"{}\" is disabled.", element.name),
                    ));
                }
                let direct = match button {
                    Button::Left if element.abilities.contains(&Ability::Press) => {
                        Some(ElementAction::Press)
                    }
                    Button::Right if element.abilities.contains(&Ability::Menu) => {
                        Some(ElementAction::ShowMenu)
                    }
                    _ => None,
                };
                if let Some(action) = direct.filter(|_| plain) {
                    return self.element(window, &id, &element, &action);
                }
                let element = self.reveal(window, &id, element)?;
                center(&id, &element)?
            }
        };
        let event = Pointer::Click {
            at,
            button,
            count,
            modifiers,
        };
        self.pointer(window, &event, step.foreground, used)
    }

    fn focus(
        &mut self,
        target: &Target,
        window: &Window,
        step: &Step,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        if let Spot::Element(id, element) =
            self.spot(target, window, &step.at, step.action, find_limit(step))?
        {
            self.typed_secret = element.secure && step.action != Do::Focus;
            if element.abilities.contains(&Ability::Focus) {
                match self.element(window, &id, &element, &ElementAction::Focus) {
                    Err(error) if error.code == "unsupported" => {}
                    result => return result,
                }
            }
        }
        self.click(target, window, step, used)
    }

    fn set(
        &mut self,
        target: &Target,
        window: &Window,
        step: &Step,
        text: &str,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        if let Spot::Element(id, element) =
            self.spot(target, window, &step.at, step.action, find_limit(step))?
        {
            self.typed_secret = element.secure;
            if element.abilities.contains(&Ability::Set) {
                let action = ElementAction::Set(text.to_owned());
                return self.element(window, &id, &element, &action);
            }
            if element.role == "choice" && element.abilities.contains(&Ability::Press) {
                return self.choose(window, &id, &element, text, used);
            }
            if NO_TEXT.contains(&element.role.as_str()) {
                return Err(fail(
                    "unsupported",
                    format!(
                        "{id} is a {} and takes no value. Click it instead.",
                        element.role
                    ),
                ));
            }
        }
        self.focus(target, window, step, used)?;
        self.key(window, keys::parse("mod+a")?, used)?;
        self.type_text(window, text, used)
    }

    /// Opens a choice, picks an option and waits until the control shows it.
    fn choose(
        &mut self,
        window: &Window,
        id: &str,
        element: &Element<B::Handle>,
        option: &str,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        self.element(window, id, element, &ElementAction::Press)?;
        let wanted = option.trim().to_lowercase();
        let start = Instant::now();
        let mut picked = false;
        loop {
            self.settle(Settle::between_steps(SETTLE_LIMIT));
            self.stopped()?;
            let root = self.backend.tree(window)?;
            let all = tree::all(&root, &mut self.elements);
            self.learn(window, &all);
            let options = || {
                all.lines
                    .iter()
                    .map(|line| (&line.id, &all.elements[&line.id]))
                    .filter(|(_, item)| item.role == "menuitem" && !item.name.is_empty())
            };
            if picked {
                let shown = all.lines.iter().any(|line| {
                    line.id == id && line.text.to_lowercase().contains(&format!("\"{wanted}\""))
                });
                if shown || start.elapsed() > CHOICE_LIMIT {
                    return Ok(());
                }
                continue;
            }
            let hit = options().find(|(_, item)| item.name.to_lowercase() == wanted);
            if let Some((hit, item)) = hit.map(|(id, item)| (id.clone(), item.clone())) {
                self.element(window, &hit, &item, &ElementAction::Press)?;
                picked = true;
            } else if start.elapsed() > CHOICE_LIMIT {
                let names: Vec<String> = options()
                    .take(30)
                    .map(|(_, item)| item.name.clone())
                    .collect();
                self.key(window, keys::parse("escape")?, used)?;
                return Err(fail(
                    "not_found",
                    format!(
                        "{id} has no option \"{option}\". There are: {}.",
                        names.join(", ")
                    ),
                ));
            }
        }
    }

    fn type_text(
        &mut self,
        window: &Window,
        text: &str,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        let chars: Vec<char> = text.chars().collect();
        for part in chars.chunks(100) {
            self.check_keyboard(window)?;
            self.stopped()?;
            let part: String = part.iter().collect();
            note(used, self.backend.text(window, &part)?);
        }
        Ok(())
    }

    /// Keys on a shared keyboard go to whatever is in front, which may be a new dialog.
    fn check_keyboard(&mut self, window: &Window) -> Result<()> {
        if !self.backend.input_is_shared() {
            return Ok(());
        }
        if self.front()?.is_some_and(|front| front.key == window.key) {
            return Ok(());
        }
        self.raise(window)?;
        self.settle(Settle::between_steps(SETTLE_LIMIT));
        match self.front()? {
            Some(front) if front.key == window.key => Ok(()),
            Some(front) => {
                refuse::check(&front.app, &self.own)?;
                Err(fail(
                    "covered",
                    format!("\"{}\" is in front and keeps the keyboard.", front.title),
                ))
            }
            None => Err(fail("covered", "The window did not come to the front.")),
        }
    }

    fn front(&mut self) -> Result<Option<Window>> {
        Ok(self
            .backend
            .windows()?
            .into_iter()
            .find(|window| window.app.active && window.focused))
    }

    fn pointer(
        &mut self,
        window: &Window,
        event: &Pointer,
        real: bool,
        used: &mut BTreeSet<&'static str>,
    ) -> Result<()> {
        if real || self.backend.input_is_shared() {
            // They may have started since the step began, and brought another app to the front.
            if self.give_way()? {
                if self.window(&window.key)?.rect != window.rect {
                    return Err(fail(
                        "stale",
                        "The user moved the window while Fox waited. Look again.",
                    ));
                }
                self.raise(window)?;
                self.settle(Settle::between_steps(SETTLE_LIMIT));
            }
            for attempt in 0..2 {
                let mut cover = None;
                for point in event.points() {
                    let top = self.backend.window_at(point)?;
                    if top.as_ref().is_none_or(|top| top.app.pid != window.app.pid) {
                        cover = Some(top);
                    }
                }
                let Some(cover) = cover else { break };
                if attempt == 0 {
                    self.raise(window)?;
                    self.settle(Settle::between_steps(SETTLE_LIMIT));
                    continue;
                }
                if let Some(cover) = &cover {
                    refuse::check(&cover.app, &self.own)?;
                }
                return Err(fail(
                    "covered",
                    match cover {
                        Some(cover) => format!("\"{}\" covers that position.", cover.title),
                        None => "That position is outside the window.".to_owned(),
                    },
                ));
            }
        }
        self.stopped()?;
        let flag = self.cancelled.clone();
        let via = self
            .backend
            .pointer(window, event, real, &|| not_stopped(&flag))?;
        note(used, via);
        Ok(())
    }
}

fn not_stopped(flag: &AtomicBool) -> Result<()> {
    if flag.load(Ordering::SeqCst) {
        return Err(fail(
            "stopped",
            "The user stopped computer control. Do not try again until they ask for it.",
        ));
    }
    Ok(())
}

fn note(used: &mut BTreeSet<&'static str>, via: Via) {
    match via {
        Via::Pointer => used.insert("pointer"),
        Via::Keyboard => used.insert("keyboard"),
        Via::Background => used.insert("background"),
        Via::Element => used.insert("element"),
    };
}

fn nothing_changed(used: &BTreeSet<&'static str>) -> String {
    if used.contains("background") {
        "Nothing changed in the elements, so it is not known whether the app reacted. If you expected something, wait for its text, or repeat the step with foreground.".to_owned()
    } else {
        "Nothing changed in the elements.".to_owned()
    }
}

fn require<'a>(value: Option<&'a str>, name: &str, action: &str) -> Result<&'a str> {
    value.ok_or_else(|| {
        fail(
            "invalid",
            format!("The \"{action}\" step needs \"{name}\"."),
        )
    })
}

fn has_place(place: &Place) -> bool {
    place.on.is_some() || place.x.is_some()
}

fn find_limit(step: &Step) -> Duration {
    step.timeout_ms
        .map_or(FIND_LIMIT, Duration::from_millis)
        .min(LONGEST_WAIT)
}

fn is_id(text: &str) -> bool {
    text.strip_prefix('e')
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit()))
}

fn is_text_id(text: &str) -> bool {
    text.strip_prefix('t')
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_digit()))
}

/// A text read from a picture: its id, its words and its place in the window.
type Seen = (String, String, Rect);

fn listed(texts: &[Seen]) -> String {
    if texts.is_empty() {
        return " none".to_owned();
    }
    texts
        .iter()
        .map(|(id, words, _)| format!("\n{id} seen \"{words}\""))
        .collect()
}

/// Read again, the same words are found a few points off.
fn is_near(one: &Rect, other: &Rect) -> bool {
    let (one, other) = (one.center(), other.center());
    (one.x - other.x).abs() <= 8.0 && (one.y - other.y).abs() <= 8.0
}

/// The text of the last reading that this one is. Of several equal texts it is the one in the same
/// place, unless the texts around show that the picture moved or that the place has another row.
fn same_text<'a>(
    before: &'a [Seen],
    now: &[(String, Rect)],
    words: &str,
    place: &Rect,
) -> Option<&'a Seen> {
    let old: Vec<&Seen> = before.iter().filter(|(_, text, _)| text == words).collect();
    let new: Vec<&Rect> = places(now, words).collect();
    if old.len() != new.len() {
        return None;
    }
    if let [only] = old[..] {
        return Some(only);
    }
    let mut near = old.into_iter().filter(|(_, _, old)| is_near(old, place));
    let kept = near.next().filter(|_| near.next().is_none())?;
    if new.iter().filter(|new| is_near(&kept.2, new)).count() != 1 {
        return None;
    }
    let stays = before.iter().all(|(_, text, old)| {
        let mut found = places(now, text).peekable();
        let gone = found.peek().is_none();
        found.any(|new| is_near(old, new)) || (gone && !is_beside(old, &kept.2))
    });
    let nothing_new = now.iter().all(|(text, new)| {
        !is_beside(new, place)
            || before
                .iter()
                .any(|(_, words, old)| words == text && is_near(old, new))
    });
    (stays && nothing_new).then_some(kept)
}

fn places<'a>(texts: &'a [(String, Rect)], words: &'a str) -> impl Iterator<Item = &'a Rect> {
    texts
        .iter()
        .filter(move |(text, _)| text == words)
        .map(|(_, place)| place)
}

/// On the same line, or as close above or below as a label is.
fn is_beside(one: &Rect, other: &Rect) -> bool {
    let gap = (one.y - other.y - other.height).max(other.y - one.y - one.height);
    gap <= 2.0 * one.height.max(other.height)
}

fn is_menu_bar(app: Option<&str>) -> bool {
    app.is_some_and(|name| name.eq_ignore_ascii_case("menu bar"))
}

fn menu_bar_label<H>(item: &MenuBarItem<H>) -> String {
    format!("{} — {}", item.name, item.app.name)
}

fn is_app(app: &App, name: &str) -> bool {
    let matches = |value: &str| value.eq_ignore_ascii_case(name);
    matches(&app.name)
        || matches(&app.id)
        || matches(app.id.trim_end_matches(".desktop"))
        || app.id.rsplit('.').next().is_some_and(matches)
}

/// The window the user would call the current one.
fn pick<'a>(windows: impl Iterator<Item = &'a Window>) -> Option<&'a Window> {
    // Windows come front to back, so the first of equal ones is in front.
    windows.min_by_key(|window| {
        (
            !(window.app.active && window.focused),
            window.minimized,
            !window.focused,
        )
    })
}

fn center<H>(id: &str, element: &Element<H>) -> Result<Point> {
    element
        .rect
        .map(|rect| rect.center())
        .ok_or_else(|| fail("failed", format!("{id} has no position on the screen.")))
}

fn gone<H>(id: &str, element: &Element<H>) -> crate::model::Fail {
    fail(
        "not_found",
        format!(
            "{id} {} \"{}\" is gone. Look at the window again.",
            element.role, element.name
        ),
    )
}

/// What a scroll step means by a name, best first.
const SCROLLS: [&[&str]; 2] = [&["scroll"], &["table", "outline", "list", "page"]];

/// How long a choice may take to open, and then to show what was picked.
const CHOICE_LIMIT: Duration = Duration::from_millis(1_000);
/// A set step on these would type into whatever has the keyboard.
const NO_TEXT: &[&str] = &[
    "button", "checkbox", "switch", "radio", "link", "tab", "menuitem",
];

enum Named {
    None,
    One(String),
    Many(String),
}

/// Finds an element by its exact label, or by role and label: `Save` or `button Save`.
fn named<H>(all: &Compact<H>, wanted: &str, action: Do) -> Named {
    let wanted = wanted.trim().to_lowercase().replace('"', "");
    let hits: Vec<&Line> = all
        .lines
        .iter()
        .filter(|line| {
            let element = &all.elements[&line.id];
            let name = element.name.to_lowercase();
            !name.is_empty() && (name == wanted || format!("{} {name}", element.role) == wanted)
        })
        .collect();
    let usable: Vec<&Line> = hits
        .iter()
        .copied()
        .filter(|line| line.actionable && !all.elements[&line.id].disabled)
        .collect();
    let mut hits = if usable.is_empty() { hits } else { usable };
    if action == Do::Scroll && hits.len() > 1 {
        // A list, its scroll area and its header often share one label.
        for roles in SCROLLS {
            let fits = |line: &&Line| roles.contains(&all.elements[&line.id].role.as_str());
            if hits.iter().any(fits) {
                hits.retain(fits);
                break;
            }
        }
    }
    match hits.as_slice() {
        [] => Named::None,
        [one] => Named::One(one.id.clone()),
        many => Named::Many(
            many.iter()
                .take(10)
                .map(|line| format!("{} {}", line.id, line.text))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
