//! The card itself. Its words come from the desktop app, which knows the person's language.
use super::with;
use crate::card::flow::{Event, Flow, Line, Look};
use crate::card::place::Side;
use crate::card::{RowText, Setup, Text};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{
    AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSAccessibility, NSBackingStoreType, NSBezelStyle, NSButton, NSCellImagePosition, NSColor,
    NSCursor, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession,
    NSDraggingSource, NSEvent, NSFont, NSImage, NSImageView, NSLayoutAttribute, NSPanel,
    NSStackView, NSTextAlignment, NSTextField, NSUserInterfaceLayoutOrientation, NSView,
    NSWindowButton, NSWindowCollectionBehavior, NSWindowStyleMask, NSWindowTitleVisibility,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSArray, NSEdgeInsets, NSPoint, NSRect, NSString, NSURL};
use std::cell::Cell;

const WIDTH: f64 = 360.0;
const INSET: f64 = 16.0;
const ICON: f64 = 72.0;
const COMPACT_WIDTH: f64 = 380.0;
const COMPACT_ICON: f64 = 88.0;
const SYMBOL: f64 = 22.0;
const BUTTON: f64 = 88.0;
const SPACE: f64 = 10.0;
/// A smaller movement is a click with an unsteady hand.
const DRAG_STARTS: f64 = 4.0;
const LEVEL: isize = 3;
/// Above the darkness.
const DRAG_LEVEL: isize = 5;

define_class!(
    // SAFETY: NSObject has no subclassing requirements.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "FoxCardHandler"]
    pub struct Handler;

    unsafe impl NSObjectProtocol for Handler {}

    impl Handler {
        #[unsafe(method(tick:))]
        fn tick(&self, _: &AnyObject) {
            with(|card| card.tick());
        }

        #[unsafe(method(frame:))]
        fn frame(&self, _: &AnyObject) {
            with(|card| card.frame());
        }

        #[unsafe(method(grant:))]
        fn grant(&self, sender: &NSButton) {
            let index = sender.tag() as usize;
            with(|card| card.grant(index));
        }

        #[unsafe(method(page:))]
        fn page(&self, sender: &NSButton) {
            let index = sender.tag() as usize;
            with(|card| card.open_page(index));
        }

        #[unsafe(method(again:))]
        fn again(&self, _: &AnyObject) {
            with(|card| card.open_again());
        }

        #[unsafe(method(restart:))]
        fn restart(&self, _: &AnyObject) {
            super::end("restart", false);
        }

        #[unsafe(method(close:))]
        fn close(&self, _: &AnyObject) {
            super::end("end", false);
        }
    }
);

impl Handler {
    pub fn new(main: MainThreadMarker) -> Retained<Self> {
        // SAFETY: the initializer of NSObject.
        unsafe { msg_send![super(Self::alloc(main).set_ivars(())), init] }
    }
}

define_class!(
    // SAFETY: NSPanel has no subclassing requirements.
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "FoxCardPanel"]
    pub struct Panel;

    impl Panel {
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool {
            false
        }
    }
);

define_class!(
    // SAFETY: NSButton has no subclassing requirements.
    #[unsafe(super(NSButton))]
    #[thread_kind = MainThreadOnly]
    #[name = "FoxCardButton"]
    struct CardButton;

    impl CardButton {
        /// System Settings is the active app, and one click must be enough.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool {
            true
        }
    }
);

fn button(
    main: MainThreadMarker,
    title: &str,
    handler: &Handler,
    action: objc2::runtime::Sel,
    tag: usize,
) -> Retained<CardButton> {
    // SAFETY: the initializer of NSObject; the handler lives as long as the program.
    let button: Retained<CardButton> = unsafe {
        let this = CardButton::alloc(main).set_ivars(());
        msg_send![super(this), initWithFrame: CGRect::ZERO]
    };
    button.setTitle(&NSString::from_str(title));
    button.setBezelStyle(NSBezelStyle::Push);
    // SAFETY: the handler has a method for the action.
    unsafe {
        button.setTarget(Some(handler));
        button.setAction(Some(action));
    }
    button.setTag(tag as isize);
    button
}

pub struct DragIvars {
    file: Retained<NSURL>,
    pressed: Cell<Option<NSPoint>>,
}

define_class!(
    // SAFETY: NSImageView has no subclassing requirements.
    #[unsafe(super(NSImageView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DragIvars]
    #[name = "FoxCardIcon"]
    pub struct Icon;

    unsafe impl NSObjectProtocol for Icon {}

    impl Icon {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(mouseDownCanMoveWindow))]
        fn moves_window(&self) -> bool {
            false
        }

        #[unsafe(method(resetCursorRects))]
        fn reset_cursor_rects(&self) {
            self.addCursorRect_cursor(self.bounds(), &NSCursor::openHandCursor());
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            self.ivars().pressed.set(Some(event.locationInWindow()));
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, _: &NSEvent) {
            self.ivars().pressed.set(None);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let Some(start) = self.ivars().pressed.get() else {
                return;
            };
            let now = event.locationInWindow();
            if (now.x - start.x).hypot(now.y - start.y) < DRAG_STARTS {
                return;
            }
            self.ivars().pressed.set(None);
            let item = NSDraggingItem::initWithPasteboardWriter(
                NSDraggingItem::alloc(),
                ProtocolObject::from_ref(&*self.ivars().file),
            );
            let picture = self.image();
            // SAFETY: an item draws an NSImage.
            unsafe {
                item.setDraggingFrame_contents(
                    self.bounds(),
                    picture.as_deref().map(|image| image as &AnyObject),
                )
            };
            let session = self.beginDraggingSessionWithItems_event_source(
                &NSArray::from_retained_slice(&[item]),
                event,
                ProtocolObject::from_ref(self),
            );
            session.setAnimatesToStartingPositionsOnCancelOrFail(true);
        }
    }

    // SAFETY: the signatures are those of the protocol.
    unsafe impl NSDraggingSource for Icon {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operations(&self, _: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
            if context == NSDraggingContext::OutsideApplication {
                NSDragOperation::Copy | NSDragOperation::Generic
            } else {
                NSDragOperation::None
            }
        }

        #[unsafe(method(draggingSession:willBeginAtPoint:))]
        fn will_begin(&self, _: &NSDraggingSession, _: NSPoint) {
            with(|card| card.picked_up());
        }

        #[unsafe(method(draggingSession:movedToPoint:))]
        fn moved(&self, _: &NSDraggingSession, point: NSPoint) {
            with(|card| card.dragged(point));
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _: &NSDraggingSession, point: NSPoint, operation: NSDragOperation) {
            with(|card| card.dropped(point, operation != NSDragOperation::None));
        }
    }
);

fn label(main: MainThreadMarker, text: &str, size: f64, bold: bool) -> Retained<NSTextField> {
    let label = NSTextField::wrappingLabelWithString(&NSString::from_str(text), main);
    label.setSelectable(false);
    let font = if bold {
        NSFont::boldSystemFontOfSize(size)
    } else {
        NSFont::systemFontOfSize(size)
    };
    label.setFont(Some(&font));
    label
}

fn symbol(name: &str) -> Option<Retained<NSImage>> {
    NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None)
}

fn wide(view: &NSView, width: f64) {
    view.widthAnchor()
        .constraintEqualToConstant(width)
        .setActive(true);
}

fn stack(
    main: MainThreadMarker,
    views: &[&NSView],
    direction: NSUserInterfaceLayoutOrientation,
    alignment: NSLayoutAttribute,
    spacing: f64,
) -> Retained<NSStackView> {
    let stack = NSStackView::stackViewWithViews(&NSArray::from_slice(views), main);
    stack.setOrientation(direction);
    stack.setAlignment(alignment);
    stack.setSpacing(spacing);
    stack
}

struct RowView {
    grant: Retained<CardButton>,
    granted: Retained<NSTextField>,
    symbol: Retained<NSImageView>,
}

impl RowView {
    fn new(
        main: MainThreadMarker,
        handler: &Handler,
        text: &Text,
        row: &RowText,
        index: usize,
    ) -> (Self, Retained<NSStackView>) {
        let picture = NSImageView::new(main);
        picture.setImage(symbol(&row.symbol).as_deref());
        picture.setContentTintColor(Some(&NSColor::secondaryLabelColor()));
        wide(&picture, SYMBOL);

        let name = button(main, &row.name, handler, sel!(page:), index);
        name.setBordered(false);
        name.setAlignment(NSTextAlignment::Left);
        name.setFont(Some(&NSFont::boldSystemFontOfSize(13.0)));
        name.setImage(symbol("arrow.up.right").as_deref());
        name.setImagePosition(NSCellImagePosition::ImageTrailing);
        let purpose = label(main, &row.purpose, 11.0, false);
        purpose.setAlignment(NSTextAlignment::Left);
        purpose.setTextColor(Some(&NSColor::secondaryLabelColor()));
        let words = stack(
            main,
            &[&name, &purpose],
            NSUserInterfaceLayoutOrientation::Vertical,
            NSLayoutAttribute::Leading,
            1.0,
        );
        let room = WIDTH - INSET * 2.0 - SYMBOL - BUTTON - SPACE * 2.0;
        purpose.setPreferredMaxLayoutWidth(room);
        wide(&words, room);

        let grant = button(main, &text.grant, handler, sel!(grant:), index);
        let said = NSString::from_str(&format!("{}: {}", text.grant, row.name));
        grant.setAccessibilityLabel(Some(&said));
        wide(&grant, BUTTON);
        let granted = label(main, &format!("✓ {}", text.granted), 12.0, true);
        granted.setTextColor(Some(&NSColor::systemGreenColor()));
        granted.setAlignment(NSTextAlignment::Center);
        wide(&granted, BUTTON);

        let line = stack(
            main,
            &[&picture, &words, &grant, &granted],
            NSUserInterfaceLayoutOrientation::Horizontal,
            NSLayoutAttribute::CenterY,
            SPACE,
        );
        (
            Self {
                grant,
                granted,
                symbol: picture,
            },
            line,
        )
    }
}

pub struct View {
    pub panel: Retained<Panel>,
    pub icon: Retained<Icon>,
    content: Retained<NSStackView>,
    line: Retained<NSStackView>,
    arrow: Retained<NSImageView>,
    words: Retained<NSTextField>,
    rows: Vec<RowView>,
    restart: Retained<CardButton>,
    /// The line and its hint in the compact card.
    compact: Option<(Retained<NSTextField>, Retained<NSTextField>)>,
    path: Retained<NSTextField>,
    again: Retained<CardButton>,
    width: f64,
}

impl View {
    pub fn new(main: MainThreadMarker, handler: &Handler, setup: &Setup, image: &NSImage) -> Self {
        let (width, side) = if setup.compact {
            (COMPACT_WIDTH, COMPACT_ICON)
        } else {
            (WIDTH, ICON)
        };
        let panel: Retained<Panel> = {
            let this = Panel::alloc(main).set_ivars(());
            let style = NSWindowStyleMask::Titled
                | NSWindowStyleMask::Closable
                | NSWindowStyleMask::FullSizeContentView
                | NSWindowStyleMask::NonactivatingPanel;
            // SAFETY: the designated initializer of NSPanel.
            unsafe {
                msg_send![super(this),
                    initWithContentRect: CGRect::new(CGPoint::ZERO, CGSize::new(width, 400.0)),
                    styleMask: style, backing: NSBackingStoreType::Buffered, defer: false]
            }
        };
        // SAFETY: `Retained` owns the window.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setTitle(&NSString::from_str(&setup.text.title));
        panel.setTitleVisibility(NSWindowTitleVisibility::Hidden);
        panel.setTitlebarAppearsTransparent(true);
        panel.setFloatingPanel(true);
        panel.setLevel(LEVEL);
        panel.setHidesOnDeactivate(false);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setMovableByWindowBackground(true);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::MoveToActiveSpace
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        for hidden in [
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            if let Some(button) = panel.standardWindowButton(hidden) {
                button.setHidden(true);
            }
        }
        if let Some(close) = panel.standardWindowButton(NSWindowButton::CloseButton) {
            // SAFETY: the handler has this method and lives as long as the program.
            unsafe {
                close.setTarget(Some(handler));
                close.setAction(Some(sel!(close:)));
            }
        }

        let icon: Retained<Icon> = {
            let this = Icon::alloc(main).set_ivars(DragIvars {
                file: NSURL::fileURLWithPath(&NSString::from_str(&setup.subject)),
                pressed: Cell::new(None),
            });
            // SAFETY: the designated initializer of NSImageView.
            unsafe {
                msg_send![super(this),
                    initWithFrame: CGRect::new(CGPoint::ZERO, CGSize::new(side, side))]
            }
        };
        icon.setImage(Some(image));
        icon.setAccessibilityLabel(Some(&NSString::from_str(
            &setup.text.drag.replace('\n', ". "),
        )));
        wide(&icon, side);
        icon.heightAnchor()
            .constraintEqualToConstant(side)
            .setActive(true);
        let title = label(main, &setup.text.title, 16.0, true);

        let accent = NSColor::controlAccentColor();
        let arrow = NSImageView::new(main);
        arrow.setContentTintColor(Some(&accent));
        wide(&arrow, SYMBOL);
        let words = label(main, &setup.text.drag, 13.0, true);
        words.setPreferredMaxLayoutWidth(WIDTH - INSET * 4.0 - SYMBOL - SPACE);
        let line = stack(
            main,
            &[&arrow, &words],
            NSUserInterfaceLayoutOrientation::Horizontal,
            NSLayoutAttribute::CenterY,
            SPACE,
        );
        line.setEdgeInsets(NSEdgeInsets {
            top: 10.0,
            left: INSET,
            bottom: 10.0,
            right: INSET,
        });
        line.setWantsLayer(true);
        if let Some(layer) = line.layer() {
            layer.setBackgroundColor(Some(&accent.colorWithAlphaComponent(0.16).CGColor()));
            layer.setCornerRadius(10.0);
        }
        wide(&line, WIDTH - INSET * 2.0);

        let compact = setup.compact.then(|| {
            let line = label(main, "", 16.0, true);
            let hint = label(main, "", 13.0, false);
            hint.setTextColor(Some(&NSColor::secondaryLabelColor()));
            for text in [&line, &hint] {
                text.setAlignment(objc2_app_kit::NSTextAlignment::Center);
                text.setPreferredMaxLayoutWidth(COMPACT_WIDTH - INSET * 2.0);
            }
            (line, hint)
        });
        let views: Vec<&NSView> = match &compact {
            Some((line, hint)) => vec![&icon, line, hint],
            None => vec![&icon, &title, &line],
        };
        let content = stack(
            main,
            &views,
            NSUserInterfaceLayoutOrientation::Vertical,
            NSLayoutAttribute::CenterX,
            14.0,
        );
        content.setCustomSpacing_afterView(8.0, &icon);
        let mut rows = Vec::new();
        let listed = if setup.compact { &[][..] } else { &setup.rows };
        for (index, row) in listed.iter().enumerate() {
            let (row, view) = RowView::new(main, handler, &setup.text, row, index);
            content.addArrangedSubview(&view);
            rows.push(row);
        }
        let path = label(main, "", 12.0, false);
        path.setAlignment(NSTextAlignment::Center);
        path.setPreferredMaxLayoutWidth(width - INSET * 2.0);
        let again = button(main, &setup.text.open_again, handler, sel!(again:), 0);
        content.addArrangedSubview(&path);
        content.addArrangedSubview(&again);
        content.setCustomSpacing_afterView(6.0, &path);
        let restart = button(main, &setup.text.restart, handler, sel!(restart:), 0);
        content.addArrangedSubview(&restart);
        let not_now = button(main, &setup.text.not_now, handler, sel!(close:), 0);
        if !setup.compact {
            content.addArrangedSubview(&not_now);
        }
        content.setEdgeInsets(NSEdgeInsets {
            top: if setup.compact { 20.0 } else { 28.0 },
            left: INSET,
            bottom: 18.0,
            right: INSET,
        });
        wide(&content, width);
        content.setTranslatesAutoresizingMaskIntoConstraints(false);
        let holder = NSView::new(main);
        holder.addSubview(&content);
        content
            .topAnchor()
            .constraintEqualToAnchor(&holder.topAnchor())
            .setActive(true);
        content
            .leadingAnchor()
            .constraintEqualToAnchor(&holder.leadingAnchor())
            .setActive(true);
        panel.setContentView(Some(&holder));
        Self {
            panel,
            icon,
            content,
            line,
            arrow,
            words,
            rows,
            restart,
            compact,
            path,
            again,
            width,
        }
    }

    /// Draws the state. The size that it needs may change with it.
    pub fn draw(&self, setup: &Setup, flow: &Flow, look: Look, side: Side) -> CGSize {
        self.line.setHidden(look.line.is_none());
        if let Some(line) = look.line {
            let said = setup.words(line, flow.led().map(|row| row.id.as_str()));
            self.words.setStringValue(&NSString::from_str(said));
            self.icon
                .setAccessibilityLabel(Some(&NSString::from_str(&said.replace('\n', ". "))));
            if let Some((line, hint)) = &self.compact {
                let (first, rest) = said.split_once('\n').unwrap_or((said, ""));
                line.setStringValue(&NSString::from_str(first));
                hint.setStringValue(&NSString::from_str(rest));
                hint.setHidden(rest.is_empty());
                self.content
                    .setCustomSpacing_afterView(if rest.is_empty() { 12.0 } else { 3.0 }, line);
            }
            let arrow = match (line, look.follows || look.dark, side) {
                (Line::Answer, ..) => "arrow.up",
                (_, false, _) => "hand.draw",
                (_, true, Side::Right) => "arrow.left",
                (_, true, Side::Left) => "arrow.right",
            };
            self.arrow.setImage(symbol(arrow).as_deref());
        }
        let next = flow.next().map(|row| row.id.as_str());
        for (row, view) in flow.rows().iter().zip(&self.rows) {
            view.grant.setHidden(row.granted);
            view.granted.setHidden(!row.granted);
            let accent = NSColor::controlAccentColor();
            view.grant
                .setBezelColor((next == Some(row.id.as_str())).then_some(&*accent));
            let green = NSColor::systemGreenColor();
            let grey = NSColor::secondaryLabelColor();
            view.symbol
                .setContentTintColor(Some(if row.granted { &green } else { &grey }));
        }
        let way = flow
            .led()
            .and_then(|row| setup.rows.iter().find(|text| text.id == row.id))
            .map_or("", |row| row.path.as_str());
        let lost = look.line == Some(Line::Choose) && !way.is_empty();
        self.path.setStringValue(&NSString::from_str(way));
        self.path.setHidden(!lost);
        self.again
            .setHidden(!lost || setup.text.open_again.is_empty());
        self.restart.setHidden(!look.offers_restart);
        self.icon.setAlphaValue(if look.dark { 0.25 } else { 1.0 });
        self.panel
            .setLevel(if look.dark { DRAG_LEVEL } else { LEVEL });
        CGSize::new(self.width, self.content.fittingSize().height.ceil())
    }

    /// The middle of the icon on the screen, from the bottom left.
    pub fn icon_center(&self) -> NSPoint {
        let area: NSRect = self
            .panel
            .convertRectToScreen(self.icon.convertRect_toView(self.icon.bounds(), None));
        NSPoint::new(
            area.origin.x + area.size.width / 2.0,
            area.origin.y + area.size.height / 2.0,
        )
    }
}

impl super::Card {
    fn open_again(&mut self) {
        let id = self.flow.led().map(|row| row.id.clone());
        if let Some(index) = self
            .setup
            .rows
            .iter()
            .position(|row| Some(&row.id) == id.as_ref())
        {
            self.grant(index);
        }
    }

    fn grant(&mut self, index: usize) {
        let id = self.setup.rows[index].id.clone();
        if self.flow.missing(self.now()) == Some(&id) {
            // The desktop app asks the person and answers with a start.
            super::emit(&serde_json::json!({ "event": "anew", "id": id }));
        } else {
            self.event(Event::Grant(&id));
        }
    }
}
