//! AT-SPI over plain D-Bus. Properties are asked for in parallel, a tree level at a time.
use super::Bus;
use crate::backend::ElementAction;
use crate::model::{Ability, RawNode, Rect, Result, States, fail};
use crate::roles;
use futures_util::future::{join, join_all};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use zbus::blocking::{MessageIterator, connection::Builder};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const ACTION: &str = "org.a11y.atspi.Action";
const COMPONENT: &str = "org.a11y.atspi.Component";
const EDITABLE: &str = "org.a11y.atspi.EditableText";
const TEXT: &str = "org.a11y.atspi.Text";
const VALUE: &str = "org.a11y.atspi.Value";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
const REGISTRY: &str = "org.a11y.atspi.Registry";
const ROOT: &str = "/org/a11y/atspi/accessible/root";
const NULL: &str = "/org/a11y/atspi/null";
const MAX_NODES: usize = 4_000;
const MAX_CHILDREN: usize = 200;
const TREE_LIMIT: Duration = Duration::from_secs(3);
const CALL_LIMIT: Duration = Duration::from_millis(1_500);
const MAX_TEXT: i32 = 4_000;
const EVENTS: &[&str] = &["object:", "window:"];
/// Coordinates relative to the window: Wayland apps do not know where they are on the screen.
const IN_WINDOW: u32 = 1;
const ANYWHERE: u32 = 6;
const PASSWORD: u32 = 40;
const TOGGLE_BUTTON: u32 = 62;

mod state {
    pub const CHECKED: u32 = 4;
    pub const EDITABLE: u32 = 7;
    pub const ENABLED: u32 = 8;
    pub const EXPANDABLE: u32 = 9;
    pub const EXPANDED: u32 = 10;
    pub const FOCUSABLE: u32 = 11;
    pub const FOCUSED: u32 = 12;
    pub const PRESSED: u32 = 20;
    pub const SELECTED: u32 = 23;
    pub const SENSITIVE: u32 = 24;
    pub const SHOWING: u32 = 25;
    pub const CHECKABLE: u32 = 41;
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Element {
    pub app: String,
    pub path: String,
}

type Reference = (String, OwnedObjectPath);

fn element((app, path): Reference) -> Option<Element> {
    (path.as_str() != NULL && !app.is_empty()).then(|| Element {
        app,
        path: path.to_string(),
    })
}

struct Read {
    role: u32,
    name: String,
    description: String,
    states: u64,
    interfaces: Vec<String>,
    actions: Vec<String>,
    children: Vec<Element>,
    extents: Option<(i32, i32, i32, i32)>,
    text: Option<String>,
    placeholder: Option<String>,
}

impl Read {
    fn is(&self, state: u32) -> bool {
        self.states & (1 << state) != 0
    }

    fn has(&self, interface: &str) -> bool {
        self.interfaces.iter().any(|name| name == interface)
    }
}

/// The action that does what a click does. Whole names only: GTK labels offer `link.open`.
fn press_index(actions: &[String]) -> Option<usize> {
    const PRESSES: &[&str] = &[
        "press",
        "click",
        "toggle",
        "activate",
        "check",
        "uncheck",
        "jump",
        "open",
        "select",
        "listitem.select",
        "expand or collapse",
        "clickancestor",
        "click ancestor",
    ];
    PRESSES.iter().find_map(|wanted| {
        actions
            .iter()
            .position(|name| name.to_lowercase() == *wanted)
    })
}

fn menu_index(actions: &[String]) -> Option<usize> {
    actions.iter().position(|name| {
        matches!(
            name.to_lowercase().as_str(),
            "showmenu" | "show menu" | "menu" | "showcontextmenu" | "context menu"
        )
    })
}

/// A menu's title has no press of its own: a click on it shows the menu.
fn click_index(role: &str, actions: &[String]) -> Option<usize> {
    press_index(actions).or_else(|| (role == "menuitem").then(|| menu_index(actions)).flatten())
}

fn node(element: &Element, read: &Read, origin: Option<(f64, f64)>) -> RawNode<Element> {
    let role = roles::linux(read.role);
    let secure = read.role == PASSWORD;
    let toggles = matches!(role, "checkbox" | "switch" | "radio")
        || read.role == TOGGLE_BUTTON
        || (role == "menuitem" && read.is(state::CHECKABLE));
    let editable = read.is(state::EDITABLE) || read.has(EDITABLE);
    let mut abilities = Vec::new();
    if click_index(role, &read.actions).is_some() && role != "field" {
        abilities.push(Ability::Press);
    }
    // Chromium calls its fields editable but takes no text for them, so those are typed into.
    if read.has(EDITABLE) || (read.has(VALUE) && (editable || role == "slider")) {
        abilities.push(Ability::Set);
    }
    if read.is(state::FOCUSABLE) {
        abilities.push(Ability::Focus);
    }
    if menu_index(&read.actions).is_some() && role != "menuitem" {
        abilities.push(Ability::Menu);
    }
    let name = [
        Some(&read.name),
        Some(&read.description),
        read.placeholder.as_ref(),
    ]
    .into_iter()
    .flatten()
    .find(|text| !text.trim().is_empty())
    .cloned()
    .unwrap_or_default();
    let text = read.text.clone().filter(|_| !secure);
    let (name, value) = if role == "text" && name.is_empty() {
        (text.unwrap_or_default(), None)
    } else {
        let value = text.filter(|text| *text != name);
        (name, value)
    };
    RawNode {
        handle: element.clone(),
        role: role.to_owned(),
        name,
        value,
        secure,
        states: States {
            disabled: !(read.is(state::ENABLED) || read.is(state::SENSITIVE)),
            focused: read.is(state::FOCUSED),
            selected: read.is(state::SELECTED),
            checked: toggles.then(|| read.is(state::CHECKED) || read.is(state::PRESSED)),
            expanded: read.is(state::EXPANDABLE).then(|| read.is(state::EXPANDED)),
        },
        abilities,
        rect: match (read.extents, origin) {
            (Some((x, y, width, height)), Some((left, top))) if width > 0 && height > 0 => {
                Some(Rect {
                    x: left + f64::from(x),
                    y: top + f64::from(y),
                    width: f64::from(width),
                    height: f64::from(height),
                })
            }
            _ => None,
        },
        children: Vec::new(),
    }
}

pub struct Atspi {
    bus: Bus,
    watched: Arc<Mutex<Option<String>>>,
    changes: mpsc::Receiver<()>,
    listening: bool,
}

/// Whether the desktop's accessibility service is on, which makes apps describe themselves.
pub fn enabled(session: &Bus) -> bool {
    status(session)
        .and_then(|status| status.get_property("IsEnabled"))
        .unwrap_or(false)
}

pub fn enable(session: &Bus) -> zbus::Result<()> {
    status(session)?
        .set_property("IsEnabled", true)
        .map_err(Into::into)
}

fn status(session: &Bus) -> zbus::Result<zbus::blocking::Proxy<'_>> {
    zbus::blocking::Proxy::new(session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Status")
}

impl Atspi {
    pub fn connect(session: &Bus) -> zbus::Result<Self> {
        let address: String = session
            .call_method(
                Some("org.a11y.Bus"),
                "/org/a11y/bus",
                Some("org.a11y.Bus"),
                "GetAddress",
                &(),
            )?
            .body()
            .deserialize()?;
        let bus = Builder::address(address.as_str())?
            .method_timeout(CALL_LIMIT)
            .build()?;
        let watched = Arc::new(Mutex::new(None));
        let (send, changes) = mpsc::channel();
        for interface in ["org.a11y.atspi.Event.Object", "org.a11y.atspi.Event.Window"] {
            let rule = zbus::MatchRule::builder()
                .msg_type(zbus::message::Type::Signal)
                .interface(interface)?
                .build();
            let events = MessageIterator::for_match_rule(rule, &bus, Some(256))?;
            let (watched, send) = (watched.clone(), send.clone());
            std::thread::spawn(move || {
                for event in events.flatten() {
                    let header = event.header();
                    let from = header.sender().map(|name| name.as_str());
                    let ours = watched
                        .lock()
                        .is_ok_and(|watched| watched.is_some() && watched.as_deref() == from);
                    if ours && send.send(()).is_err() {
                        break;
                    }
                }
            });
        }
        Ok(Self {
            bus,
            watched,
            changes,
            listening: false,
        })
    }

    async fn call<B, R>(
        &self,
        element: &Element,
        interface: &str,
        method: &str,
        body: &B,
    ) -> zbus::Result<R>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
        R: for<'d> zbus::zvariant::DynamicDeserialize<'d>,
    {
        self.bus
            .inner()
            .call_method(
                Some(element.app.as_str()),
                element.path.as_str(),
                Some(interface),
                method,
                body,
            )
            .await?
            .body()
            .deserialize()
    }

    fn now<B, R>(
        &self,
        element: &Element,
        interface: &str,
        method: &str,
        body: &B,
    ) -> zbus::Result<R>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
        R: for<'d> zbus::zvariant::DynamicDeserialize<'d>,
    {
        zbus::block_on(self.call(element, interface, method, body))
    }

    async fn property<T: TryFrom<OwnedValue>>(
        &self,
        element: &Element,
        interface: &str,
        name: &str,
    ) -> Option<T> {
        let value: OwnedValue = self
            .call(element, PROPERTIES, "Get", &(interface, name))
            .await
            .ok()?;
        T::try_from(value).ok()
    }

    async fn children(&self, element: &Element) -> Vec<Element> {
        self.call::<_, Vec<Reference>>(element, ACCESSIBLE, "GetChildren", &())
            .await
            .unwrap_or_default()
            .into_iter()
            .take(MAX_CHILDREN)
            .filter_map(self::element)
            .collect()
    }

    async fn actions(&self, element: &Element) -> Vec<String> {
        let count: i32 = self
            .property(element, ACTION, "NActions")
            .await
            .unwrap_or(0);
        join_all((0..count.clamp(0, 12)).map(|index| async move {
            self.call::<_, String>(element, ACTION, "GetName", &(index,))
                .await
                .unwrap_or_default()
        }))
        .await
    }

    async fn read(&self, element: &Element) -> Option<Read> {
        let (role, states) = join(
            self.call::<_, u32>(element, ACCESSIBLE, "GetRole", &()),
            self.call::<_, Vec<u32>>(element, ACCESSIBLE, "GetState", &()),
        )
        .await;
        let role = role.ok()?;
        let states = states
            .ok()?
            .iter()
            .take(2)
            .enumerate()
            .fold(0, |all, (at, part)| all | u64::from(*part) << (32 * at));
        let ((name, description), (interfaces, children)) = join(
            join(
                self.property::<String>(element, ACCESSIBLE, "Name"),
                self.property::<String>(element, ACCESSIBLE, "Description"),
            ),
            join(
                self.call::<_, Vec<String>>(element, ACCESSIBLE, "GetInterfaces", &()),
                self.children(element),
            ),
        )
        .await;
        let mut read = Read {
            role,
            states,
            name: name.unwrap_or_default(),
            description: description.unwrap_or_default(),
            interfaces: interfaces.unwrap_or_default(),
            actions: Vec::new(),
            children,
            extents: None,
            text: None,
            placeholder: None,
        };
        if read.name.is_empty() && roles::linux(read.role) == "field" {
            read.placeholder = self
                .call::<_, HashMap<String, String>>(element, ACCESSIBLE, "GetAttributes", &())
                .await
                .ok()
                .and_then(|mut attributes| attributes.remove("placeholder-text"));
        }
        let secure = read.role == PASSWORD;
        if secure {
            read.children.clear();
        }
        let (extents, (actions, text)) = join(
            async {
                if !read.has(COMPONENT) {
                    return None;
                }
                self.call::<_, (i32, i32, i32, i32)>(
                    element,
                    COMPONENT,
                    "GetExtents",
                    &(IN_WINDOW,),
                )
                .await
                .ok()
            },
            join(
                async {
                    if read.has(ACTION) {
                        self.actions(element).await
                    } else {
                        Vec::new()
                    }
                },
                async {
                    if secure {
                        return None;
                    }
                    if read.has(TEXT) {
                        return self
                            .call::<_, String>(element, TEXT, "GetText", &(0, MAX_TEXT))
                            .await
                            .ok()
                            // Stands for an embedded child, which is listed on its own.
                            .map(|text| text.replace('\u{fffc}', "").trim().to_owned())
                            .filter(|text| !text.is_empty());
                    }
                    if read.has(VALUE) {
                        return self
                            .property::<f64>(element, VALUE, "CurrentValue")
                            .await
                            .map(|value| value.to_string());
                    }
                    None
                },
            ),
        )
        .await;
        read.extents = extents;
        read.actions = actions;
        read.text = text;
        Some(read)
    }

    /// The accessible windows of a process. One process can hold several app roots.
    pub fn windows_of(&self, pid: i32) -> Vec<(Element, String, u32)> {
        let registry = Element {
            app: REGISTRY.to_owned(),
            path: ROOT.to_owned(),
        };
        zbus::block_on(async {
            let apps = self.children(&registry).await;
            let pids = join_all(apps.iter().map(|app| async {
                self.bus
                    .inner()
                    .call_method(
                        Some("org.freedesktop.DBus"),
                        "/org/freedesktop/DBus",
                        Some("org.freedesktop.DBus"),
                        "GetConnectionUnixProcessID",
                        &(app.app.as_str(),),
                    )
                    .await
                    .ok()?
                    .body()
                    .deserialize::<u32>()
                    .ok()
            }))
            .await;
            let mut found = Vec::new();
            for (app, _) in apps
                .iter()
                .zip(pids)
                .filter(|(_, of)| of.is_some_and(|of| i64::from(of) == i64::from(pid)))
            {
                let windows = self.children(app).await;
                let named = join_all(windows.iter().map(|window| {
                    join(
                        self.property::<String>(window, ACCESSIBLE, "Name"),
                        self.call::<_, u32>(window, ACCESSIBLE, "GetRole", &()),
                    )
                }))
                .await;
                found.extend(
                    windows
                        .into_iter()
                        .zip(named)
                        .map(|(window, (name, role))| {
                            (window, name.unwrap_or_default(), role.unwrap_or_default())
                        }),
                );
            }
            found
        })
    }

    /// `client` is where the window's contents are on the screen.
    pub fn tree(&self, root: &Element, client: Option<Rect>) -> Option<RawNode<Element>> {
        let start = Instant::now();
        let mut reads: Vec<(Element, Read, usize)> = Vec::new();
        let mut level = vec![(root.clone(), usize::MAX)];
        while !level.is_empty() && reads.len() < MAX_NODES && start.elapsed() < TREE_LIMIT {
            level.truncate(MAX_NODES - reads.len());
            let answers = zbus::block_on(join_all(
                level.iter().map(|(element, _)| self.read(element)),
            ));
            let mut next = Vec::new();
            for ((element, parent), read) in level.into_iter().zip(answers) {
                let Some(read) = read else { continue };
                // Closed menus and other tabs stay in the tree, but are not on the screen.
                if parent != usize::MAX && !read.is(state::SHOWING) {
                    continue;
                }
                let at = reads.len();
                next.extend(read.children.iter().map(|child| (child.clone(), at)));
                reads.push((element, read, parent));
            }
            level = next;
        }
        let zero = reads.first()?.1.extents.unwrap_or_default();
        let origin =
            client.map(|client| (client.x - f64::from(zero.0), client.y - f64::from(zero.1)));
        let mut nodes: Vec<Option<RawNode<Element>>> = reads
            .iter()
            .map(|(element, read, _)| Some(node(element, read, origin)))
            .collect();
        // Children come after their parent, so going backwards every node is complete when moved.
        for at in (1..nodes.len()).rev() {
            if let Some(mut done) = nodes[at].take() {
                done.children.reverse();
                if let Some(parent) = &mut nodes[reads[at].2] {
                    parent.children.push(done);
                }
            }
        }
        let mut root = nodes.swap_remove(0)?;
        root.children.reverse();
        Some(root)
    }

    /// The items of the nearest menus inside `parent`. Closed menus have them too in most apps.
    pub fn menu_items(&self, parent: &Element) -> Vec<(Element, String)> {
        const DEEPEST: usize = 4;
        zbus::block_on(async {
            let mut items = Vec::new();
            let mut level = self.children(parent).await;
            for _ in 0..DEEPEST {
                let seen = join_all(level.iter().map(|element| {
                    join(
                        self.call::<_, u32>(element, ACCESSIBLE, "GetRole", &()),
                        self.property::<String>(element, ACCESSIBLE, "Name"),
                    )
                }))
                .await;
                let mut inner = Vec::new();
                for (element, (role, name)) in level.into_iter().zip(seen) {
                    if role.is_ok_and(|role| roles::linux(role) == "menuitem") {
                        items.push((element, name.unwrap_or_default()));
                    } else {
                        inner.push(element);
                    }
                }
                level = join_all(inner.iter().map(|element| self.children(element)))
                    .await
                    .concat();
            }
            items
        })
    }

    fn failure(error: &zbus::Error, action: &str) -> crate::model::Fail {
        match error {
            zbus::Error::MethodError(name, _, _)
                if name.ends_with("UnknownObject") || name.ends_with("ServiceUnknown") =>
            {
                fail("stale", "The element is gone.")
            }
            zbus::Error::MethodError(name, _, _) if name.ends_with("NotSupported") => {
                fail("unsupported", format!("This element cannot {action}."))
            }
            _ => fail("failed", format!("The app did not {action}: {error}")),
        }
    }

    fn act(
        &self,
        element: &Element,
        choose: fn(&str, &[String]) -> Option<usize>,
        verb: &str,
    ) -> Result<()> {
        // Tells a gone element from one without actions.
        let role = self
            .now::<_, u32>(element, ACCESSIBLE, "GetRole", &())
            .map_err(|error| Self::failure(&error, verb))?;
        let actions = zbus::block_on(self.actions(element));
        let index = choose(roles::linux(role), &actions)
            .ok_or_else(|| fail("unsupported", format!("This element cannot {verb}.")))?;
        match self.now::<_, bool>(element, ACTION, "DoAction", &(index as i32,)) {
            Ok(true) => Ok(()),
            Ok(false) => Err(fail("failed", format!("The app did not {verb}."))),
            // A button that opens a modal dialog answers only when the dialog closes.
            Err(zbus::Error::InputOutput(error))
                if error.kind() == std::io::ErrorKind::TimedOut =>
            {
                Ok(())
            }
            Err(error) => Err(Self::failure(&error, verb)),
        }
    }

    pub fn element(&self, element: &Element, action: &ElementAction) -> Result<()> {
        let done = |result: zbus::Result<bool>, verb: &str| match result {
            Ok(true) => Ok(()),
            Ok(false) => Err(fail("failed", format!("The app did not {verb}."))),
            Err(error) => Err(Self::failure(&error, verb)),
        };
        match action {
            ElementAction::Press => self.act(element, click_index, "press"),
            ElementAction::ShowMenu => {
                self.act(element, |_, actions| menu_index(actions), "show a menu")
            }
            ElementAction::Focus => {
                let states: Vec<u32> = self
                    .now(element, ACCESSIBLE, "GetState", &())
                    .map_err(|error| Self::failure(&error, "focus"))?;
                if states
                    .first()
                    .is_some_and(|states| states & (1 << state::FOCUSED) != 0)
                {
                    return Ok(());
                }
                match self.now(element, COMPONENT, "GrabFocus", &()) {
                    Ok(false) => Err(fail("unsupported", "The app did not focus this element.")),
                    result => done(result, "focus"),
                }
            }
            ElementAction::Reveal => done(
                self.now(element, COMPONENT, "ScrollTo", &(ANYWHERE,)),
                "scroll into view",
            ),
            ElementAction::Set(text) => {
                let interfaces: Vec<String> =
                    self.now(element, ACCESSIBLE, "GetInterfaces", &())
                        .map_err(|error| Self::failure(&error, "set value"))?;
                if interfaces.iter().any(|name| name == EDITABLE) {
                    done(
                        self.now(element, EDITABLE, "SetTextContents", &(text.as_str(),)),
                        "set value",
                    )?;
                    // Typing goes on at the end, as it does after a person fills in a field.
                    let end = text.chars().count() as i32;
                    let _ = self.now::<_, bool>(element, TEXT, "SetCaretOffset", &(end,));
                    return Ok(());
                }
                let number: f64 = text
                    .trim()
                    .parse()
                    .map_err(|_| fail("invalid", "This element takes a number."))?;
                self.now::<_, ()>(
                    element,
                    PROPERTIES,
                    "Set",
                    &(VALUE, "CurrentValue", Value::from(number)),
                )
                .map_err(|error| Self::failure(&error, "set value"))
            }
        }
    }

    /// Types at the cursor without the keyboard. `false` when the app does not support it.
    pub fn insert(&self, element: &Element, text: &str) -> bool {
        let caret: Option<i32> = zbus::block_on(self.property(element, TEXT, "CaretOffset"));
        let Some(caret) = caret.filter(|caret| *caret >= 0) else {
            return false;
        };
        let selections: i32 = self.now(element, TEXT, "GetNSelections", &()).unwrap_or(0);
        // Typing replaces a selection, and inserting does not.
        if selections > 0 {
            return false;
        }
        let length = text.chars().count() as i32;
        let inserted = self
            .now(element, EDITABLE, "InsertText", &(caret, text, length))
            .unwrap_or(false);
        if inserted {
            // GTK leaves the cursor in front of the new text.
            let _ = self.now::<_, bool>(element, TEXT, "SetCaretOffset", &(caret + length,));
        }
        inserted
    }

    pub fn watch(&mut self, app: Option<String>) {
        if let Ok(mut watched) = self.watched.lock() {
            *watched = app;
        }
        if !self.listening {
            for event in EVENTS {
                let _ = self.registry("RegisterEvent", &(event, Vec::<&str>::new(), ""));
            }
            self.listening = true;
        }
    }

    fn registry<B>(&self, method: &str, body: &B) -> zbus::Result<zbus::Message>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
    {
        self.bus.call_method(
            Some(REGISTRY),
            "/org/a11y/atspi/registry",
            Some(REGISTRY),
            method,
            body,
        )
    }

    pub fn release(&mut self) {
        if let Ok(mut watched) = self.watched.lock() {
            *watched = None;
        }
        if std::mem::take(&mut self.listening) {
            for event in EVENTS {
                let _ = self.registry("DeregisterEvent", &(event,));
            }
        }
    }

    pub fn wait(&self, limit: Duration) -> bool {
        if self.changes.recv_timeout(limit).is_err() {
            return false;
        }
        while self.changes.try_recv().is_ok() {}
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(role: u32, actions: &[&str], states: &[u32]) -> Read {
        Read {
            role,
            name: String::new(),
            description: String::new(),
            states: states.iter().fold(0, |all, state| all | 1 << state),
            interfaces: vec![COMPONENT.to_owned(), TEXT.to_owned()],
            actions: actions.iter().map(|name| (*name).to_owned()).collect(),
            children: Vec::new(),
            extents: Some((5, 6, 70, 20)),
            text: Some("secret".to_owned()),
            placeholder: None,
        }
    }

    fn plain(read: &Read) -> RawNode<Element> {
        let element = Element {
            app: ":1.1".to_owned(),
            path: "/a".to_owned(),
        };
        node(&element, read, Some((100.0, 200.0)))
    }

    #[test]
    fn a_password_never_leaves_the_app() {
        let node = plain(&read(PASSWORD, &[], &[state::EDITABLE]));
        assert!(node.secure);
        assert_eq!((node.value, node.name), (None, String::new()));
    }

    #[test]
    fn picks_the_action_that_a_click_does() {
        let names = |names: &[&str]| {
            names
                .iter()
                .map(|name| (*name).to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(press_index(&names(&["SetFocus", "Press"])), Some(1));
        assert_eq!(press_index(&names(&["ShowMenu", "SetFocus"])), None);
        assert_eq!(press_index(&names(&["clipboard.copy", "link.open"])), None);
        assert_eq!(click_index("menuitem", &names(&["Show Menu"])), Some(0));
        assert_eq!(click_index("button", &names(&["Show Menu"])), None);
        assert_eq!(menu_index(&names(&["Press", "ShowMenu"])), Some(1));
    }

    #[test]
    fn sets_only_what_the_app_takes() {
        let with = |role: u32, interface: Option<&str>| {
            let mut field = read(role, &[], &[state::EDITABLE, state::FOCUSABLE]);
            field.interfaces.extend(interface.map(str::to_owned));
            plain(&field).abilities
        };
        assert_eq!(with(79, None), [Ability::Focus]);
        for interface in [EDITABLE, VALUE] {
            assert_eq!(with(79, Some(interface)), [Ability::Set, Ability::Focus]);
        }
    }

    #[test]
    fn maps_states_and_places_elements_on_the_screen() {
        let node = plain(&read(
            7,
            &["Toggle"],
            &[state::ENABLED, state::CHECKED, state::FOCUSABLE],
        ));
        assert_eq!(node.states.checked, Some(true));
        assert!(!node.states.disabled);
        assert_eq!(node.abilities, [Ability::Press, Ability::Focus]);
        assert_eq!(
            node.rect,
            Some(Rect {
                x: 105.0,
                y: 206.0,
                width: 70.0,
                height: 20.0
            })
        );
        assert!(plain(&read(29, &[], &[])).states.disabled);
    }
}
