mod approval;
mod ax;
mod capture;
mod card;
mod keyboard;
pub mod signer;
pub mod text;
mod trust;
mod watch;

use crate::backend::{
    Backend, Button, ElementAction, MenuBarItem, PermissionState, Pointer, moves,
};
use crate::image::Frame;
use crate::keys::{Chord, Key, Modifiers};
use crate::model::{
    Ability, App, Permission, Point, RawNode, Rect, Result, States, Via, Window, fail, missing,
};
use crate::protocol::{self, Cancel, Request};
use crate::recorder::Recorder;
use crate::roles;
use crate::session::Session;
use crate::timing;
use ax::{Attribute, Ax};
use capture::Subject;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace,
};
use objc2_application_services::{AXError, AXIsProcessTrusted, AXObserver, AXUIElement};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFRunLoop, CFRunLoopRunResult,
    CFRunLoopSource, CFRunLoopSourceContext, CFString, CFType, CGPoint, CGRect,
    kCFRunLoopDefaultMode,
};
use objc2_core_graphics::{
    CGDisplayBounds, CGEvent, CGEventField, CGEventFlags, CGEventSource, CGEventSourceStateID,
    CGEventTapLocation, CGEventType, CGGetActiveDisplayList, CGMouseButton,
    CGPreflightScreenCaptureAccess, CGRectMakeWithDictionaryRepresentation, CGScrollEventUnit,
    CGWindowListCopyWindowInfo, CGWindowListOption,
};
use objc2_foundation::NSProcessInfo;
use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::process::Command;
use std::ptr::NonNull;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};
use trust::trusted_for_all;

/// Seconds between two looks at a field that the person types into while Fox records.
const TICK: f64 = 0.25;
const FOCUS_LIMIT: Duration = Duration::from_millis(150);
const MAX_NODES: usize = 4_000;
const TREE_LIMIT: Duration = Duration::from_secs(3);
/// Longer tables are read one screen at a time.
const LONG_TABLE: usize = 200;
/// How long a Chromium app may take to build its tree after being asked.
const BUILD_LIMIT: Duration = Duration::from_millis(1_500);
/// The same for a web view inside a native app.
const PAGE_LIMIT: Duration = Duration::from_millis(600);
const CHROMIUM: &[&str] = &[
    "com.google.Chrome",
    "com.google.Chrome.canary",
    "org.chromium.Chromium",
    "com.microsoft.edgemac",
    "com.brave.Browser",
    "com.vivaldi.Vivaldi",
    "com.operasoftware.Opera",
    "company.thebrowser.Browser",
    "company.thebrowser.dia",
];
const NOTIFICATIONS: &[&str] = &[
    "AXFocusedUIElementChanged",
    "AXFocusedWindowChanged",
    "AXMainWindowChanged",
    "AXWindowCreated",
    "AXWindowMoved",
    "AXWindowResized",
    "AXSheetCreated",
    "AXCreated",
    "AXUIElementDestroyed",
    "AXValueChanged",
    "AXTitleChanged",
    "AXLayoutChanged",
    "AXSelectedChildrenChanged",
    "AXSelectedRowsChanged",
    "AXSelectedTextChanged",
    "AXRowCountChanged",
    "AXRowExpanded",
    "AXRowCollapsed",
    "AXMenuOpened",
    "AXMenuClosed",
    "AXLoadComplete",
    "AXLiveRegionChanged",
    "AXApplicationActivated",
];
const ATTRIBUTES: &[&str] = &[
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXPlaceholderValue",
    "AXEnabled",
    "AXFocused",
    "AXSelected",
    "AXExpanded",
    "AXPosition",
    "AXSize",
    "AXTitleUIElement",
    "AXHelp",
];

thread_local! {
    static CHANGES: Cell<u64> = const { Cell::new(0) };
}

unsafe extern "C-unwind" fn on_change(
    _: NonNull<AXObserver>,
    _: NonNull<AXUIElement>,
    _: NonNull<CFString>,
    _: *mut c_void,
) {
    CHANGES.with(|changes| changes.set(changes.get() + 1));
}

struct Observer {
    pid: i32,
    observer: CFRetained<AXObserver>,
}

struct WindowRef {
    ax: Ax,
    number: Option<u32>,
    pid: i32,
}

struct Mac {
    windows: HashMap<String, WindowRef>,
    observer: Option<Observer>,
    /// Apps asked to build an accessibility tree, and the switch that did it.
    prepared: HashMap<i32, Option<&'static str>>,
    attributes: CFRetained<CFArray>,
    /// Apps that did not answer, and when. They are not asked again at once.
    silent: HashMap<i32, Instant>,
    /// When Fox last moved the user's own pointer.
    moved_pointer: Option<Instant>,
}

/// How long an app that did not answer is left out when every app is asked.
const LEAVE_OUT: Duration = Duration::from_secs(30);
/// The same when only this app is asked.
const ASK_AGAIN: Duration = Duration::from_millis(1_500);

fn trusted() -> bool {
    // SAFETY: takes no arguments and shows nothing.
    unsafe { AXIsProcessTrusted() }
}

fn need_accessibility() -> Result<()> {
    if trusted() {
        return Ok(());
    }
    Err(missing(
        Permission::Accessibility,
        "macOS has not allowed Fox to control this computer. The user can allow it in Fox's Settings, Computer control.",
    ))
}

fn need_screen() -> Result<()> {
    if CGPreflightScreenCaptureAccess() {
        return Ok(());
    }
    Err(missing(
        Permission::ScreenRecording,
        "macOS has not allowed Fox to take screenshots. The user can allow it in Fox's Settings, Computer control.",
    ))
}

const MAY_RECORD: &str = "--may-record";

/// macOS answers a running process as it did at its start, so only a new one sees a new permission.
fn new_process_may_record() -> bool {
    std::env::current_exe()
        .and_then(|helper| std::process::Command::new(helper).arg(MAY_RECORD).status())
        .is_ok_and(|status| status.success())
}

/// The user allowed screen recording after this process started.
pub fn is_stale(permissions: &[PermissionState]) -> bool {
    !CGPreflightScreenCaptureAccess()
        && permissions
            .iter()
            .any(|state| state.id == Permission::ScreenRecording && state.granted)
}

struct Listed {
    number: u32,
    pid: i32,
    owner: String,
    title: String,
    layer: i64,
    alpha: f64,
    shown: bool,
    rect: Rect,
}

/// Windows on the screen, front to back. Titles are empty without Screen Recording.
fn on_screen() -> Vec<Listed> {
    listed(
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
        0,
    )
}

fn listed(options: CGWindowListOption, window: u32) -> Vec<Listed> {
    let Some(list) = CGWindowListCopyWindowInfo(options, window) else {
        return Vec::new();
    };
    // SAFETY: the list holds dictionaries keyed by strings.
    let list = unsafe { list.cast_unchecked::<CFDictionary<CFString, CFType>>() };
    list.iter()
        .filter_map(|entry| {
            let get = |key: &str| entry.get(&CFString::from_str(key));
            let number = |key: &str| get(key)?.downcast_ref::<CFNumber>()?.as_i64();
            let text = |key: &str| {
                get(key)
                    .and_then(|value| {
                        value
                            .downcast_ref::<CFString>()
                            .map(|text| text.to_string())
                    })
                    .unwrap_or_default()
            };
            let bounds = get("kCGWindowBounds")?;
            let mut area = CGRect::default();
            // SAFETY: `area` outlives the call.
            unsafe {
                CGRectMakeWithDictionaryRepresentation(
                    bounds.downcast_ref::<CFDictionary>(),
                    &mut area,
                )
            };
            Some(Listed {
                number: number("kCGWindowNumber")? as u32,
                pid: number("kCGWindowOwnerPID")? as i32,
                owner: text("kCGWindowOwnerName"),
                title: text("kCGWindowName"),
                layer: number("kCGWindowLayer").unwrap_or(0),
                alpha: get("kCGWindowAlpha")
                    .and_then(|value| value.downcast_ref::<CFNumber>()?.as_f64())
                    .unwrap_or(1.0),
                shown: get("kCGWindowIsOnscreen")
                    .and_then(|value| Some(value.downcast_ref::<CFBoolean>()?.as_bool()))
                    .unwrap_or(false),
                rect: ax::rect(area.origin, area.size),
            })
        })
        .collect()
}

fn describe_app(running: &NSRunningApplication) -> App {
    let bundle = running.bundleIdentifier().map(|id| id.to_string());
    let name = running.localizedName().map(|name| name.to_string());
    let path = running
        .executableURL()
        .and_then(|url| url.lastPathComponent())
        .map(|name| name.to_string());
    let name = name.or_else(|| path.clone()).unwrap_or_default();
    App {
        pid: running.processIdentifier(),
        id: bundle.or(path).unwrap_or_else(|| name.clone()),
        name,
        active: running.isActive(),
    }
}

fn app_of(pid: i32) -> Option<App> {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .map(|running| describe_app(&running))
}

fn cg(point: Point) -> CGPoint {
    CGPoint::new(point.x, point.y)
}

fn flags(modifiers: Modifiers) -> CGEventFlags {
    let mut flags = CGEventFlags(0);
    for (on, flag) in [
        (modifiers.command, CGEventFlags::MaskCommand),
        (modifiers.control, CGEventFlags::MaskControl),
        (modifiers.alt, CGEventFlags::MaskAlternate),
        (modifiers.shift, CGEventFlags::MaskShift),
    ] {
        if on {
            flags |= flag;
        }
    }
    flags
}

fn no_event() -> crate::model::Fail {
    fail("failed", "macOS could not create an input event.")
}

/// How far apart the system's time for an event and Fox's time for posting it can be.
const OWN_EVENT_LAG: f64 = 0.05;

fn pointer_place() -> Option<CGPoint> {
    CGEvent::new(None).map(|event| CGEvent::location(Some(&event)))
}

/// Whether the pointer is where Fox left it. The system needs a moment to report the last move.
fn stays_at(place: Point) -> bool {
    (0..6).any(|_| {
        let there =
            pointer_place().is_some_and(|now| (now.x - place.x).hypot(now.y - place.y) <= 3.0);
        if !there {
            pause();
        }
        there
    })
}

fn pause() {
    std::thread::sleep(Duration::from_millis(8));
}

/// An event sent to a background app has no window unless its position inside one is set too.
/// AppKit drops a click without a window. The call is not in Apple's headers.
fn set_window_point(event: &CGEvent, at: CGPoint) {
    type SetPoint = unsafe extern "C" fn(*const CGEvent, CGPoint);
    static LOOKUP: std::sync::OnceLock<Option<SetPoint>> = std::sync::OnceLock::new();
    let set = LOOKUP.get_or_init(|| {
        let found = ax::lookup(c"CGEventSetWindowLocation")?;
        // SAFETY: this is the function's signature.
        Some(unsafe { std::mem::transmute::<*mut c_void, SetPoint>(found.as_ptr()) })
    });
    if let Some(set) = set {
        // SAFETY: `event` is live for the call.
        unsafe { set(event, at) };
    }
}

/// The field `MouseEventWindowNumber`, which Apple's headers leave out.
const WINDOW_NUMBER: CGEventField = CGEventField(51);

fn same_label(left: &str, right: &str) -> bool {
    let plain = |text: &str| {
        text.trim()
            .trim_end_matches("...")
            .trim_end_matches('…')
            .trim_end()
            .to_lowercase()
    };
    plain(left) == plain(right)
}

impl Mac {
    fn new() -> Self {
        Ax::limit_all();
        Self {
            windows: HashMap::new(),
            observer: None,
            prepared: HashMap::new(),
            attributes: ax::names(ATTRIBUTES),
            silent: HashMap::new(),
            moved_pointer: None,
        }
    }

    /// What the system knows of an app's windows without asking the app.
    fn windows_unasked(&self, app: &App, listed: &[Listed]) -> Vec<Window> {
        timing::silent(&app.id);
        listed
            .iter()
            .filter(|entry| entry.pid == app.pid && entry.layer == 0)
            .map(|entry| Window {
                key: entry.number.to_string(),
                app: app.clone(),
                title: entry.title.clone(),
                rect: entry.rect,
                focused: false,
                minimized: false,
            })
            .collect()
    }

    fn windows_of(&mut self, app: &App, listed: &[Listed], alone: bool) -> Vec<Window> {
        let again = if alone { ASK_AGAIN } else { LEAVE_OUT };
        if self
            .silent
            .get(&app.pid)
            .is_some_and(|at| at.elapsed() < again)
        {
            return self.windows_unasked(app, listed);
        }
        let element = Ax::app(app.pid);
        if !alone {
            element.set_timeout(ax::LIST_LIMIT);
        }
        let Some(windows) = element.answers("AXWindows") else {
            self.silent.insert(app.pid, Instant::now());
            return self.windows_unasked(app, listed);
        };
        self.silent.remove(&app.pid);
        let focused = element
            .element("AXFocusedWindow")
            .or_else(|| element.element("AXMainWindow"));
        let mut out = Vec::new();
        for window in windows {
            let Some(rect) = window.rect() else { continue };
            let title = window.text("AXTitle").unwrap_or_default();
            let number = window.window_number().or_else(|| {
                let same = |entry: &&Listed| entry.pid == app.pid && entry.rect == rect;
                let found = listed
                    .iter()
                    .filter(same)
                    .find(|entry| entry.title == title);
                found
                    .or_else(|| listed.iter().find(same))
                    .map(|entry| entry.number)
            });
            let known = self
                .windows
                .iter()
                .find(|(_, known)| known.ax == window)
                .map(|(key, _)| key.clone());
            let key = known.unwrap_or_else(|| match number {
                Some(number) => number.to_string(),
                None => format!("{}-{}", app.pid, self.windows.len()),
            });
            out.push(Window {
                key: key.clone(),
                app: app.clone(),
                title,
                rect,
                focused: focused.as_ref() == Some(&window),
                minimized: window.flag("AXMinimized"),
            });
            self.windows.insert(
                key,
                WindowRef {
                    ax: window,
                    number,
                    pid: app.pid,
                },
            );
        }
        out
    }

    fn window_ref(&self, window: &Window) -> Result<&WindowRef> {
        self.windows.get(&window.key).ok_or_else(|| {
            fail(
                "not_found",
                format!(
                    "\"{}\" does not answer, or that window is closed. List the windows again.",
                    window.app.name
                ),
            )
        })
    }

    /// Chromium builds its tree only once an assistive app shows up.
    fn prepare(&mut self, app: &App, window: &Ax) {
        if self.prepared.contains_key(&app.pid) {
            return;
        }
        let element = Ax::app(app.pid);
        let switch = if element.set_flag("AXManualAccessibility", true).is_ok() {
            Some("AXManualAccessibility")
        } else if CHROMIUM.contains(&app.id.as_str())
            && element.set_flag("AXEnhancedUserInterface", true).is_ok()
        {
            Some("AXEnhancedUserInterface")
        } else {
            None
        };
        self.prepared.insert(app.pid, switch);
        let start = Instant::now();
        if switch.is_none() {
            // A web view inside a native app also builds its tree only when first asked.
            while start.elapsed() < PAGE_LIMIT && has_empty_area(window, 0) {
                self.wait_event(Duration::from_millis(30));
            }
            return;
        }
        while start.elapsed() < BUILD_LIMIT && !has_built_page(window, 0) {
            self.wait_event(Duration::from_millis(50));
        }
    }

    fn node(&self, element: &Ax, budget: &mut usize, start: Instant) -> Option<RawNode<Ax>> {
        if *budget == 0 || start.elapsed() > TREE_LIMIT {
            return None;
        }
        *budget -= 1;
        let mut values = element.many(&self.attributes).ok()?.into_iter();
        let mut next = || values.next().flatten();
        let text = |value: Option<Attribute>| match value {
            Some(Attribute::Text(text)) => text,
            _ => String::new(),
        };
        let flag = |value: &Option<Attribute>| matches!(value, Some(Attribute::Flag(true)));
        let ax_role = text(next());
        let subrole = text(next());
        let title = text(next());
        let description = text(next());
        let value = next();
        let placeholder = text(next());
        let enabled = next();
        let focused = next();
        let selected = next();
        let expanded = next();
        let position = next();
        let size = next();
        let titled_by = next();
        let help = text(next());

        let role = roles::macos(&ax_role, &subrole);
        let secure = subrole == "AXSecureTextField" || ax_role == "AXSecureTextField";
        let toggles = matches!(role, "checkbox" | "switch" | "radio");
        let checked = match &value {
            Some(Attribute::Number(number)) if toggles => Some(*number != 0.0),
            Some(Attribute::Flag(on)) if toggles => Some(*on),
            _ => None,
        };
        let value = match value {
            _ if secure || toggles => None,
            Some(Attribute::Text(text)) => Some(text),
            Some(Attribute::Number(number)) => Some(number.to_string()),
            _ => None,
        };
        let mut name = [title, description]
            .into_iter()
            .find(|text| !text.trim().is_empty())
            .unwrap_or_default();
        if name.is_empty()
            && let Some(Attribute::Element(label)) = &titled_by
        {
            name = label
                .text("AXValue")
                .or_else(|| label.text("AXTitle"))
                .unwrap_or_default();
        }
        if name.is_empty() {
            name = [placeholder, help]
                .into_iter()
                .find(|text| !text.is_empty())
                .unwrap_or_else(|| roles::macos_name(&subrole).to_owned());
        }
        let rect = match (position, size) {
            (Some(Attribute::Point(point)), Some(Attribute::Size(size))) => {
                Some(ax::rect(point, size))
            }
            _ => None,
        };
        let mut abilities = Vec::new();
        if !matches!(role, "text" | "window" | "scroll" | "page") {
            for action in element.actions() {
                match action.as_str() {
                    "AXPress" | "AXPick" | "AXOpen" => abilities.push(Ability::Press),
                    "AXShowMenu" => abilities.push(Ability::Menu),
                    _ => {}
                }
            }
        }
        if matches!(role, "field" | "choice" | "slider") {
            if element.settable("AXValue") {
                abilities.push(Ability::Set);
            }
            if element.settable("AXFocused") {
                abilities.push(Ability::Focus);
            }
        }
        let children = if secure {
            Vec::new()
        } else {
            children(element, role)
                .iter()
                .map_while(|child| self.node(child, budget, start))
                .collect()
        };
        Some(RawNode {
            handle: element.clone(),
            role: role.to_owned(),
            name,
            value,
            secure,
            states: States {
                disabled: matches!(enabled, Some(Attribute::Flag(false))),
                focused: flag(&focused),
                selected: flag(&selected),
                checked,
                expanded: match expanded {
                    Some(Attribute::Flag(open)) => Some(open),
                    _ => None,
                },
            },
            abilities,
            rect,
            children,
        })
    }

    fn post_keys(
        &self,
        pid: i32,
        code: u16,
        flags: CGEventFlags,
        text: Option<&str>,
    ) -> Result<()> {
        let units: Vec<u16> = text.unwrap_or_default().encode_utf16().collect();
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(None, code, down).ok_or_else(no_event)?;
            CGEvent::set_flags(Some(&event), flags);
            if !units.is_empty() {
                // SAFETY: the buffer holds `len` units and is copied by the call.
                unsafe {
                    CGEvent::keyboard_set_unicode_string(
                        Some(&event),
                        units.len() as _,
                        units.as_ptr(),
                    );
                }
            }
            CGEvent::post_to_pid(pid, Some(&event));
        }
        Ok(())
    }

    fn focused(&self, pid: i32) -> Option<Ax> {
        Ax::app(pid).element("AXFocusedUIElement")
    }

    /// Moves the app's own keyboard focus, which leaves the user's app in front.
    fn take_focus(&self, pid: i32, field: &Ax) -> bool {
        let arrives = || {
            let start = Instant::now();
            loop {
                if self.focused(pid).as_ref() == Some(field) {
                    return true;
                }
                if start.elapsed() > FOCUS_LIMIT {
                    return false;
                }
                pause();
            }
        };
        self.focused(pid).as_ref() == Some(field)
            || (field.set_flag("AXFocused", true).is_ok() && arrives())
    }

    /// Replaces a field's text as an edit. Setting the value alone does not tell the app.
    fn replace_text(&self, pid: i32, field: &Ax, text: &str) -> Result<()> {
        let secure = field.is_secure();
        let before = field.text("AXValue");
        let set = |text: &str| {
            field
                .set("AXValue", CFString::from_str(text).as_ref())
                .map_err(|error| ax::failure(error, "set value"))
        };
        if secure {
            if !self.take_focus(pid, field) {
                return Err(fail(
                    "failed",
                    "The password field did not take the keyboard focus, so nothing was typed.",
                ));
            }
            set("")?;
            return self.type_keys(pid, text);
        }
        if !in_page(field) && field.settable("AXSelectedText") && self.take_focus(pid, field) {
            let length = before.as_deref().unwrap_or_default().encode_utf16().count();
            if field.select(length)
                && field
                    .set("AXSelectedText", CFString::from_str(text).as_ref())
                    .is_ok()
                && field.text("AXValue").as_deref() == Some(text)
            {
                return Ok(());
            }
        }
        set(text)?;
        let after = field.text("AXValue");
        if after == before && after.as_deref().unwrap_or_default() != text {
            // Pages apply a new value a moment later.
            std::thread::sleep(FOCUS_LIMIT);
            if field.text("AXValue") == before {
                return Err(fail(
                    "no_effect",
                    "The field kept its old value. Use a type step instead.",
                ));
            }
        }
        Ok(())
    }

    fn type_keys(&self, pid: i32, text: &str) -> Result<()> {
        let mut run = String::new();
        let flush = |run: &mut String| -> Result<()> {
            if !run.is_empty() {
                self.post_keys(pid, 0, CGEventFlags(0), Some(run))?;
                run.clear();
                pause();
            }
            Ok(())
        };
        for char in text.chars() {
            let key = match char {
                '\n' => Some(Key::Enter),
                '\t' => Some(Key::Tab),
                _ => None,
            };
            if let Some(press) = key.and_then(keyboard::find) {
                flush(&mut run)?;
                self.post_keys(pid, press.code, CGEventFlags(0), None)?;
                pause();
                continue;
            }
            run.push(char);
            // One event carries at most 20 UTF-16 units.
            if run.encode_utf16().count() >= 18 {
                flush(&mut run)?;
            }
        }
        flush(&mut run)
    }

    fn unwatch(&mut self) {
        if let (Some(old), Some(run_loop)) = (self.observer.take(), CFRunLoop::current()) {
            // SAFETY: the source belongs to this observer and this thread's run loop.
            unsafe {
                run_loop
                    .remove_source(Some(&old.observer.run_loop_source()), kCFRunLoopDefaultMode);
            }
        }
    }
}

fn children(element: &Ax, role: &str) -> Vec<Ax> {
    if matches!(role, "table" | "outline" | "list") {
        let rows = element.elements("AXRows");
        if rows.len() > LONG_TABLE {
            let mut visible: Vec<Ax> = element.element("AXHeader").into_iter().collect();
            visible.extend(element.elements("AXVisibleRows"));
            return visible;
        }
    }
    element.elements("AXChildren")
}

fn has_built_page(element: &Ax, depth: usize) -> bool {
    let children = element.elements("AXChildren");
    if element.text("AXRole").as_deref() == Some("AXWebArea") {
        return !children.is_empty();
    }
    depth < 12
        && children
            .iter()
            .any(|child| has_built_page(child, depth + 1))
}

/// A large area with nothing in it, which is what a web view looks like at first.
fn has_empty_area(element: &Ax, depth: usize) -> bool {
    let children = element.elements("AXChildren");
    if children.is_empty() {
        let role = element.text("AXRole").unwrap_or_default();
        return matches!(role.as_str(), "AXGroup" | "AXScrollArea" | "AXWebArea")
            && element
                .rect()
                .is_some_and(|rect| rect.width >= 100.0 && rect.height >= 60.0);
    }
    depth < 12
        && children
            .iter()
            .take(100)
            .any(|child| has_empty_area(child, depth + 1))
}

fn in_page(element: &Ax) -> bool {
    let mut current = Some(element.clone());
    for _ in 0..40 {
        let Some(element) = current else { return false };
        if element.text("AXRole").as_deref() == Some("AXWebArea") {
            return true;
        }
        current = element.element("AXParent");
    }
    false
}

impl Backend for Mac {
    type Handle = Ax;

    fn permissions(&mut self) -> Vec<PermissionState> {
        vec![
            trust::state(trusted_for_all(), trusted()),
            PermissionState {
                id: Permission::ScreenRecording,
                granted: CGPreflightScreenCaptureAccess() || new_process_may_record(),
                detail: None,
            },
        ]
    }

    fn request(&mut self, permission: Permission) -> Result<()> {
        match permission {
            // The desktop app's permission card leads the person through both.
            Permission::Accessibility | Permission::ScreenRecording => {}
            Permission::Input => return Err(fail("invalid", "macOS has no such permission.")),
        }
        Ok(())
    }

    fn windows(&mut self) -> Result<Vec<Window>> {
        self.windows_where(&|_| true)
    }

    fn windows_where(&mut self, wanted: &dyn Fn(&App) -> bool) -> Result<Vec<Window>> {
        let _span = timing::span("windows");
        let listed = on_screen();
        if !trusted() {
            let mut seen = Vec::new();
            return Ok(listed
                .iter()
                .filter(|entry| entry.layer == 0)
                .map(|entry| {
                    let app = app_of(entry.pid).unwrap_or_else(|| App {
                        pid: entry.pid,
                        id: entry.owner.clone(),
                        name: entry.owner.clone(),
                        active: false,
                    });
                    let first = !seen.contains(&entry.pid);
                    seen.push(entry.pid);
                    Window {
                        key: entry.number.to_string(),
                        app,
                        title: entry.title.clone(),
                        rect: entry.rect,
                        focused: first,
                        minimized: false,
                    }
                })
                .filter(|window| wanted(&window.app))
                .collect());
        }
        let mut pids: Vec<i32> = Vec::new();
        for entry in &listed {
            if !pids.contains(&entry.pid) {
                pids.push(entry.pid);
            }
        }
        let mut apps: Vec<App> = NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|running| {
                running.activationPolicy() == objc2_app_kit::NSApplicationActivationPolicy::Regular
                    || pids.contains(&running.processIdentifier())
            })
            .map(|running| describe_app(&running))
            .filter(|app| wanted(app))
            .collect();
        let alone = apps.len() == 1;
        // Front to back, then apps with nothing on this Space.
        apps.sort_by_key(|app| {
            pids.iter()
                .position(|pid| *pid == app.pid)
                .unwrap_or(usize::MAX)
        });
        Ok(apps
            .iter()
            .flat_map(|app| self.windows_of(app, &listed, alone))
            .collect())
    }

    fn app_windows(&mut self, pid: i32) -> Result<Vec<Window>> {
        let _span = timing::span("app_windows");
        if !trusted() {
            let mut windows = self.windows()?;
            windows.retain(|window| window.app.pid == pid);
            return Ok(windows);
        }
        let Some(app) = app_of(pid) else {
            return Ok(Vec::new());
        };
        Ok(self.windows_of(&app, &on_screen(), true))
    }

    fn menu_bar_items(
        &mut self,
        wanted: &dyn Fn(&App) -> bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Vec<MenuBarItem<Ax>>> {
        need_accessibility()?;
        let mut items = Vec::new();
        for running in NSWorkspace::sharedWorkspace().runningApplications().iter() {
            stopped()?;
            let app = describe_app(&running);
            if !wanted(&app) {
                continue;
            }
            let element = Ax::app(app.pid);
            element.set_timeout(ax::LIST_LIMIT);
            let Some(bar) = element.element("AXExtrasMenuBar") else {
                continue;
            };
            for handle in bar.elements("AXChildren") {
                stopped()?;
                if handle.pid() != Some(app.pid) || handle.flag("AXHidden") {
                    continue;
                }
                let name = ["AXTitle", "AXDescription", "AXHelp"]
                    .into_iter()
                    .find_map(|attribute| {
                        handle
                            .text(attribute)
                            .filter(|value| !value.trim().is_empty())
                    })
                    .unwrap_or_else(|| app.name.clone());
                items.push(MenuBarItem {
                    app: app.clone(),
                    name,
                    handle,
                });
            }
        }
        Ok(items)
    }

    fn press_menu_bar_item(
        &mut self,
        item: &MenuBarItem<Ax>,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<bool> {
        need_accessibility()?;
        if matches!(item.handle.get("AXEnabled"), Some(Attribute::Flag(false))) {
            return Err(fail("disabled", format!(r#""{}" is disabled."#, item.name)));
        }
        let actions = item.handle.actions();
        let action = ["AXPress", "AXShowMenu"]
            .into_iter()
            .find(|action| actions.iter().any(|available| available == action))
            .unwrap_or("AXPress");
        stopped()?;
        match item.handle.perform(action) {
            Ok(()) => Ok(true),
            Err(AXError::CannotComplete) => Ok(false),
            Err(error) => Err(ax::failure(error, "press the menu bar icon")),
        }
    }

    fn menu_bar_contents(&mut self, item: &MenuBarItem<Ax>) -> Option<RawNode<Ax>> {
        need_accessibility().ok()?;
        let menu = item.handle.element("AXShownMenuUIElement").or_else(|| {
            item.handle
                .elements("AXChildren")
                .into_iter()
                .find(|child| {
                    matches!(
                        child.text("AXRole").as_deref(),
                        Some("AXMenu" | "AXPopover")
                    ) && !child.flag("AXHidden")
                })
        })?;
        if menu.pid() != Some(item.app.pid) {
            return None;
        }
        self.node(&menu, &mut { MAX_NODES }, Instant::now())
    }

    fn displays(&mut self) -> Result<Vec<Rect>> {
        Ok(display_ids()
            .into_iter()
            .map(|id| {
                let bounds = CGDisplayBounds(id);
                ax::rect(bounds.origin, bounds.size)
            })
            .collect())
    }

    fn window_at(&mut self, point: Point) -> Result<Option<Window>> {
        need_accessibility()?;
        let Some(element) = Ax::system().at(point) else {
            return Ok(None);
        };
        let Some(app) = element.pid().and_then(app_of) else {
            return Ok(None);
        };
        let window = element.element("AXWindow").unwrap_or(element);
        let known = self
            .windows_of(&app, &on_screen(), true)
            .into_iter()
            .find(|candidate| {
                self.windows
                    .get(&candidate.key)
                    .is_some_and(|known| known.ax == window)
            });
        // Menus and system panels are not in the app's window list, but still cover others.
        Ok(Some(known.unwrap_or_else(|| Window {
            key: String::new(),
            title: app.name.clone(),
            app,
            rect: window.rect().unwrap_or(Rect {
                x: point.x,
                y: point.y,
                width: 1.0,
                height: 1.0,
            }),
            focused: false,
            minimized: false,
        })))
    }

    fn tree(&mut self, window: &Window) -> Result<RawNode<Ax>> {
        let _span = timing::span("tree");
        need_accessibility()?;
        let element = self.window_ref(window)?.ax.clone();
        self.prepare(&window.app, &element);
        self.node(&element, &mut { MAX_NODES }, Instant::now())
            .ok_or_else(|| {
                fail(
                    "failed",
                    format!("\"{}\" did not describe its window.", window.app.name),
                )
            })
    }

    fn row_count(&mut self, table: &Ax) -> Option<usize> {
        match table.get("AXRows")? {
            Attribute::Elements(rows) => Some(rows.len()),
            _ => None,
        }
    }

    fn capture_window(&mut self, window: &Window, full: bool) -> Result<Frame> {
        let _span = timing::span("capture");
        need_screen()?;
        let number = match self.windows.get(&window.key) {
            Some(known) => known.number,
            None => window.key.parse().ok(),
        };
        let number = number
            .ok_or_else(|| fail("not_found", "macOS does not list this window for capture."))?;
        capture::capture(&Subject::Window(number), full)
    }

    fn read_text(&mut self, frame: &Frame) -> Vec<(String, Rect)> {
        let _span = timing::span("read_text");
        text::read(frame)
    }
    fn capture_display(&mut self, display: usize, own_pids: &[i32], full: bool) -> Result<Frame> {
        need_screen()?;
        let id = *display_ids()
            .get(display)
            .ok_or_else(|| fail("not_found", "That display is not connected."))?;
        capture::capture(
            &Subject::Display {
                id,
                hide_pids: own_pids,
            },
            full,
        )
    }

    fn element(&mut self, window: &Window, handle: &Ax, action: &ElementAction) -> Result<()> {
        let _span = timing::span("press");
        need_accessibility()?;
        match action {
            ElementAction::Press => {
                let actions = handle.actions();
                let name = ["AXPress", "AXPick", "AXOpen"]
                    .into_iter()
                    .find(|name| actions.iter().any(|action| action == name))
                    .unwrap_or("AXPress");
                match handle.perform(name) {
                    // A button that opens a modal dialog answers only when the dialog closes.
                    Ok(()) | Err(AXError::CannotComplete) => Ok(()),
                    Err(error) => Err(ax::failure(error, "press")),
                }
            }
            ElementAction::ShowMenu => match handle.perform("AXShowMenu") {
                Ok(()) | Err(AXError::CannotComplete) => Ok(()),
                Err(error) => Err(ax::failure(error, "show menu")),
            },
            ElementAction::Focus => handle
                .set_flag("AXFocused", true)
                .map_err(|error| ax::failure(error, "focus")),
            ElementAction::Reveal => handle
                .perform("AXScrollToVisible")
                .map_err(|error| ax::failure(error, "scroll into view")),
            ElementAction::Set(text) => {
                if !matches!(handle.get("AXValue"), Some(Attribute::Number(_))) {
                    return self.replace_text(window.app.pid, handle, text);
                }
                let number: f64 = text
                    .trim()
                    .parse()
                    .map_err(|_| fail("invalid", "This element takes a number."))?;
                handle
                    .set("AXValue", CFNumber::new_f64(number).as_ref())
                    .map_err(|error| ax::failure(error, "set value"))
            }
        }
    }

    fn control_at(&mut self, window: &Window, point: Point) -> Result<Option<Ax>> {
        need_accessibility()?;
        let mut current = Ax::app(window.app.pid).at(point);
        for _ in 0..4 {
            let Some(element) = current else { break };
            let role = element.text("AXRole").unwrap_or_default();
            // A click in a field places the cursor, which a press does not.
            if matches!(
                role.as_str(),
                "AXWindow" | "AXTextField" | "AXTextArea" | "AXWebArea"
            ) {
                break;
            }
            if element.actions().iter().any(|action| action == "AXPress") {
                return Ok(Some(element));
            }
            current = element.element("AXParent");
        }
        Ok(None)
    }

    fn menu(
        &mut self,
        window: &Window,
        path: &[String],
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<()> {
        need_accessibility()?;
        let mut menu = Ax::app(window.app.pid)
            .element("AXMenuBar")
            .ok_or_else(|| fail("not_found", "This app has no menu bar."))?;
        for (depth, wanted) in path.iter().enumerate() {
            let items = menu.elements("AXChildren");
            let titles: Vec<String> = items
                .iter()
                .map(|item| item.text("AXTitle").unwrap_or_default())
                .collect();
            let Some(at) = titles.iter().position(|title| same_label(title, wanted)) else {
                let titles: Vec<String> = titles
                    .into_iter()
                    .filter(|title| !title.is_empty())
                    .collect();
                return Err(fail(
                    "not_found",
                    format!(
                        "No menu item \"{wanted}\". There are: {}.",
                        titles.join(", ")
                    ),
                ));
            };
            let item = &items[at];
            if depth + 1 == path.len() {
                if matches!(item.get("AXEnabled"), Some(Attribute::Flag(false))) {
                    return Err(fail("disabled", format!("\"{wanted}\" is disabled.")));
                }
                stopped()?;
                return match item.perform("AXPress") {
                    Ok(()) | Err(AXError::CannotComplete) => Ok(()),
                    Err(error) => Err(ax::failure(error, "choose the menu item")),
                };
            }
            menu = item
                .elements("AXChildren")
                .into_iter()
                .next()
                .ok_or_else(|| fail("not_found", format!("\"{wanted}\" has no submenu.")))?;
        }
        Ok(())
    }

    fn input_is_shared(&self) -> bool {
        false
    }

    fn pointer_idle(&mut self) -> Option<Duration> {
        let since = [
            CGEventType::MouseMoved,
            CGEventType::LeftMouseDragged,
            CGEventType::RightMouseDragged,
            CGEventType::LeftMouseDown,
            CGEventType::RightMouseDown,
            CGEventType::ScrollWheel,
        ]
        .into_iter()
        .map(|kind| {
            CGEventSource::seconds_since_last_event_type(CGEventSourceStateID::HIDSystemState, kind)
        })
        .fold(f64::INFINITY, f64::min);
        // The system counts Fox's own events too.
        let own = self.moved_pointer.map(|at| at.elapsed().as_secs_f64());
        if own.is_some_and(|own| since + OWN_EVENT_LAG >= own) {
            return None;
        }
        Duration::try_from_secs_f64(since).ok()
    }

    fn pointer(
        &mut self,
        window: &Window,
        event: &Pointer,
        real: bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Via> {
        need_accessibility()?;
        let number = self.window_ref(window).ok().and_then(|known| known.number);
        let pid = window.app.pid;
        let post = |event: &CGEvent| {
            if real {
                CGEvent::post(CGEventTapLocation::HIDEventTap, Some(event));
            } else {
                if let Some(number) = number {
                    let at = CGEvent::location(Some(event));
                    set_window_point(
                        event,
                        CGPoint {
                            x: at.x - window.rect.x,
                            y: at.y - window.rect.y,
                        },
                    );
                    for field in [
                        WINDOW_NUMBER,
                        CGEventField::MouseEventWindowUnderMousePointer,
                        CGEventField::MouseEventWindowUnderMousePointerThatCanHandleThisEvent,
                    ] {
                        CGEvent::set_integer_value_field(Some(event), field, i64::from(number));
                    }
                }
                CGEvent::post_to_pid(pid, Some(event));
            }
            pause();
        };
        let mouse = |kind, at, button| {
            CGEvent::new_mouse_event(None, kind, cg(at), button).ok_or_else(no_event)
        };
        let before = real.then(pointer_place).flatten();
        let mut last = event.points()[0];
        let mut drawn = Ok(());
        match event {
            Pointer::Click {
                at,
                button,
                count,
                modifiers,
            } => {
                let (button, down, up) = match button {
                    Button::Left => (
                        CGMouseButton::Left,
                        CGEventType::LeftMouseDown,
                        CGEventType::LeftMouseUp,
                    ),
                    Button::Right => (
                        CGMouseButton::Right,
                        CGEventType::RightMouseDown,
                        CGEventType::RightMouseUp,
                    ),
                    Button::Middle => (
                        CGMouseButton::Center,
                        CGEventType::OtherMouseDown,
                        CGEventType::OtherMouseUp,
                    ),
                };
                let field = (!real && button == CGMouseButton::Left)
                    .then(|| Ax::app(pid).at(*at))
                    .flatten()
                    .filter(|element| {
                        element.text("AXRole").is_some_and(|role| {
                            matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox")
                        }) && element.settable("AXFocused")
                    });
                post(&*mouse(CGEventType::MouseMoved, *at, button)?);
                for click in 1..=*count {
                    for kind in [down, up] {
                        let event = mouse(kind, *at, button)?;
                        CGEvent::set_flags(Some(&event), flags(*modifiers));
                        CGEvent::set_integer_value_field(
                            Some(&event),
                            CGEventField::MouseEventClickState,
                            i64::from(click),
                        );
                        post(&event);
                    }
                }
                if let Some(field) = field
                    && !self.take_focus(pid, &field)
                {
                    return Err(fail(
                        "no_effect",
                        "The click did not move the keyboard focus to that field. Repeat it with foreground.",
                    ));
                }
            }
            Pointer::Drag { path } => {
                let left = CGMouseButton::Left;
                // Made first, so that nothing can keep the button from being released.
                let release = mouse(CGEventType::LeftMouseUp, path[path.len() - 1], left)?;
                post(&*mouse(CGEventType::MouseMoved, path[0], left)?);
                post(&*mouse(CGEventType::LeftMouseDown, path[0], left)?);
                for at in moves(path) {
                    drawn = stopped();
                    if drawn.is_err() {
                        CGEvent::set_location(Some(&release), cg(last));
                        break;
                    }
                    if let Ok(event) = mouse(CGEventType::LeftMouseDragged, at, left) {
                        post(&event);
                        last = at;
                    }
                }
                post(&release);
            }
            Pointer::Scroll { at, right, down } => {
                let event = CGEvent::new_scroll_wheel_event2(
                    None,
                    CGScrollEventUnit::Line,
                    2,
                    -down,
                    -right,
                    0,
                )
                .ok_or_else(no_event)?;
                CGEvent::set_location(Some(&event), cg(*at));
                if real {
                    post(&*mouse(CGEventType::MouseMoved, *at, CGMouseButton::Left)?);
                }
                post(&event);
            }
        }
        // A user who moves the pointer meanwhile keeps it where they put it.
        if let Some(before) = before
            && stays_at(last)
            && let Some(back) =
                CGEvent::new_mouse_event(None, CGEventType::MouseMoved, before, CGMouseButton::Left)
        {
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&back));
        }
        if real {
            self.moved_pointer = Some(Instant::now());
        }
        drawn?;
        Ok(if real { Via::Pointer } else { Via::Background })
    }

    fn key(&mut self, window: &Window, chord: Chord) -> Result<Via> {
        need_accessibility()?;
        // An app in the background has no key window, so its Select All reaches no field.
        let only_command = Modifiers {
            command: true,
            ..Modifiers::default()
        };
        if chord.key == Key::Char('a')
            && chord.modifiers == only_command
            && let Some(field) = self.focused(window.app.pid)
            && !field.is_secure()
            && let Some(text) = field.text("AXValue")
            && field.select(text.encode_utf16().count())
        {
            return Ok(Via::Element);
        }
        let mut modifiers = chord.modifiers;
        match keyboard::find(chord.key) {
            Some(press) => {
                modifiers.shift |= press.shift;
                self.post_keys(window.app.pid, press.code, flags(modifiers), None)?;
            }
            None => {
                let Key::Char(char) = chord.key else {
                    return Err(fail("unsupported", "This keyboard has no such key."));
                };
                let mut buffer = [0; 4];
                let text = char.encode_utf8(&mut buffer);
                self.post_keys(window.app.pid, 0, flags(modifiers), Some(text))?;
            }
        }
        Ok(Via::Background)
    }

    fn text(&mut self, window: &Window, text: &str) -> Result<Via> {
        need_accessibility()?;
        let focused = Ax::app(window.app.pid).element("AXFocusedUIElement");
        // Works in the background without any key event. Pages need the events.
        if let Some(focused) = focused
            && !text.contains(['\n', '\t'])
            && focused.settable("AXSelectedText")
            // A password field accepts this call and ignores it.
            && !focused.is_secure()
            && !in_page(&focused)
            && focused
                .set("AXSelectedText", CFString::from_str(text).as_ref())
                .is_ok()
        {
            return Ok(Via::Element);
        }
        self.type_keys(window.app.pid, text)?;
        Ok(Via::Background)
    }

    fn open(&mut self, app: &str) -> Result<()> {
        let _span = timing::span("open");
        let by_id = app.contains('.') && !app.contains(['/', ' ']);
        let run = |flag: &str| {
            Command::new("/usr/bin/open")
                .args(["-g", flag, app])
                .output()
                .is_ok_and(|output| output.status.success())
        };
        // -g opens it without taking the user's focus.
        if (by_id && run("-b")) || run("-a") {
            return Ok(());
        }
        Err(fail("not_found", format!("No app is called \"{app}\".")))
    }

    fn front_app(&mut self) -> Option<i32> {
        NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|app| app.processIdentifier())
    }

    fn give_back(&mut self, pid: i32, since: Duration) {
        let used = [
            CGEventType::LeftMouseDown,
            CGEventType::RightMouseDown,
            CGEventType::KeyDown,
        ]
        .into_iter()
        .any(|kind| {
            CGEventSource::seconds_since_last_event_type(CGEventSourceStateID::HIDSystemState, kind)
                < since.as_secs_f64()
        });
        if !used {
            let _ = Ax::app(pid).set_flag("AXFrontmost", true);
        }
    }

    fn raise(&mut self, window: &Window) -> Result<()> {
        need_accessibility()?;
        let known = self.window_ref(window)?;
        if window.minimized {
            let _ = known.ax.set_flag("AXMinimized", false);
        }
        let _ = known.ax.set_flag("AXMain", true);
        let _ = known.ax.perform("AXRaise");
        Ax::app(known.pid)
            .set_flag("AXFrontmost", true)
            .map_err(|error| ax::failure(error, "bring the app to the front"))
    }

    fn watch(&mut self, window: &Window) {
        let pid = window.app.pid;
        if !trusted() || self.observer.as_ref().is_some_and(|known| known.pid == pid) {
            return;
        }
        self.unwatch();
        let mut observer: *mut AXObserver = std::ptr::null_mut();
        // SAFETY: on success `observer` holds a reference we own.
        let observer = unsafe {
            if AXObserver::create(pid, Some(on_change), NonNull::from(&mut observer))
                != AXError::Success
            {
                return;
            }
            let Some(observer) = NonNull::new(observer) else {
                return;
            };
            CFRetained::from_raw(observer)
        };
        let app = Ax::app(pid);
        for name in NOTIFICATIONS {
            // SAFETY: the callback ignores its context pointer.
            unsafe {
                observer.add_notification(&app.0, &CFString::from_str(name), std::ptr::null_mut());
            }
        }
        if let Some(run_loop) = CFRunLoop::current() {
            // SAFETY: source and run loop both belong to this thread.
            unsafe {
                run_loop.add_source(Some(&observer.run_loop_source()), kCFRunLoopDefaultMode);
            }
        }
        self.observer = Some(Observer { pid, observer });
    }

    fn wait_event(&mut self, limit: Duration) -> bool {
        let before = CHANGES.with(Cell::get);
        let start = Instant::now();
        loop {
            let left = limit.saturating_sub(start.elapsed());
            // SAFETY: the mode is a system constant.
            let result =
                CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, left.as_secs_f64(), true);
            if CHANGES.with(Cell::get) != before {
                return true;
            }
            if left.is_zero() {
                return false;
            }
            // Without any source the run loop returns at once instead of waiting.
            if result == CFRunLoopRunResult::Finished {
                std::thread::sleep(left);
            }
        }
    }

    fn release(&mut self) {
        self.unwatch();
        for (pid, switch) in self.prepared.drain() {
            if let Some(switch) = switch {
                let _ = Ax::app(pid).set_flag(switch, false);
            }
        }
        self.windows.clear();
        self.silent.clear();
    }
}

fn display_ids() -> Vec<u32> {
    let mut ids = [0; 16];
    let mut count = 0;
    // SAFETY: the buffer holds 16 ids and the count is written on success.
    unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    ids[..count as usize].to_vec()
}

pub fn system_version() -> String {
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    format!("{}.{}", version.majorVersion, version.minorVersion)
}

/// Takes one picture of the screen and drops it. macOS asks a second question at the first capture
/// of an app that chooses what to capture itself, and not in Apple's own picker. This brings the
/// question while the person sets Fox up. Nothing here answers it.
const FIRST_CAPTURE: &str = "--first-capture";

fn first_capture() -> i32 {
    const FAILED: i32 = 1;
    const NO_PERMISSION: i32 = 2;
    if !crate::parent::is_fox() || !CGPreflightScreenCaptureAccess() {
        return NO_PERMISSION;
    }
    let Some(main) = MainThreadMarker::new() else {
        return FAILED;
    };
    NSApplication::sharedApplication(main)
        .setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    let Some(&id) = display_ids().first() else {
        return FAILED;
    };
    let screen = Subject::Display { id, hide_pids: &[] };
    i32::from(capture::capture_within(&screen, false, Duration::from_secs(120)).is_err())
}

unsafe extern "C-unwind" fn wake(_: *mut c_void) {}

pub fn run() {
    let mode = std::env::args().nth(1);
    if mode.as_deref() == Some(MAY_RECORD) {
        std::process::exit(i32::from(!CGPreflightScreenCaptureAccess()));
    }
    if mode.as_deref() == Some(approval::APPROVAL) {
        std::process::exit(approval::run(std::env::args().skip(2)));
    }
    if mode.as_deref() == Some(FIRST_CAPTURE) {
        std::process::exit(first_capture());
    }
    if mode.as_deref() == Some(card::PERMISSIONS) {
        return card::print_permissions();
    }
    let main = MainThreadMarker::new().expect("runs on the main thread");
    if mode.as_deref() == Some(card::PERMISSION_CARD) {
        return card::run(main);
    }
    // ScreenCaptureKit and the keyboard layout need a connection to the window server.
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);

    let cancel = Arc::new(Cancel::default());
    let (send, receive) = mpsc::channel::<Request>();
    let mut context = CFRunLoopSourceContext {
        version: 0,
        info: std::ptr::null_mut(),
        retain: None,
        release: None,
        copyDescription: None,
        equal: None,
        hash: None,
        schedule: None,
        cancel: None,
        perform: Some(wake),
    };
    // SAFETY: the context is copied; the source is used from this run loop and signalled from one thread.
    let source = unsafe { CFRunLoopSource::new(None, 0, &mut context) }.expect("run loop source");
    let run_loop = CFRunLoop::current().expect("run loop");
    run_loop.add_source(Some(&source), unsafe { kCFRunLoopDefaultMode });

    struct Waker(CFRetained<CFRunLoopSource>, CFRetained<CFRunLoop>);
    // SAFETY: CFRunLoopSourceSignal and CFRunLoopWakeUp may be called from any thread.
    unsafe impl Send for Waker {}
    impl Waker {
        fn wake(&self) {
            self.0.signal();
            self.1.wake_up();
        }
    }
    let waker = Waker(source, run_loop);
    let reader = cancel.clone();
    std::thread::spawn(move || {
        let waker = waker;
        protocol::read(&reader, |request| {
            let _ = send.send(request);
            waker.wake();
        });
        drop(send);
        waker.wake();
    });

    let mut session = Session::new(Mac::new(), protocol::own_from_args(), cancel.flag.clone());
    let mut recorder = Recorder::new(watch::Watch::new(), protocol::own_from_args());
    protocol::ready();
    loop {
        while let Some(raw) = recorder.source.next() {
            recorder.on(raw);
        }
        recorder.tick();
        protocol::recorded(recorder.take());
        match receive.try_recv() {
            Ok(request) => {
                if !protocol::answer_recorder(&mut recorder, &request) {
                    protocol::answer(&mut session, &cancel, request);
                }
            }
            Err(mpsc::TryRecvError::Disconnected) => break,
            Err(mpsc::TryRecvError::Empty) => {
                // Also keeps NSWorkspace's list of running apps current.
                // SAFETY: the mode is a system constant.
                let limit = if recorder.is_on() { TICK } else { 3_600.0 };
                CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, limit, true);
            }
        }
    }
    recorder.finish();
    session.release();
}
