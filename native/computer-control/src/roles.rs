//! One short role vocabulary for both systems. An unlisted role is structure.

#[cfg(any(test, target_os = "macos"))]
pub fn macos(role: &str, subrole: &str) -> &'static str {
    match subrole {
        "AXSecureTextField" | "AXSearchField" => return "field",
        "AXSwitch" => return "switch",
        "AXTabButton" => return "tab",
        "AXDialog" | "AXSystemDialog" => return "dialog",
        _ => {}
    }
    match role {
        "AXWindow" => "window",
        "AXSheet" => "dialog",
        "AXButton" | "AXDisclosureTriangle" => "button",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => "radio",
        "AXLink" => "link",
        "AXTextField" | "AXTextArea" => "field",
        "AXStaticText" => "text",
        "AXHeading" => "heading",
        "AXImage" => "image",
        "AXComboBox" | "AXPopUpButton" | "AXMenuButton" => "choice",
        "AXSlider" | "AXIncrementor" | "AXStepper" => "slider",
        "AXProgressIndicator" | "AXBusyIndicator" => "progress",
        "AXMenu" | "AXMenuBar" => "menu",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXToolbar" => "toolbar",
        "AXTabGroup" => "tabs",
        "AXTable" | "AXGrid" => "table",
        "AXOutline" => "outline",
        "AXList" => "list",
        "AXRow" => "row",
        "AXCell" => "cell",
        "AXScrollArea" => "scroll",
        "AXWebArea" => "page",
        "AXUnknown" => "unknown",
        _ => "group",
    }
}

/// `name` as AT-SPI's GetRoleName gives it.
#[cfg(any(test, target_os = "linux"))]
pub fn linux(name: &str) -> &'static str {
    match name {
        "frame" | "window" => "window",
        "dialog" | "alert" | "file chooser" | "color chooser" => "dialog",
        "push button" | "button" | "toggle button" | "push button menu" => "button",
        "check box" => "checkbox",
        "switch" => "switch",
        "radio button" => "radio",
        "link" => "link",
        "text" | "entry" | "password text" | "editbar" | "document text" | "terminal" => "field",
        "label" | "static" | "paragraph" | "caption" => "text",
        "heading" => "heading",
        "image" | "icon" => "image",
        "combo box" => "choice",
        "slider" | "spin button" | "dial" => "slider",
        "progress bar" | "level bar" => "progress",
        "menu bar" | "popup menu" => "menu",
        "menu" | "menu item" | "check menu item" | "radio menu item" => "menuitem",
        "tool bar" => "toolbar",
        "page tab list" => "tabs",
        "page tab" => "tab",
        "table" | "tree table" => "table",
        "tree" => "outline",
        "list" | "list box" => "list",
        "list item" | "tree item" | "table row" => "row",
        "table cell" => "cell",
        "scroll pane" | "viewport" => "scroll",
        "document web" | "document frame" => "page",
        "unknown" => "unknown",
        _ => "group",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_systems_share_a_vocabulary() {
        assert_eq!(macos("AXTextField", "AXSecureTextField"), "field");
        assert_eq!(macos("AXCheckBox", "AXSwitch"), "switch");
        assert_eq!(macos("AXCheckBox", ""), linux("check box"));
        assert_eq!(macos("AXButton", ""), linux("push button"));
        assert_eq!(macos("AXSplitGroup", ""), linux("filler"));
    }
}
