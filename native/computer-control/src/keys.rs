use crate::model::{Result, fail};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Modifiers {
    pub command: bool,
    pub control: bool,
    pub alt: bool,
    pub shift: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Char(char),
    Function(u8),
    Enter,
    Tab,
    Space,
    Backspace,
    Delete,
    Escape,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chord {
    pub modifiers: Modifiers,
    pub key: Key,
}

fn modifier(modifiers: &mut Modifiers, name: &str) -> bool {
    match name {
        // The key shortcuts use on this system.
        "mod" if cfg!(target_os = "macos") => modifiers.command = true,
        "mod" => modifiers.control = true,
        "cmd" | "command" | "meta" | "super" | "win" => modifiers.command = true,
        "ctrl" | "control" => modifiers.control = true,
        "alt" | "option" | "opt" => modifiers.alt = true,
        "shift" => modifiers.shift = true,
        _ => return false,
    }
    true
}

pub fn parse_modifiers(names: &[String]) -> Result<Modifiers> {
    let mut modifiers = Modifiers::default();
    for name in names {
        if !modifier(&mut modifiers, &name.to_lowercase()) {
            return Err(fail(
                "invalid",
                format!("\"{name}\" is not a modifier key."),
            ));
        }
    }
    Ok(modifiers)
}

/// Reads "cmd+shift+s", "enter" or "ctrl++".
pub fn parse(text: &str) -> Result<Chord> {
    let unknown = || {
        fail(
            "invalid",
            format!("\"{text}\" is not a key. Write it like \"mod+s\", \"enter\" or \"f5\"."),
        )
    };
    let text = text.trim();
    let (prefix, last) = match text.strip_suffix('+') {
        Some(rest) => (rest.trim_end_matches('+'), "+"),
        None => text.rsplit_once('+').unwrap_or(("", text)),
    };
    let mut modifiers = Modifiers::default();
    for name in prefix.split('+').filter(|name| !name.is_empty()) {
        if !modifier(&mut modifiers, &name.trim().to_lowercase()) {
            return Err(unknown());
        }
    }
    let mut chars = last.chars();
    let key = match (chars.next(), chars.next()) {
        (Some(' '), None) => Key::Space,
        (Some(one), None) => {
            if one.is_uppercase() {
                modifiers.shift = true;
            }
            Key::Char(one.to_lowercase().next().unwrap_or(one))
        }
        _ => match last.trim().to_lowercase().as_str() {
            "enter" | "return" => Key::Enter,
            "tab" => Key::Tab,
            "space" => Key::Space,
            "backspace" => Key::Backspace,
            "delete" | "del" => Key::Delete,
            "escape" | "esc" => Key::Escape,
            "up" | "arrowup" => Key::Up,
            "down" | "arrowdown" => Key::Down,
            "left" | "arrowleft" => Key::Left,
            "right" | "arrowright" => Key::Right,
            "home" => Key::Home,
            "end" => Key::End,
            "pageup" | "page_up" => Key::PageUp,
            "pagedown" | "page_down" => Key::PageDown,
            name => match name.strip_prefix('f').and_then(|n| n.parse().ok()) {
                Some(number @ 1..=20) => Key::Function(number),
                _ => return Err(unknown()),
            },
        },
    };
    Ok(Chord { modifiers, key })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_chords() {
        let chord = parse("cmd+Shift+s").unwrap();
        assert!(chord.modifiers.command && chord.modifiers.shift && !chord.modifiers.alt);
        assert_eq!(chord.key, Key::Char('s'));
        assert_eq!(parse("Return").unwrap().key, Key::Enter);
        assert_eq!(parse("f12").unwrap().key, Key::Function(12));
        assert_eq!(parse("ctrl++").unwrap().key, Key::Char('+'));
        assert_eq!(parse("+").unwrap().key, Key::Char('+'));
        assert!(parse("ctrl++").unwrap().modifiers.control);
        assert!(parse("A").unwrap().modifiers.shift);
        assert_eq!(parse("é").unwrap().key, Key::Char('é'));
    }

    #[test]
    fn rejects_unknown_keys() {
        for text in ["", "hyper+s", "cmd+save", "f99"] {
            assert_eq!(parse(text).unwrap_err().code, "invalid", "{text}");
        }
    }
}
