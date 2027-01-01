use crate::image::Frame;
use crate::keys::{Chord, Modifiers};
use crate::model::{App, Permission, Point, RawNode, Rect, Result, Via, Window, fail};
use serde::Serialize;
use std::hash::Hash;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct PermissionState {
    pub id: Permission,
    pub granted: bool,
    /// What the user has to do, for a permission that no system page grants.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ElementAction {
    Press,
    Focus,
    Set(String),
    ShowMenu,
    Reveal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Button {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Pointer {
    Click {
        at: Point,
        button: Button,
        count: u32,
        modifiers: Modifiers,
    },
    /// Lines: positive `down` scrolls towards the end.
    Scroll { at: Point, right: i32, down: i32 },
    /// At least two points. The button is held from the first to the last.
    Drag { path: Vec<Point> },
}

/// Longer paths would keep the pointer for more than a few seconds.
const MOST_MOVES: usize = 600;
const MOVES_IN_A_LINE: usize = 12;
const MOVE_LENGTH: f64 = 20.0;
const CHECKED_POINTS: usize = 10;

impl Pointer {
    pub fn points(&self) -> Vec<Point> {
        match self {
            Self::Click { at, .. } | Self::Scroll { at, .. } => vec![*at],
            // Asking what is at every point of a long drawing would take longer than drawing it.
            Self::Drag { path } => {
                let last = path.len() - 1;
                let apart = last.div_ceil(CHECKED_POINTS).max(1);
                let mut points: Vec<_> = path.iter().step_by(apart).copied().collect();
                points.push(path[last]);
                points
            }
        }
    }
}

/// Every place the pointer passes on the way along `path`, after its first point.
pub fn moves(path: &[Point]) -> Vec<Point> {
    let lines = path.len().saturating_sub(1).max(1);
    let most = (MOST_MOVES / lines).clamp(1, MOVES_IN_A_LINE);
    path.windows(2)
        .flat_map(|ends| {
            let (from, to) = (ends[0], ends[1]);
            let (x, y) = (to.x - from.x, to.y - from.y);
            // Apps start a drag only after several moves, so one line always gets all of them.
            let count = if lines == 1 {
                MOVES_IN_A_LINE
            } else {
                ((x.hypot(y) / MOVE_LENGTH).ceil() as usize).clamp(1, most)
            };
            (1..=count).map(move |step| {
                let part = step as f64 / count as f64;
                Point {
                    x: from.x + x * part,
                    y: from.y + y * part,
                }
            })
        })
        .collect()
}

pub struct MenuBarItem<H> {
    pub app: App,
    pub name: String,
    pub handle: H,
}

/// One operating system. Rules about what an agent may do live in `session`, not here.
pub trait Backend {
    type Handle: Eq + Hash + Clone;

    fn permissions(&mut self) -> Vec<PermissionState>;
    /// Shows the system's own request. Called only when the user asks for it in Settings.
    fn request(&mut self, permission: Permission) -> Result<()>;

    fn windows(&mut self) -> Result<Vec<Window>>;
    /// The windows of the apps that fit, without waiting for the others.
    fn windows_where(&mut self, wanted: &dyn Fn(&App) -> bool) -> Result<Vec<Window>> {
        let mut windows = self.windows()?;
        windows.retain(|window| wanted(&window.app));
        Ok(windows)
    }
    /// The windows of one app, without asking every other app.
    fn app_windows(&mut self, pid: i32) -> Result<Vec<Window>> {
        let mut windows = self.windows()?;
        windows.retain(|window| window.app.pid == pid);
        Ok(windows)
    }
    fn menu_bar_items(
        &mut self,
        _wanted: &dyn Fn(&App) -> bool,
        _stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Vec<MenuBarItem<Self::Handle>>> {
        Err(fail(
            "unsupported",
            "Menu bar icons are available on macOS.",
        ))
    }
    /// False if the press only succeeds when the menu or window can be read.
    fn press_menu_bar_item(
        &mut self,
        _item: &MenuBarItem<Self::Handle>,
        _stopped: &dyn Fn() -> Result<()>,
    ) -> Result<bool> {
        Err(fail(
            "unsupported",
            "Menu bar icons are available on macOS.",
        ))
    }
    fn menu_bar_contents(
        &mut self,
        _item: &MenuBarItem<Self::Handle>,
    ) -> Option<RawNode<Self::Handle>> {
        None
    }
    fn displays(&mut self) -> Result<Vec<Rect>>;
    fn window_at(&mut self, point: Point) -> Result<Option<Window>>;
    fn tree(&mut self, window: &Window) -> Result<RawNode<Self::Handle>>;
    /// How many rows a table has, where `tree` may leave out those that are scrolled away.
    fn row_count(&mut self, _table: &Self::Handle) -> Option<usize> {
        None
    }
    /// With `full`, in the display's own pixels, for zooming in. Otherwise it may be smaller.
    fn capture_window(&mut self, window: &Window, full: bool) -> Result<Frame>;
    fn capture_display(&mut self, display: usize, own_pids: &[i32], full: bool) -> Result<Frame>;
    /// The text drawn in a picture and where on the screen it is, read on this computer.
    fn read_text(&mut self, _frame: &Frame) -> Vec<(String, Rect)> {
        Vec::new()
    }

    /// Fails with `stale` when the element is gone.
    fn element(
        &mut self,
        window: &Window,
        handle: &Self::Handle,
        action: &ElementAction,
    ) -> Result<()>;
    /// The control drawn at `point`, if it can be pressed.
    fn control_at(&mut self, window: &Window, point: Point) -> Result<Option<Self::Handle>>;
    /// Calls `stopped` right before each press.
    fn menu(
        &mut self,
        window: &Window,
        path: &[String],
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<()>;

    /// Whether plain pointer and key input goes through the devices the user shares.
    fn input_is_shared(&self) -> bool;
    /// A drag calls `stopped` at each point, and releases the button before it fails.
    fn pointer(
        &mut self,
        window: &Window,
        event: &Pointer,
        real: bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Via>;
    /// How long ago the user last moved the pointer, or `None` where that is not known or where the
    /// last to move it was Fox.
    fn pointer_idle(&mut self) -> Option<Duration> {
        None
    }
    fn key(&mut self, window: &Window, chord: Chord) -> Result<Via>;
    fn text(&mut self, window: &Window, text: &str) -> Result<Via>;

    /// The app that `open` would start, where a short name can stand for a longer one.
    fn installed(&mut self, _app: &str) -> Option<App> {
        None
    }
    fn open(&mut self, app: &str) -> Result<()>;
    /// The app the user is in, where an app can come to the front uninvited.
    fn front_app(&mut self) -> Option<i32> {
        None
    }
    /// Puts `pid` back in front, unless the user did something within `since`.
    fn give_back(&mut self, _pid: i32, _since: Duration) {}
    fn raise(&mut self, window: &Window) -> Result<()>;

    /// Starts reporting an app's changes to `wait_event`.
    fn watch(&mut self, window: &Window);
    /// Returns early, with `true`, as soon as a watched app changes something.
    fn wait_event(&mut self, limit: Duration) -> bool;
    /// Undoes what control changed in the system, such as accessibility switches.
    fn release(&mut self);
}
