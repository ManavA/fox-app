mod apps;
mod atspi;
mod capture;
mod kwin;
mod portal;

use crate::backend::{Backend, ElementAction, PermissionState, Pointer};
use crate::image::Frame;
use crate::keys::Chord;
use crate::model::{
    Ability, App, Permission, Point, RawNode, Rect, Result, States, Via, Window, fail, missing,
};
use crate::protocol::{self, Cancel};
use crate::session::Session;
use atspi::{Atspi, Element};
use kwin::{Kwin, Placed};
use portal::Portal;
use std::process::{Command, Stdio};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

type Bus = zbus::blocking::Connection;

const MENU: u32 = 33;
const POPUP_MENU: u32 = 41;
const TOOL_TIP: u32 = 64;
const LIST_BOX: u32 = 98;
const MENU_LIMIT: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_millis(40);

struct Linux {
    kwin: Option<Kwin>,
    atspi: Option<Atspi>,
    portal: Option<Portal>,
    own_pids: Vec<i32>,
    cancel: Arc<Cancel>,
}

pub fn run() {
    let own = protocol::own_from_args();
    let cancel = Arc::new(Cancel::default());
    let (send, requests) = mpsc::channel();
    let reader = cancel.clone();
    std::thread::spawn(move || protocol::read(&reader, |request| drop(send.send(request))));
    let backend = Linux {
        kwin: None,
        atspi: None,
        portal: None,
        own_pids: own.pids.clone(),
        cancel: cancel.clone(),
    };
    let mut session = Session::new(backend, own, cancel.flag.clone());
    protocol::ready();
    #[cfg(feature = "rehearse")]
    {
        let mut recorder = crate::rehearse::recorder(&session);
        while let Ok(request) = requests.recv() {
            if request.method == "record_play" {
                let played = crate::rehearse::play(&mut session, &mut recorder, &request);
                protocol::answer_with(&request, played);
            } else if !protocol::answer_recorder(&mut recorder, &request) {
                protocol::answer(&mut session, &cancel, request);
            }
            protocol::recorded(recorder.take());
        }
        session.release();
    }
    #[cfg(not(feature = "rehearse"))]
    protocol::serve(&mut session, &cancel, &requests);
}

fn same_label(label: &str, wanted: &str) -> bool {
    let plain = |text: &str| {
        text.replace(['&', '_'], "")
            .trim_end_matches(['…', '.'])
            .trim()
            .to_lowercase()
    };
    plain(label) == plain(wanted)
}

fn find<'a>(
    node: &'a RawNode<Element>,
    test: &dyn Fn(&RawNode<Element>) -> bool,
) -> Option<&'a RawNode<Element>> {
    if test(node) {
        return Some(node);
    }
    node.children.iter().find_map(|child| find(child, test))
}

/// The deepest pressable element under `point`. A field is not one: a click places its cursor.
fn pressable_at(node: &RawNode<Element>, point: Point) -> Option<&RawNode<Element>> {
    if node.rect.is_some_and(|rect| !rect.contains(point)) {
        return None;
    }
    if node.role == "field" {
        return None;
    }
    let mut field = false;
    for child in node.children.iter().rev() {
        if let Some(found) = pressable_at(child, point) {
            return Some(found);
        }
        field |= child.role == "field" && child.rect.is_some_and(|rect| rect.contains(point));
    }
    (!field && node.rect.is_some() && node.abilities.contains(&Ability::Press)).then_some(node)
}

impl Linux {
    fn kwin(&mut self) -> Result<&mut Kwin> {
        if self.kwin.is_none() {
            let cancel = self.cancel.clone();
            self.kwin = Some(Kwin::connect(move || protocol::stop(&cancel))?);
        }
        self.kwin
            .as_mut()
            .ok_or_else(|| fail("failed", "KWin is not connected."))
    }

    fn atspi(&mut self) -> Result<&mut Atspi> {
        let bus = self.kwin()?.bus().clone();
        if !atspi::enabled(&bus) {
            return Err(missing(
                Permission::Accessibility,
                "Apps do not describe their windows yet. The user can allow it in Fox's Settings, Computer control.",
            ));
        }
        if self.atspi.is_none() {
            let atspi = Atspi::connect(&bus)
                .map_err(|error| fail("failed", format!("Could not read apps: {error}")))?;
            self.atspi = Some(atspi);
        }
        self.atspi
            .as_mut()
            .ok_or_else(|| fail("failed", "Accessibility is not connected."))
    }

    fn portal(&mut self) -> Result<&mut Portal> {
        if self.portal.is_none() {
            let bus = self.kwin()?.bus().clone();
            self.portal = Some(Portal::new(bus));
        }
        self.portal
            .as_mut()
            .ok_or_else(|| fail("failed", "The portal is not connected."))
    }

    fn placed(&mut self, key: &str) -> Result<Placed> {
        self.kwin()?
            .windows()?
            .into_iter()
            .find(|placed| placed.window.key == key)
            .ok_or_else(|| fail("not_found", "This window has closed."))
    }

    /// The accessible window that KWin shows as `window`, and the app's open menus.
    fn roots(&mut self, window: &Window) -> Result<(Option<Element>, Vec<Element>)> {
        let candidates = self.atspi()?.windows_of(window.app.pid);
        let is_popup = |role: u32| matches!(role, POPUP_MENU | MENU | TOOL_TIP | LIST_BOX);
        let popups = candidates
            .iter()
            .filter(|(_, _, role)| is_popup(*role))
            .map(|(element, _, _)| element.clone())
            .collect();
        let windows: Vec<_> = candidates
            .into_iter()
            .filter(|(_, _, role)| !is_popup(*role))
            .collect();
        let names: Vec<&str> = windows.iter().map(|(_, name, _)| name.as_str()).collect();
        let root = named(&names, &window.title).map(|at| windows[at].0.clone());
        Ok((root, popups))
    }

    fn focused_field(&mut self, window: &Window) -> Option<Element> {
        let root = self.tree(window).ok()?;
        find(&root, &|node| {
            node.states.focused && node.abilities.contains(&Ability::Set) && node.role == "field"
        })
        .map(|node| node.handle.clone())
    }
}

/// Which window has this title. KWin can add the app's name after the one the app gave, but a
/// window whose whole title fits comes first: "Setup 1" is not "Setup".
fn named(names: &[&str], title: &str) -> Option<usize> {
    if names.len() == 1 {
        return Some(0);
    }
    names.iter().position(|name| *name == title).or_else(|| {
        names
            .iter()
            .position(|name| !name.is_empty() && title.starts_with(&format!("{name} ")))
    })
}

impl Backend for Linux {
    type Handle = Element;

    fn permissions(&mut self) -> Vec<PermissionState> {
        let (connected, detail) = match self.kwin() {
            Ok(kwin) => (Some(kwin.bus().clone()), None),
            Err(error) => (None, Some(error.message)),
        };
        let state = |id, granted| PermissionState {
            id,
            granted,
            detail: detail.clone(),
        };
        vec![
            state(
                Permission::Accessibility,
                connected.as_ref().is_some_and(atspi::enabled),
            ),
            state(
                Permission::ScreenRecording,
                connected.is_some() && capture::allowed(),
            ),
            state(Permission::Input, connected.is_some() && portal::allowed()),
        ]
    }

    fn request(&mut self, permission: Permission) -> Result<()> {
        match permission {
            Permission::Accessibility => atspi::enable(self.kwin()?.bus())
                .map_err(|error| fail("failed", format!("Could not turn it on: {error}"))),
            // The desktop app installs the capture helper.
            Permission::ScreenRecording => Ok(()),
            Permission::Input => self.portal()?.ask(),
        }
    }

    fn windows(&mut self) -> Result<Vec<Window>> {
        let own = self.own_pids.clone();
        let kwin = self.kwin()?;
        kwin.guard(&own);
        Ok(kwin
            .windows()?
            .into_iter()
            .filter(|placed| placed.normal)
            .map(|placed| placed.window)
            .collect())
    }

    fn displays(&mut self) -> Result<Vec<Rect>> {
        Ok(self
            .kwin()?
            .screens()?
            .into_iter()
            .map(|(_, rect)| rect)
            .collect())
    }

    fn window_at(&mut self, point: Point) -> Result<Option<Window>> {
        Ok(self
            .kwin()?
            .windows()?
            .into_iter()
            .map(|placed| placed.window)
            .find(|window| !window.minimized && window.rect.contains(point)))
    }

    fn tree(&mut self, window: &Window) -> Result<RawNode<Element>> {
        let client = self.placed(&window.key)?.client;
        let (root, popups) = self.roots(window)?;
        let atspi = self.atspi()?;
        let mut tree = root
            .and_then(|root| atspi.tree(&root, Some(client)))
            // The app does not describe this window. Its picture still works.
            .unwrap_or_else(|| RawNode {
                handle: Element {
                    app: String::new(),
                    path: window.key.clone(),
                },
                role: "window".to_owned(),
                name: window.title.clone(),
                value: None,
                secure: false,
                states: States::default(),
                abilities: Vec::new(),
                rect: Some(client),
                children: Vec::new(),
            });
        // Where an open menu is on the screen is unknown, so its items can only be pressed.
        tree.children
            .extend(popups.iter().filter_map(|popup| atspi.tree(popup, None)));
        Ok(tree)
    }

    fn capture_window(&mut self, window: &Window, _full: bool) -> Result<Frame> {
        let rect = self.placed(&window.key)?.window.rect;
        capture::take("window", &window.key, rect)
    }

    fn capture_display(&mut self, display: usize, own_pids: &[i32], _full: bool) -> Result<Frame> {
        let kwin = self.kwin()?;
        let screens = kwin.screens()?;
        let (name, rect) = screens
            .get(display)
            .ok_or_else(|| fail("not_found", "There is no such screen."))?;
        let mut frame = capture::take("screen", name, *rect)?;
        // KWin cannot leave windows out of a picture, so Fox's are painted over.
        let (across, down) = (
            frame.width as f64 / rect.width,
            frame.height as f64 / rect.height,
        );
        for placed in kwin.windows()? {
            let window = &placed.window;
            if window.minimized || !own_pids.contains(&window.app.pid) {
                continue;
            }
            let Some(part) = window.rect.intersect(rect) else {
                continue;
            };
            let left = ((part.x - rect.x) * across) as usize;
            let right =
                (((part.x + part.width - rect.x) * across).ceil() as usize).min(frame.width);
            let bottom =
                (((part.y + part.height - rect.y) * down).ceil() as usize).min(frame.height);
            for row in ((part.y - rect.y) * down) as usize..bottom {
                let start = row * frame.width * 4;
                for pixel in frame.rgba[start + left * 4..start + right * 4]
                    .as_chunks_mut::<4>()
                    .0
                {
                    pixel.copy_from_slice(&[128, 128, 128, 255]);
                }
            }
        }
        Ok(frame)
    }

    fn element(&mut self, window: &Window, handle: &Element, action: &ElementAction) -> Result<()> {
        if handle.app.is_empty() {
            return Err(fail(
                "unsupported",
                "This app does not describe its window.",
            ));
        }
        match self.atspi()?.element(handle, action) {
            // Qt focuses only in the active window.
            Err(error)
                if error.code == "unsupported"
                    && *action == ElementAction::Focus
                    && !window.focused =>
            {
                self.raise(window)?;
                self.wait_event(MENU_LIMIT);
                self.atspi()?.element(handle, action)
            }
            result => result,
        }
    }

    fn control_at(&mut self, window: &Window, point: Point) -> Result<Option<Element>> {
        let root = match self.tree(window) {
            Ok(root) => root,
            Err(error) if error.code == "permission_missing" => return Ok(None),
            Err(error) => return Err(error),
        };
        Ok(pressable_at(&root, point).map(|found| found.handle.clone()))
    }

    fn menu(
        &mut self,
        window: &Window,
        path: &[String],
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<()> {
        let (root, _) = self.roots(window)?;
        let mut menu = root.ok_or_else(|| fail("not_found", "This app has no menu bar."))?;
        for (depth, wanted) in path.iter().enumerate() {
            let start = Instant::now();
            let mut opened = false;
            menu = loop {
                let mut items = self.atspi()?.menu_items(&menu);
                if opened {
                    // An open menu can be a window of its own rather than part of its item.
                    for popup in self.roots(window)?.1 {
                        items.extend(self.atspi()?.menu_items(&popup));
                    }
                }
                if let Some(at) = items.iter().position(|(_, name)| same_label(name, wanted)) {
                    break items.swap_remove(at).0;
                }
                if depth > 0 && !opened {
                    // Some apps fill a menu only when it opens.
                    stopped()?;
                    self.element(window, &menu, &ElementAction::Press)?;
                    opened = true;
                } else if depth == 0 || start.elapsed() > MENU_LIMIT {
                    let names: Vec<_> = items
                        .iter()
                        .map(|(_, name)| name.as_str())
                        .filter(|name| !name.is_empty())
                        .take(40)
                        .collect();
                    return Err(fail(
                        "not_found",
                        format!(
                            "There is no menu item \"{wanted}\". There are: {}.",
                            names.join(", ")
                        ),
                    ));
                }
                self.wait_event(POLL);
            };
        }
        stopped()?;
        self.element(window, &menu, &ElementAction::Press)
    }

    fn input_is_shared(&self) -> bool {
        true
    }

    fn pointer(
        &mut self,
        _: &Window,
        event: &Pointer,
        _: bool,
        stopped: &dyn Fn() -> Result<()>,
    ) -> Result<Via> {
        self.portal()?.pointer(event, stopped)?;
        Ok(Via::Pointer)
    }

    fn key(&mut self, _: &Window, chord: Chord) -> Result<Via> {
        self.portal()?.key(chord)?;
        Ok(Via::Keyboard)
    }

    fn text(&mut self, window: &Window, text: &str) -> Result<Via> {
        if let Some(field) = self.focused_field(window)
            && self.atspi()?.insert(&field, text)
        {
            return Ok(Via::Element);
        }
        self.portal()?.text(text)?;
        Ok(Via::Keyboard)
    }

    fn installed(&mut self, app: &str) -> Option<App> {
        let id = apps::find(app)?.file_stem()?.to_str()?.to_owned();
        Some(App {
            pid: -1,
            name: apps::name(&id),
            id,
            active: false,
        })
    }

    fn open(&mut self, app: &str) -> Result<()> {
        let open = self.windows()?.into_iter().find(|window| {
            window.app.name.eq_ignore_ascii_case(app) || window.app.id.eq_ignore_ascii_case(app)
        });
        if let Some(window) = open {
            return self.raise(&window);
        }
        let entry = apps::find(app)
            .ok_or_else(|| fail("not_found", format!("No app is called \"{app}\".")))?;
        let started = Command::new("gio")
            .arg("launch")
            .arg(entry)
            .stdin(Stdio::null())
            // stdout carries the protocol.
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        match started {
            Ok(status) if status.success() => Ok(()),
            _ => Err(fail("failed", format!("\"{app}\" did not start."))),
        }
    }

    fn raise(&mut self, window: &Window) -> Result<()> {
        self.kwin()?.raise(&window.key)
    }

    fn watch(&mut self, window: &Window) {
        let pid = window.app.pid;
        if let Ok(atspi) = self.atspi() {
            let app = atspi
                .windows_of(pid)
                .into_iter()
                .next()
                .map(|(element, _, _)| element.app);
            atspi.watch(app);
        }
    }

    fn wait_event(&mut self, limit: Duration) -> bool {
        match &self.atspi {
            Some(atspi) => atspi.wait(limit),
            None => {
                std::thread::sleep(limit);
                false
            }
        }
    }

    fn release(&mut self) {
        if let Some(portal) = &mut self.portal {
            portal.release();
        }
        if let Some(atspi) = &mut self.atspi {
            atspi.release();
        }
        if let Some(kwin) = &mut self.kwin {
            kwin.release();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(role: &str, x: f64, abilities: &[Ability]) -> RawNode<Element> {
        RawNode {
            handle: Element {
                app: ":1.1".to_owned(),
                path: format!("/{role}"),
            },
            role: role.to_owned(),
            name: String::new(),
            value: None,
            secure: false,
            states: States::default(),
            abilities: abilities.to_vec(),
            rect: Some(Rect {
                x,
                y: 0.0,
                width: 10.0,
                height: 10.0,
            }),
            children: Vec::new(),
        }
    }

    #[test]
    fn takes_the_window_whose_whole_title_fits() {
        assert_eq!(named(&["Setup", "Setup 1"], "Setup 1"), Some(1));
        assert_eq!(named(&["Setup", "Notes"], "Notes \u{2014} Editor"), Some(1));
        assert_eq!(named(&["", "Notes"], "Mail"), None);
        assert_eq!(named(&["Other"], "Mail"), Some(0));
    }

    #[test]
    fn a_position_presses_the_button_drawn_there_but_not_a_field() {
        let mut root = node("window", 0.0, &[]);
        root.rect = Some(Rect {
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 10.0,
        });
        root.children = vec![
            node("button", 0.0, &[Ability::Press]),
            node("field", 20.0, &[Ability::Press, Ability::Set]),
        ];
        let at = |x| pressable_at(&root, Point { x, y: 5.0 }).map(|node| node.role.as_str());
        assert_eq!(at(5.0), Some("button"));
        assert_eq!(at(25.0), None);
        assert_eq!(at(50.0), None);
    }

    #[test]
    fn menu_labels_match_without_shortcuts_marks() {
        assert!(same_label("Save &As…", "save as"));
        assert!(same_label("_Open...", "Open"));
        assert!(!same_label("Save", "Save As"));
    }
}
