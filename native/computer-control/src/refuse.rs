//! What an agent may never act on: Fox itself and the dialogs that grant access.
use crate::model::{App, Result, fail};

/// Fox and T3 Code builds. A second install could approve what this one asks for.
const FOX: &[&str] = &[
    "com.foxapp.desktop",
    "fox-desktop",
    "com.t3tools.t3code",
    "com.t3tools.t3code.nightly",
    "com.t3tools.t3code.dev",
    "t3code",
    "t3code-nightly",
];

/// Development and test copies have an id of their own.
const FOX_VARIANT: &str = "com.foxapp.desktop.";

/// Compared without case against an app's id, its last dotted part and its name.
const ACCESS_DIALOGS: &[&str] = &[
    // macOS. System Settings holds the Privacy & Security switches, and its panes
    // have translated titles, so the whole app is off limits.
    "com.apple.systempreferences",
    "system settings",
    "system preferences",
    "com.apple.securityagent",
    "com.apple.authorizationhost",
    "com.apple.usernotificationcenter",
    "com.apple.coreservices.uiagent",
    "com.apple.accessibility.universalaccessauthwarn",
    "com.apple.localauthentication.uiagent",
    "com.apple.loginwindow",
    "com.apple.passwords",
    "com.apple.keychainaccess",
    "keychain access",
    // Linux
    "kscreenlocker_greet",
    "ksecretd",
    "ksecretprompter",
    "gcr-prompter",
    "systemsettings",
    "gnome-control-center",
    "org.gnome.settings",
    "org.gnome.seahorse.application",
];

/// Families whose members differ by desktop and version. The portal back ends' windows
/// carry the D-Bus name, such as `org.freedesktop.impl.portal.desktop.kde`.
const ACCESS_FAMILIES: &[&str] = &[
    "org.freedesktop.impl.portal.",
    "xdg-desktop-portal",
    "kwallet",
    "pinentry",
    "kcmshell",
];
const ACCESS_WORDS: &[&str] = &["polkit", "policykit", "askpass"];

/// Compared like `ACCESS_DIALOGS`.
const TERMINALS: &[&str] = &[
    "alacritty",
    "blackbox",
    "com.apple.terminal",
    "contour",
    "cosmic-term",
    "cosmicterm",
    "deepin-terminal",
    "foot",
    "footclient",
    "ghostty",
    "gnome-terminal",
    "gnome-terminal-server",
    "guake",
    "hyper",
    "iterm",
    "iterm2",
    "kgx",
    "kitty",
    "konsole",
    "lxterminal",
    "mate-terminal",
    "org.gnome.console",
    "org.gnome.terminal",
    "ptyxis",
    "qterminal",
    "rio",
    "rxvt",
    "tabby",
    "terminal",
    "terminator",
    "tilix",
    "urxvt",
    "uxterm",
    "warp",
    "warp-stable",
    "waveterm",
    "wezterm",
    "wezterm-gui",
    "xfce4-terminal",
    "xterm",
    "yakuake",
];

/// The processes of the Fox that started this helper.
#[derive(Debug, Clone, Default)]
pub struct Own {
    pub pids: Vec<i32>,
    /// The person turned on Super agent mode, so only Fox itself is off limits.
    pub no_limits: bool,
}

fn any_name(app: &App, test: impl Fn(&str) -> bool) -> bool {
    [app.id.as_str(), app.name.as_str()].iter().any(|value| {
        let value = value.trim().trim_end_matches('/').to_lowercase();
        let value = value.trim_end_matches(".desktop").trim_end_matches(".app");
        test(value) || value.rsplit(['.', '/']).next().is_some_and(&test)
    })
}

pub fn is_access_dialog(app: &App) -> bool {
    any_name(app, |name| {
        ACCESS_DIALOGS.contains(&name)
            || ACCESS_FAMILIES.iter().any(|start| name.starts_with(start))
            || ACCESS_WORDS.iter().any(|word| name.contains(word))
    })
}

pub fn is_own(app: &App, own: &Own) -> bool {
    let id = app.id.to_ascii_lowercase();
    own.pids.contains(&app.pid) || FOX.contains(&id.as_str()) || id.starts_with(FOX_VARIANT)
}

/// Apps whose windows show another computer. Fox cannot see which dialog is open over there.
const REMOTE: &[&str] = &[
    "anydesk",
    "com.apple.screensharing",
    "com.carriez.rustdesk",
    "com.microsoft.rdc.macos",
    "com.moonlight-stream.moonlight",
    "com.p5sys.jump.mac.viewer",
    "com.parallels.desktop.console",
    "com.teamviewer.teamviewer",
    "com.utmapp.utm",
    "com.vmware.fusion",
    "gnome-boxes",
    "krdc",
    "moonlight",
    "org.gnome.connections",
    "org.remmina.remmina",
    "parallels desktop",
    "realvnc",
    "remmina",
    "rustdesk",
    "screen sharing",
    "teamviewer",
    "virt-manager",
    "virt-viewer",
    "virtualbox",
    "virtualboxvm",
    "vmware",
    "vnc viewer",
    "vncviewer",
    "windows app",
    "xfreerdp",
];

pub fn is_remote(app: &App) -> bool {
    any_name(app, |name| REMOTE.contains(&name))
}

/// Whether an agent may read or picture this app.
pub fn check(app: &App, own: &Own) -> Result<()> {
    if is_own(app, own) {
        return Err(fail(
            "refused",
            "Fox does not let an agent control Fox's own windows. Ask the user to do this step.",
        ));
    }
    if !own.no_limits && is_access_dialog(app) {
        return Err(fail(
            "refused",
            format!(
                "\"{}\" can grant access or ask for a password. Only the user may answer it. Ask them to do this step.",
                app.name
            ),
        ));
    }
    Ok(())
}

/// Whether an agent may act on this app.
pub fn check_act(app: &App, own: &Own) -> Result<()> {
    check(app, own)?;
    // A terminal may hold another agent's approval prompt.
    if !own.no_limits && any_name(app, |name| TERMINALS.contains(&name)) {
        return Err(fail(
            "refused",
            format!(
                "\"{}\" is a terminal. You can look at it but not act in it. Run commands with your own shell.",
                app.name
            ),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(pid: i32, id: &str, name: &str) -> App {
        App {
            pid,
            id: id.into(),
            name: name.into(),
            active: true,
        }
    }

    #[test]
    fn refuses_fox_by_process_and_by_id() {
        let own = Own {
            pids: vec![40],
            ..Own::default()
        };
        assert_eq!(
            check(&app(40, "x", "Fox"), &own).unwrap_err().code,
            "refused"
        );
        assert!(check(&app(41, "com.foxapp.Desktop", "Fox"), &own).is_err());
        assert!(check(&app(41, "com.foxapp.desktop.dev", "Fox 2"), &own).is_err());
        assert!(check(&app(41, "org.kde.kcalc", "KCalc"), &own).is_ok());
    }

    #[test]
    fn refuses_dialogs_that_grant_access() {
        let own = Own::default();
        for (id, name) in [
            ("com.apple.SecurityAgent", "SecurityAgent"),
            ("com.apple.UserNotificationCenter", "UserNotificationCenter"),
            ("com.apple.systempreferences", "Systemeinstellungen"),
            ("System Settings", "System Settings"),
            ("/System/Applications/System Settings.app/", ""),
            // The names below are those of installed desktop files, D-Bus services and binaries.
            ("org.freedesktop.impl.portal.desktop.kde", "kde"),
            ("org.freedesktop.impl.portal.desktop.gtk", "gtk"),
            ("org.freedesktop.impl.portal.desktop.gnome", "gnome"),
            ("org.freedesktop.impl.portal.desktop.kwallet", "kwallet"),
            ("org.freedesktop.impl.portal.desktop.hyprland", "hyprland"),
            ("org.freedesktop.impl.portal.desktop.wlr", "wlr"),
            ("xdg-desktop-portal-gtk", "xdg-desktop-portal-gtk"),
            ("/usr/lib/xdg-desktop-portal-gnome", ""),
            (
                "org.kde.polkit-kde-authentication-agent-1",
                "polkit-kde-authentication-agent-1",
            ),
            ("polkit-gnome-authentication-agent-1", ""),
            ("lxpolkit", "lxpolkit"),
            ("lxqt-policykit-agent", ""),
            ("hyprpolkitagent", ""),
            ("org.kde.kwalletd", "kwalletd"),
            ("kwalletd6", "kwalletd6"),
            ("org.kde.ksecretd", "ksecretd"),
            ("ksecretprompter", ""),
            ("org.kde.ksshaskpass", "ksshaskpass"),
            ("gcr4-ssh-askpass", ""),
            ("org.gnupg.pinentry-qt", "pinentry-qt"),
            ("org.kde.systemsettings.desktop", "System Settings"),
        ] {
            assert_eq!(
                check(&app(1, id, name), &own).unwrap_err().code,
                "refused",
                "{id}"
            );
        }
    }

    #[test]
    fn allows_apps_with_similar_names() {
        let own = Own::default();
        for id in [
            "com.apple.finder",
            "org.kde.kate",
            "com.example.portal",
            "com.apple.TextEdit",
            "com.apple.Console",
        ] {
            assert!(check_act(&app(1, id, id), &own).is_ok(), "{id}");
        }
    }

    #[test]
    fn without_limits_only_fox_stays_off_limits() {
        let own = Own {
            pids: vec![40],
            no_limits: true,
        };
        for id in [
            "com.apple.systempreferences",
            "com.apple.SecurityAgent",
            "com.apple.keychainaccess",
            "polkit-kde-authentication-agent-1",
            "com.apple.Terminal",
        ] {
            assert!(check_act(&app(41, id, ""), &own).is_ok(), "{id}");
        }
        assert!(check(&app(40, "x", "Fox"), &own).is_err());
        assert!(check(&app(41, "com.foxapp.desktop", "Fox"), &own).is_err());
        assert!(check(&app(41, "com.t3tools.t3code", "T3 Code"), &own).is_err());
    }

    #[test]
    fn a_terminal_may_be_read_but_not_used() {
        let own = Own::default();
        for id in [
            "org.kde.konsole",
            "Alacritty",
            "org.gnome.Terminal",
            "com.apple.Terminal",
            "com.googlecode.iterm2",
            "/System/Applications/Utilities/Terminal.app",
        ] {
            assert!(check(&app(1, id, id), &own).is_ok(), "{id}");
            assert!(check_act(&app(1, id, id), &own).is_err(), "{id}");
        }
    }
}
