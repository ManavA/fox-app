//! What the person clicks and types on a Mac, for the recorder. It only listens: a slow app cannot
//! hold up the person's own input.
use super::ax::{Attribute, Ax};
use super::{Mac, app_of, children, fail, keyboard, need_accessibility};
use crate::model::{App, Point, Result};
use crate::recorder::{Control, Menu, Place, Raw, Row, Seen, Source, names_a_place};
use crate::tree;
use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString, NSWorkspace};
use objc2_core_foundation::{
    CFMachPort, CFRetained, CFRunLoop, CFRunLoopSource, kCFRunLoopDefaultMode,
};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventTapOptions,
    CGEventTapPlacement, CGEventTapProxy, CGEventType,
};
use objc2_foundation::NSString;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::time::Instant;

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

const DEEPEST: usize = 40;
const ROW_NODES: usize = 60;
const LABEL_NODES: usize = 8;
const SIBLINGS: usize = 200;
const DRAG: f64 = 8.0;
/// Set by password managers, see nspasteboard.org.
const CONCEALED: &str = "org.nspasteboard.ConcealedType";
const CONTROLS: &[&str] = &[
    "button", "link", "tab", "menuitem", "checkbox", "radio", "switch", "field", "choice", "slider",
];

thread_local! {
    static HEARD: RefCell<VecDeque<Raw<Point>>> = const { RefCell::new(VecDeque::new()) };
    static DEAF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

unsafe extern "C-unwind" fn heard(
    _: CGEventTapProxy,
    kind: CGEventType,
    event: NonNull<CGEvent>,
    _: *mut c_void,
) -> *mut CGEvent {
    // SAFETY: the system passes a live event for the length of the call.
    let raw = read(kind, unsafe { event.as_ref() });
    if let Some(raw) = raw {
        HEARD.with_borrow_mut(|heard| heard.push_back(raw));
    }
    event.as_ptr()
}

fn read(kind: CGEventType, event: &CGEvent) -> Option<Raw<Point>> {
    let place = CGEvent::location(Some(event));
    let at = Point {
        x: place.x,
        y: place.y,
    };
    match kind {
        CGEventType::LeftMouseDown | CGEventType::RightMouseDown => {
            let count =
                CGEvent::integer_value_field(Some(event), CGEventField::MouseEventClickState);
            Some(Raw::Down {
                at,
                right: kind == CGEventType::RightMouseDown,
                count: count.clamp(1, 3) as u32,
            })
        }
        CGEventType::LeftMouseUp | CGEventType::RightMouseUp => Some(Raw::Up { at }),
        CGEventType::KeyDown => key(event),
        CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput => {
            DEAF.set(true);
            None
        }
        _ => None,
    }
}

fn key(event: &CGEvent) -> Option<Raw<Point>> {
    let code = CGEvent::integer_value_field(Some(event), CGEventField::KeyboardEventKeycode);
    let code = u16::try_from(code).ok()?;
    let flags = CGEvent::flags(Some(event));
    let has = |flag: CGEventFlags| flags.0 & flag.0 != 0;
    let shortcut = has(CGEventFlags::MaskCommand) || has(CGEventFlags::MaskControl);
    let (name, special) = keyboard::name(code)?;
    let mut keys = String::new();
    for (flag, word) in [
        (CGEventFlags::MaskCommand, "mod+"),
        (CGEventFlags::MaskControl, "ctrl+"),
        (CGEventFlags::MaskAlternate, "alt+"),
        (CGEventFlags::MaskShift, "shift+"),
    ] {
        if has(flag) {
            keys.push_str(word);
        }
    }
    keys.push_str(&name);
    let text = (!shortcut && !special)
        .then(|| typed(event))
        .flatten()
        .or_else(|| (!shortcut && name == "space").then(|| " ".to_owned()));
    Some(Raw::Key { keys, text })
}

fn typed(event: &CGEvent) -> Option<String> {
    let mut buffer = [0u16; 16];
    let mut length = 0;
    // SAFETY: the buffer holds as many units as the call is told.
    unsafe {
        CGEvent::keyboard_get_unicode_string(
            Some(event),
            buffer.len() as _,
            &mut length,
            buffer.as_mut_ptr(),
        )
    };
    let text = String::from_utf16_lossy(&buffer[..(length as usize).min(buffer.len())]);
    (!text.is_empty() && !text.chars().any(char::is_control)).then_some(text)
}

struct Tap {
    port: CFRetained<CFMachPort>,
    source: CFRetained<CFRunLoopSource>,
}

pub struct Watch {
    mac: Mac,
    tap: Option<Tap>,
}

impl Watch {
    pub fn new() -> Self {
        Self {
            mac: Mac::new(),
            tap: None,
        }
    }

    /// The next thing the person did. The system switches a tap off that was slow once.
    pub fn next(&mut self) -> Option<Raw<Point>> {
        if DEAF.replace(false)
            && let Some(tap) = &self.tap
        {
            CGEvent::tap_enable(&tap.port, true);
        }
        HEARD.with_borrow_mut(VecDeque::pop_front)
    }

    fn name(&self, element: &Ax, nodes: usize) -> Option<(String, String)> {
        let node = self.mac.node(element, &mut { nodes }, Instant::now())?;
        Some((node.role.clone(), tree::name(&node)))
    }

    fn row(&self, element: &Ax, table: Option<&Ax>) -> Row {
        let mut cells = Vec::new();
        if let Some(node) = self.mac.node(element, &mut { ROW_NODES }, Instant::now()) {
            tree::cells(&node, &mut cells);
        }
        Row {
            table: table
                .and_then(|table| self.name(table, 1))
                .map_or_else(String::new, |(_, name)| name),
            index: match element.get("AXIndex") {
                Some(Attribute::Number(index)) => index as usize,
                _ => 0,
            },
            cells,
        }
    }

    fn nth(&self, element: &Ax, parent: Option<&Ax>, role: &str) -> usize {
        let Some(parent) = parent else { return 0 };
        let parent_role = self
            .name(parent, 1)
            .map_or_else(String::new, |(role, _)| role);
        let role_of = |ax: &Ax| self.name(ax, 1).map(|(role, _)| role);
        children(parent, &parent_role)
            .iter()
            .take(SIBLINGS)
            .take_while(|child| *child != element)
            .filter(|child| role_of(child).as_deref() == Some(role))
            .count()
    }

    fn control(&self, chain: &[Ax]) -> Option<Control> {
        let element = chain.first()?;
        let (role, name) = self.name(element, LABEL_NODES)?;
        let mut path = Vec::new();
        let mut row = None;
        for (at, ax) in chain.iter().enumerate() {
            let Some((role, name)) = self.name(ax, 1) else {
                continue;
            };
            if role == "row" && row.is_none() {
                row = Some(self.row(ax, chain.get(at + 1)));
            }
            if at > 0 && names_a_place(&role, &name) {
                path.push(Place { role, name });
            }
        }
        path.reverse();
        let nth = self.nth(element, chain.get(1), &role);
        Some(Control {
            role,
            name,
            path,
            nth,
            row,
        })
    }

    /// The control that a click on `chain[0]` is meant for: not the text drawn on a button, and the
    /// row for what only shows its text.
    fn meant(&self, chain: &[Ax]) -> usize {
        let roles: Vec<String> = chain
            .iter()
            .take(8)
            .map(|ax| self.name(ax, 1).map_or_else(String::new, |(role, _)| role))
            .collect();
        let row = roles.iter().position(|role| role == "row");
        let control = roles
            .iter()
            .take(4)
            .position(|role| CONTROLS.contains(&role.as_str()))
            .filter(|at| row.is_none_or(|row| *at < row))
            .filter(|at| roles[*at] != "field" || row.is_none() || chain[*at].settable("AXValue"));
        control.or(row).unwrap_or(0)
    }

    fn menu(&self, chain: &[Ax]) -> Option<Menu> {
        let mut path = Vec::new();
        for (at, ax) in chain.iter().enumerate() {
            match ax.text("AXRole").unwrap_or_default().as_str() {
                "AXMenuItem" | "AXMenuBarItem" => path.push(self.name(ax, LABEL_NODES)?.1),
                "AXMenuBar" => {
                    path.reverse();
                    return Some(Menu::Bar(path));
                }
                "AXPopUpButton" | "AXMenuButton" | "AXComboBox" if at > 0 => {
                    return self.control(&chain[at..]).map(Menu::Choice);
                }
                "AXMenu" => {}
                _ => return None,
            }
        }
        None
    }

    fn seen(&self, element: Ax, meant: bool) -> Option<Seen<Ax>> {
        let app: App = element.pid().and_then(app_of)?;
        let mut chain = vec![element];
        while chain.len() < DEEPEST
            && let Some(parent) = chain.last().and_then(|last| last.element("AXParent"))
        {
            if parent.text("AXRole").as_deref() == Some("AXApplication") {
                break;
            }
            chain.push(parent);
        }
        let menu = self.menu(&chain);
        if meant && menu.is_none() {
            chain.drain(..self.meant(&chain));
        }
        let element = chain.first()?.clone();
        let window = element
            .element("AXWindow")
            .or_else(|| chain.last().cloned())
            .and_then(|window| window.text("AXTitle"))
            .unwrap_or_default();
        let node = self.mac.node(&element, &mut 1, Instant::now())?;
        Some(Seen {
            secure: node.secure,
            multiline: element.text("AXRole").as_deref() == Some("AXTextArea"),
            checked: node.states.checked,
            control: self.control(&chain)?,
            handle: element,
            app,
            window,
            menu,
        })
    }
}

impl Source for Watch {
    type Handle = Ax;
    type Spot = Point;

    fn start(&mut self) -> Result<()> {
        need_accessibility()?;
        let events = [
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
            CGEventType::RightMouseDown,
            CGEventType::RightMouseUp,
            CGEventType::KeyDown,
        ]
        .iter()
        .fold(0u64, |mask, kind| mask | 1 << kind.0);
        // SAFETY: the callback has this signature and uses no context.
        let port = unsafe {
            CGEvent::tap_create(
                CGEventTapLocation::SessionEventTap,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                events,
                Some(heard),
                std::ptr::null_mut(),
            )
        }
        .ok_or_else(|| {
            fail(
                "failed",
                "macOS did not let Fox watch the pointer and keys.",
            )
        })?;
        let source = CFMachPort::new_run_loop_source(None, Some(&port), 0).ok_or_else(|| {
            fail(
                "failed",
                "macOS did not let Fox watch the pointer and keys.",
            )
        })?;
        if let Some(run_loop) = CFRunLoop::current() {
            // SAFETY: the mode is a system constant.
            run_loop.add_source(Some(&source), unsafe { kCFRunLoopDefaultMode });
        }
        HEARD.with_borrow_mut(VecDeque::clear);
        CGEvent::tap_enable(&port, true);
        self.tap = Some(Tap { port, source });
        Ok(())
    }

    fn stop(&mut self) {
        let Some(tap) = self.tap.take() else { return };
        CGEvent::tap_enable(&tap.port, false);
        if let Some(run_loop) = CFRunLoop::current() {
            // SAFETY: the mode is a system constant.
            run_loop.remove_source(Some(&tap.source), unsafe { kCFRunLoopDefaultMode });
        }
        tap.port.invalidate();
        HEARD.with_borrow_mut(VecDeque::clear);
    }

    fn at(&mut self, spot: &Point) -> Option<Seen<Ax>> {
        self.seen(Ax::system().at(*spot)?, true)
    }

    fn focused(&mut self) -> Option<Seen<Ax>> {
        let focused = Ax::system().element("AXFocusedUIElement").or_else(|| {
            let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
            let app = Ax::app(front.processIdentifier());
            app.element("AXFocusedUIElement")
                .or_else(|| app.element("AXFocusedWindow"))
        })?;
        self.seen(focused, false)
    }

    fn value(&mut self, handle: &Ax) -> Option<String> {
        if handle.is_secure() {
            return None;
        }
        match handle.get("AXValue")? {
            Attribute::Text(text) => Some(text),
            Attribute::Number(number) => Some(number.to_string()),
            _ => None,
        }
    }

    fn secure_input(&mut self) -> bool {
        // SAFETY: takes no arguments and changes nothing.
        unsafe { IsSecureEventInputEnabled() != 0 }
    }

    fn clipboard(&mut self) -> Option<String> {
        let board = NSPasteboard::generalPasteboard();
        let concealed = NSString::from_str(CONCEALED);
        if board
            .types()
            .is_some_and(|types| types.iter().any(|kind| *kind == *concealed))
        {
            return None;
        }
        // SAFETY: the type is a system constant.
        let text = board.stringForType(unsafe { NSPasteboardTypeString });
        Some(text.map(|text| text.to_string()).unwrap_or_default())
    }

    fn is_drag(&self, from: &Point, to: &Point) -> bool {
        (from.x - to.x).hypot(from.y - to.y) > DRAG
    }
}
