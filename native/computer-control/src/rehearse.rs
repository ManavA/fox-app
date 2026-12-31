//! Plays a person's clicks into the recorder on Linux, against the real controls of a test app.
use crate::backend::Backend;
use crate::model::{RawNode, Result, Window, fail};
use crate::protocol::Request;
use crate::recorder::{Control, Place, Raw, Recorder, Row, Seen, Source, names_a_place};
use crate::refuse::Own;
use crate::session::Session;
use crate::tree;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Input {
    app: String,
    window: String,
    /// The element that is pressed, or that has the keyboard.
    on: String,
    to: Option<String>,
    key: Option<String>,
    text: Option<String>,
    copied: Option<String>,
    count: Option<u32>,
}

pub struct Played<H> {
    shown: Option<(Window, RawNode<H>)>,
    focus: Option<H>,
    copied: Option<String>,
}

fn chain<'a, H: PartialEq>(
    node: &'a RawNode<H>,
    wanted: &H,
    out: &mut Vec<&'a RawNode<H>>,
) -> bool {
    if node.handle == *wanted || node.children.iter().any(|child| chain(child, wanted, out)) {
        out.push(node);
        return true;
    }
    false
}

impl<H: PartialEq + Clone> Source for Played<H> {
    type Handle = H;
    type Spot = H;

    fn start(&mut self) -> Result<()> {
        Ok(())
    }
    fn stop(&mut self) {}

    fn at(&mut self, spot: &H) -> Option<Seen<H>> {
        let (window, root) = self.shown.as_ref()?;
        let mut all = Vec::new();
        chain(root, spot, &mut all);
        let node = *all.first()?;
        let row = all.iter().position(|node| node.role == "row");
        let place = |node: &RawNode<H>| Place {
            role: node.role.clone(),
            name: tree::name(node),
        };
        let nth = all.get(1).map_or(0, |parent| {
            let before = parent.children.iter();
            before
                .take_while(|child| child.handle != node.handle)
                .filter(|child| child.role == node.role)
                .count()
        });
        Some(Seen {
            handle: node.handle.clone(),
            app: window.app.clone(),
            window: window.title.clone(),
            control: Control {
                role: node.role.clone(),
                name: tree::name(node),
                path: all[1..]
                    .iter()
                    .rev()
                    .map(|node| place(node))
                    .filter(|place| names_a_place(&place.role, &place.name))
                    .collect(),
                nth,
                row: row.map(|at| {
                    let mut cells = Vec::new();
                    tree::cells(all[at], &mut cells);
                    let table = all.get(at + 1);
                    let rows = table.into_iter().flat_map(|table| &table.children);
                    Row {
                        table: table.map_or_else(String::new, |table| tree::name(table)),
                        index: rows
                            .take_while(|child| child.handle != all[at].handle)
                            .filter(|child| child.role == "row")
                            .count(),
                        cells,
                    }
                }),
            },
            secure: node.secure,
            multiline: false,
            checked: node.states.checked,
            menu: None,
        })
    }

    fn focused(&mut self) -> Option<Seen<H>> {
        self.at(&self.focus.clone()?)
    }
    fn value(&mut self, handle: &H) -> Option<String> {
        let mut all = Vec::new();
        chain(&self.shown.as_ref()?.1, handle, &mut all);
        let node = all.first()?;
        node.value.clone().or_else(|| Some(tree::name(node)))
    }
    fn secure_input(&mut self) -> bool {
        false
    }
    fn clipboard(&mut self) -> Option<String> {
        self.copied.clone()
    }
    fn is_drag(&self, from: &H, to: &H) -> bool {
        from != to
    }
}

pub fn recorder<B: Backend>(_: &Session<B>) -> Recorder<Played<B::Handle>> {
    let source = Played {
        shown: None,
        focus: None,
        copied: None,
    };
    Recorder::new(source, Own::default())
}

pub fn play<B: Backend>(
    session: &mut Session<B>,
    recorder: &mut Recorder<Played<B::Handle>>,
    request: &Request,
) -> Result<Value> {
    let input: Input = serde_json::from_value(request.params.clone())
        .map_err(|error| fail("invalid", error.to_string()))?;
    recorder.source.shown = Some(session.snapshot(&input.app, &input.window)?);
    let on = session.handle(&input.on)?;
    let to = input.to.as_deref().map(|to| session.handle(to));
    // The value that a person has typed by now.
    recorder.tick();
    let copies = input.copied.is_some();
    recorder.source.copied = input.copied;
    recorder.source.focus = Some(on.clone());
    if input.key.is_some() || input.text.is_some() {
        recorder.on(Raw::Key {
            keys: input.key.unwrap_or_default(),
            text: input.text,
        });
        if copies {
            recorder.copied(true);
        }
    } else {
        recorder.on(Raw::Down {
            at: on.clone(),
            right: false,
            count: input.count.unwrap_or(1),
        });
        recorder.on(Raw::Up {
            at: to.transpose()?.unwrap_or(on),
        });
    }
    Ok(json!({}))
}
