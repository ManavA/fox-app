//! Turns a system accessibility tree into a few short lines with stable ids.
use crate::model::{Ability, RawNode, Rect};
use std::collections::HashMap;
use std::hash::Hash;

pub const MAX_LINES: usize = 400;
const BRIEF_LINES: usize = 120;
const MAX_NAME: usize = 120;
const MAX_VALUE: usize = 200;
/// Containers that say nothing by themselves; their children move up a level.
const STRUCTURE: &[&str] = &["group", "scroll", "cell", "unknown"];
/// Text inside these only repeats the control's own label.
const LABELLED: &[&str] = &[
    "button", "link", "tab", "menuitem", "checkbox", "radio", "switch", "heading",
];
const PASSIVE: &[&str] = &["text", "image", "heading"];

/// An id keeps naming the same element for the whole session and is never reused.
#[derive(Debug)]
pub struct Ids<H> {
    prefix: char,
    by_handle: HashMap<H, usize>,
    next: usize,
}

impl<H: Eq + Hash + Clone> Ids<H> {
    pub fn new(prefix: char) -> Self {
        Self {
            prefix,
            by_handle: HashMap::new(),
            next: 1,
        }
    }

    pub fn id(&mut self, handle: &H) -> String {
        let number = *self.by_handle.entry(handle.clone()).or_insert_with(|| {
            self.next += 1;
            self.next - 1
        });
        format!("{}{number}", self.prefix)
    }

    pub fn known(&self, handle: &H) -> Option<String> {
        let number = self.by_handle.get(handle)?;
        Some(format!("{}{number}", self.prefix))
    }

    /// Drops every element. Their numbers stay used.
    pub fn forget(&mut self) {
        self.by_handle.clear();
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub id: String,
    pub depth: usize,
    pub text: String,
    pub actionable: bool,
}

#[derive(Debug, Clone)]
pub struct Element<H> {
    pub handle: H,
    pub role: String,
    pub name: String,
    pub secure: bool,
    pub disabled: bool,
    pub abilities: Vec<Ability>,
    pub rect: Option<Rect>,
}

#[derive(Debug, Clone)]
pub struct Compact<H> {
    pub lines: Vec<Line>,
    pub elements: HashMap<String, Element<H>>,
    pub off_screen: usize,
    pub truncated: bool,
    /// Much of the window is drawn without telling anyone what it shows.
    pub poor: bool,
}

impl<H> Compact<H> {
    pub fn text(&self) -> String {
        let mut out: Vec<String> = self.lines.iter().map(render).collect();
        if self.off_screen > 0 {
            out.push(format!(
                "({} more elements are scrolled out of view. Pass find to search them.)",
                self.off_screen
            ));
        }
        if self.truncated {
            out.push(format!(
                "(Cut at {} lines. Look with find, or inside with an element id, to read the rest.)",
                self.lines.len()
            ));
        }
        out.join("\n")
    }
}

pub fn render(line: &Line) -> String {
    let indent = "  ".repeat(line.depth);
    if line.actionable {
        format!("{indent}{} {}", line.id, line.text)
    } else {
        format!("{indent}{}", line.text)
    }
}

pub fn clip(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    flat.chars().take(max).collect::<String>() + "…"
}

fn quoted(text: &str, max: usize) -> String {
    format!("\"{}\"", clip(text, max).replace('"', "'"))
}

/// The label of an unnamed control is the text drawn inside it.
fn label<H>(node: &RawNode<H>) -> String {
    if !node.name.trim().is_empty() || !LABELLED.contains(&node.role.as_str()) {
        return node.name.trim().to_owned();
    }
    let mut words = Vec::new();
    collect_text(node, &mut words);
    words.join(" ")
}

fn collect_text<H>(node: &RawNode<H>, words: &mut Vec<String>) {
    for child in &node.children {
        if child.secure {
            continue;
        }
        if child.role == "text" || child.role == "image" {
            let text = spoken(child);
            if !text.is_empty() {
                words.push(text);
            }
        }
        collect_text(child, words);
    }
}

fn spoken<H>(node: &RawNode<H>) -> String {
    let name = node.name.trim();
    if name.is_empty() && !node.secure {
        node.value.as_deref().unwrap_or_default().trim().to_owned()
    } else {
        name.to_owned()
    }
}

fn describe<H>(node: &RawNode<H>, name: &str, max_value: usize) -> String {
    let mut out = if node.secure {
        "password field".to_owned()
    } else {
        node.role.clone()
    };
    if !name.is_empty() {
        out += &format!(" {}", quoted(name, MAX_NAME));
    }
    if node.secure {
        out += " (value hidden)";
    } else if let Some(value) = &node.value
        && node.role != "text"
        && !(value.trim().is_empty() || value.trim() == name)
    {
        out += &format!(" = {}", quoted(value, max_value));
    }
    let states = &node.states;
    let mut notes = Vec::new();
    if let Some(checked) = states.checked {
        notes.push(if checked { "on" } else { "off" });
    }
    if let Some(expanded) = states.expanded {
        notes.push(if expanded { "open" } else { "closed" });
    }
    for (set, note) in [
        (states.disabled, "disabled"),
        (states.selected, "selected"),
        (states.focused, "focused"),
    ] {
        if set {
            notes.push(note);
        }
    }
    if !notes.is_empty() {
        out += &format!(" ({})", notes.join(", "));
    }
    out
}

pub fn element<H: Clone>(node: &RawNode<H>) -> Element<H> {
    Element {
        handle: node.handle.clone(),
        role: node.role.clone(),
        name: name(node),
        secure: node.secure,
        disabled: node.states.disabled,
        abilities: node.abilities.clone(),
        rect: node.rect,
    }
}

/// The texts of a row, one for each cell that has any.
#[cfg_attr(not(any(target_os = "macos", feature = "rehearse")), allow(dead_code))]
pub fn cells<H>(node: &RawNode<H>, out: &mut Vec<String>) {
    for child in &node.children {
        if child.secure {
            continue;
        }
        let text = [spoken(child), child.value.clone().unwrap_or_default()]
            .into_iter()
            .find(|text| !text.trim().is_empty());
        match text {
            Some(text) if matches!(child.role.as_str(), "text" | "field" | "cell" | "link") => {
                out.push(text.trim().to_owned());
            }
            _ => cells(child, out),
        }
    }
}

pub fn name<H>(node: &RawNode<H>) -> String {
    if node.role == "text" {
        spoken(node)
    } else {
        label(node)
    }
}

struct Walk<'a, H> {
    ids: &'a mut Ids<H>,
    view: Option<Rect>,
    max_value: usize,
    max_lines: usize,
    out: Compact<H>,
}

impl<H: Eq + Hash + Clone> Walk<'_, H> {
    fn visit(&mut self, node: &RawNode<H>, depth: usize) {
        // The rows that come and go already show the scroll position.
        if node.role == "scrollbar" {
            return;
        }
        let empty = node
            .rect
            .is_some_and(|rect| rect.width <= 0.0 || rect.height <= 0.0);
        if empty && node.children.is_empty() {
            return;
        }
        let name = name(node);
        let hidden = match (self.view, node.rect) {
            (Some(view), Some(rect)) => !empty && view.intersect(&rect).is_none(),
            _ => false,
        };
        let passive = PASSIVE.contains(&node.role.as_str());
        let silent = name.is_empty()
            && node.value.is_none()
            && (passive || STRUCTURE.contains(&node.role.as_str()))
            && !node.secure
            && !node.states.focused;
        if silent {
            for child in &node.children {
                self.visit(child, depth);
            }
            return;
        }
        if hidden {
            self.out.off_screen += count(node);
            return;
        }
        if self.out.lines.len() >= self.max_lines {
            self.out.truncated = true;
            return;
        }
        let id = self.ids.id(&node.handle);
        self.out.lines.push(Line {
            id: id.clone(),
            depth,
            text: describe(node, &name, self.max_value),
            actionable: !passive || !node.abilities.is_empty(),
        });
        self.out.elements.insert(id, element(node));
        if node.secure {
            return;
        }
        let labelled = LABELLED.contains(&node.role.as_str());
        for child in &node.children {
            let repeats = child.children.is_empty()
                && child.abilities.is_empty()
                && matches!(child.role.as_str(), "text" | "image")
                && (labelled || spoken(child) == name);
            if !repeats {
                self.visit(child, depth + 1);
            }
        }
    }
}

fn count<H>(node: &RawNode<H>) -> usize {
    1 + node.children.iter().map(count).sum::<usize>()
}

fn walk<H: Eq + Hash + Clone>(
    nodes: &[&RawNode<H>],
    view: Option<Rect>,
    max_value: usize,
    max_lines: usize,
    ids: &mut Ids<H>,
) -> Compact<H> {
    let mut walk = Walk {
        ids,
        view,
        max_value,
        max_lines,
        out: Compact {
            lines: Vec::new(),
            elements: HashMap::new(),
            off_screen: 0,
            truncated: false,
            poor: false,
        },
    };
    for node in nodes {
        walk.visit(node, 0);
    }
    walk.out
}

/// The visible part of a window.
pub fn compact<H: Eq + Hash + Clone>(
    root: &RawNode<H>,
    view: Rect,
    ids: &mut Ids<H>,
) -> Compact<H> {
    Compact {
        poor: is_poor(root, view),
        ..walk(&[root], Some(view), MAX_VALUE, MAX_LINES, ids)
    }
}

/// The start of a window, for an answer that nobody asked to be complete.
pub fn brief<H: Eq + Hash + Clone>(root: &RawNode<H>, view: Rect, ids: &mut Ids<H>) -> Compact<H> {
    Compact {
        poor: is_poor(root, view),
        ..walk(&[root], Some(view), MAX_VALUE, BRIEF_LINES, ids)
    }
}

/// Games, remote desktops, Flutter apps and walls of tiles leave large areas unnamed.
pub fn is_poor<H>(root: &RawNode<H>, view: Rect) -> bool {
    mute_area(root, view) * 4.0 >= view.width * view.height
}

fn mute_area<H>(node: &RawNode<H>, view: Rect) -> f64 {
    if !node.children.is_empty() {
        return node
            .children
            .iter()
            .map(|child| mute_area(child, view))
            .sum();
    }
    let role = node.role.as_str();
    let mute = STRUCTURE.contains(&role) || ["image", "page", "window", "dialog"].contains(&role);
    let named = !node.name.trim().is_empty() && role != "window" && role != "dialog";
    if !mute || named || node.value.is_some() || node.secure {
        return 0.0;
    }
    node.rect
        .and_then(|rect| view.intersect(&rect))
        .map_or(0.0, |rect| rect.width * rect.height)
}

/// Every element of a window, for finding one by name.
pub fn all<H: Eq + Hash + Clone>(root: &RawNode<H>, ids: &mut Ids<H>) -> Compact<H> {
    walk(&[root], None, MAX_VALUE, usize::MAX, ids)
}

/// Everything under one element, scrolled out of view or not, with long values.
pub fn inside<H: Eq + Hash + Clone>(
    root: &RawNode<H>,
    handle: &H,
    ids: &mut Ids<H>,
) -> Option<Compact<H>> {
    find_node(root, handle).map(|node| walk(&[node], None, 4_000, MAX_LINES, ids))
}

fn find_node<'a, H: Eq>(node: &'a RawNode<H>, handle: &H) -> Option<&'a RawNode<H>> {
    if node.handle == *handle {
        return Some(node);
    }
    node.children
        .iter()
        .find_map(|child| find_node(child, handle))
}

/// The smallest elements whose label or value holds `query`, wherever they are in the window.
pub fn search<H: Eq + Hash + Clone>(
    root: &RawNode<H>,
    query: &str,
    ids: &mut Ids<H>,
) -> Compact<H> {
    let query = query.to_lowercase();
    let mut found = Vec::new();
    matches(root, &query, &mut found);
    walk(&found, None, MAX_VALUE, MAX_LINES, ids)
}

fn matches<'a, H>(node: &'a RawNode<H>, query: &str, found: &mut Vec<&'a RawNode<H>>) -> bool {
    let before = found.len();
    // A control owns the text drawn inside it, and a password field's text is secret.
    if !node.secure && !LABELLED.contains(&node.role.as_str()) {
        for child in &node.children {
            matches(child, query, found);
        }
    }
    if found.len() > before {
        return true;
    }
    let hit = label(node).to_lowercase().contains(query)
        || (!node.secure
            && node
                .value
                .as_deref()
                .is_some_and(|value| value.to_lowercase().contains(query)));
    if hit {
        found.push(node);
    }
    hit
}

/// What changed between two reads of a window. `None` when nothing did.
pub fn diff(before: &[Line], after: &[Line]) -> Option<String> {
    let old: HashMap<&str, &Line> = before.iter().map(|line| (line.id.as_str(), line)).collect();
    let new: HashMap<&str, &Line> = after.iter().map(|line| (line.id.as_str(), line)).collect();
    let mut out = Vec::new();
    let mut kept = 0;
    for line in after {
        match old.get(line.id.as_str()) {
            None => out.push(format!("+ {}", render(line))),
            Some(previous) if previous.text != line.text => {
                kept += 1;
                out.push(format!("~ {}", render(line).trim_start()));
            }
            Some(_) => kept += 1,
        }
    }
    let gone: Vec<&Line> = before
        .iter()
        .filter(|line| !new.contains_key(line.id.as_str()))
        .collect();
    if !after.is_empty() && kept * 4 < after.len() && after.len() > 8 {
        let all = after.iter().map(render).collect::<Vec<_>>().join("\n");
        return Some(format!("The window shows new content:\n{all}"));
    }
    if gone.len() > 8 {
        out.push(format!("- {} elements are gone", gone.len()));
    } else {
        out.extend(
            gone.iter()
                .map(|line| format!("- {}", render(line).trim_start())),
        );
    }
    (!out.is_empty()).then(|| out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDITOR: &str = include_str!("../fixtures/editor.json");
    const VIEW: Rect = Rect {
        x: 0.0,
        y: 0.0,
        width: 800.0,
        height: 600.0,
    };

    fn editor() -> RawNode<String> {
        serde_json::from_str(EDITOR).unwrap()
    }

    #[test]
    fn keeps_controls_and_drops_structure_and_repeated_labels() {
        let mut ids = Ids::new('e');
        let compact = compact(&editor(), VIEW, &mut ids);
        assert_eq!(
            compact.text(),
            "e1 window \"Notes\"\n\
             \x20 e2 toolbar\n\
             \x20   e3 button \"New note\"\n\
             \x20   e4 button \"Share\" (disabled)\n\
             \x20 e5 field \"Title\" = \"Groceries\" (focused)\n\
             \x20 e6 password field \"Lock code\" (value hidden)\n\
             \x20 e7 checkbox \"Pin to top\" (off)\n\
             \x20 text \"3 items\"\n\
             (2 more elements are scrolled out of view. Pass find to search them.)"
        );
    }

    #[test]
    fn never_returns_a_password_even_when_the_system_reports_it() {
        let mut ids = Ids::new('e');
        let root = editor();
        let everything = [
            compact(&root, VIEW, &mut ids).text(),
            inside(&root, &root.handle, &mut ids).unwrap().text(),
            search(&root, "lock", &mut ids).text(),
        ]
        .join("\n");
        assert!(!everything.contains("4821"));
        assert_eq!(search(&root, "4821", &mut ids).text(), "");
    }

    #[test]
    fn an_id_survives_a_reread_and_is_not_reused_after_its_element_goes() {
        let mut ids = Ids::new('e');
        let mut root = editor();
        let first = compact(&root, VIEW, &mut ids);
        let share = root.children[0].children.remove(1);
        let second = compact(&root, VIEW, &mut ids);
        assert_eq!(second.elements["e5"].name, first.elements["e5"].name);
        let mut other = share;
        other.handle = "copy".into();
        root.children[0].children.push(other);
        let third = compact(&root, VIEW, &mut ids);
        assert!(!third.elements.contains_key("e4"));
        assert!(third.text().contains("e9 button \"Share\""));
        ids.forget();
        assert!(!compact(&root, VIEW, &mut ids).elements.contains_key("e1"));
    }

    #[test]
    fn search_reaches_what_is_scrolled_away() {
        let mut ids = Ids::new('e');
        assert_eq!(
            search(&editor(), "archive", &mut ids).text(),
            "e1 button \"Archive note\""
        );
    }

    #[test]
    fn a_diff_lists_only_changes() {
        let mut ids = Ids::new('e');
        let mut root = editor();
        let before = compact(&root, VIEW, &mut ids);
        assert_eq!(diff(&before.lines, &before.lines), None);
        root.children[1].value = Some("Groceries for Friday".into());
        root.children[3].states.checked = Some(true);
        root.children[0].children.remove(1);
        let after = compact(&root, VIEW, &mut ids);
        assert_eq!(
            diff(&before.lines, &after.lines).unwrap(),
            "~ e5 field \"Title\" = \"Groceries for Friday\" (focused)\n\
             ~ e7 checkbox \"Pin to top\" (on)\n\
             - e4 button \"Share\" (disabled)"
        );
    }

    #[test]
    fn a_new_page_is_returned_whole() {
        let line = |id: usize| Line {
            id: format!("e{id}"),
            depth: 0,
            text: format!("button \"{id}\""),
            actionable: true,
        };
        let before: Vec<Line> = (0..20).map(line).collect();
        let after: Vec<Line> = (19..40).map(line).collect();
        let text = diff(&before, &after).unwrap();
        assert!(text.starts_with("The window shows new content:\ne19 button"));
        assert!(!text.contains("gone"));
    }

    #[test]
    fn a_window_that_names_little_of_what_it_shows_is_poor() {
        let mut root = editor();
        assert!(!is_poor(&root, VIEW));
        let canvas = |name: &str, height: f64| RawNode {
            name: name.into(),
            role: "group".into(),
            rect: Some(Rect { height, ..VIEW }),
            children: Vec::new(),
            value: None,
            ..editor()
        };
        root.children.push(canvas("", 100.0));
        assert!(!is_poor(&root, VIEW));
        root.children.push(canvas("Map of Berlin", 600.0));
        assert!(!is_poor(&root, VIEW));
        root.children.push(canvas("", 600.0));
        assert!(is_poor(&root, VIEW));
        root.children.clear();
        assert!(is_poor(&root, VIEW));
    }

    #[test]
    fn a_large_window_is_cut_and_says_so() {
        let mut root = editor();
        let row = root.children[0].children[0].clone();
        root.children = (0..1_000)
            .map(|n| RawNode {
                handle: n.to_string(),
                ..row.clone()
            })
            .collect();
        let compact = compact(&root, VIEW, &mut Ids::new('e'));
        assert_eq!(compact.lines.len(), MAX_LINES);
        assert!(compact.text().contains("Cut at 400 lines"));
    }
}
