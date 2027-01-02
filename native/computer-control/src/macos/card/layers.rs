//! The windows that take no clicks: darkness during a drag, and the flight of the icon.
use super::to_screen;
use crate::card::place;
use crate::model::{Point, Rect};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSCursor, NSImage, NSPanel, NSScreen, NSView,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGMutablePath, CGPath};
use objc2_foundation::{NSArray, NSNumber, NSRect, NSString, ns_string};
use objc2_quartz_core::{
    CAAnimation, CAAnimationGroup, CABasicAnimation, CAKeyframeAnimation, CALayer, CAMediaTiming,
    CAMediaTimingFunction, CAShapeLayer, CATransaction, kCAFillModeBoth, kCAFillRuleEvenOdd,
    kCALineCapRound, kCALineJoinRound, kCAMediaTimingFunctionEaseInEaseOut,
};
use std::ptr::null;
use std::time::Instant;

const DARK_LEVEL: isize = 4;
/// Above an open window that chooses an app.
const GHOST_LEVEL: isize = 9;
const CORNER: f64 = 12.0;
const GHOST: f64 = 64.0;
const HAND: f64 = 26.0;

define_class!(
    // SAFETY: NSPanel has no subclassing requirements.
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "FoxOverlayPanel"]
    struct Overlay;

    impl Overlay {
        /// AppKit would push a window that covers two displays back onto one.
        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn constrain(&self, frame: NSRect, _: Option<&NSScreen>) -> NSRect {
            frame
        }

        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool {
            false
        }
    }
);

fn overlay(
    main: MainThreadMarker,
    frame: CGRect,
    level: isize,
) -> (Retained<Overlay>, Retained<CALayer>) {
    let panel: Retained<Overlay> = {
        let this = Overlay::alloc(main).set_ivars(());
        // SAFETY: the designated initializer of NSPanel.
        unsafe {
            msg_send![super(this), initWithContentRect: frame,
                styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
                backing: NSBackingStoreType::Buffered, defer: false]
        }
    };
    // SAFETY: `Retained` owns the window.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setLevel(level);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setIgnoresMouseEvents(true);
    panel.setHidesOnDeactivate(false);
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Transient
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    let view = NSView::initWithFrame(NSView::alloc(main), CGRect::new(CGPoint::ZERO, frame.size));
    let layer = CALayer::layer();
    view.setLayer(Some(&layer));
    view.setWantsLayer(true);
    panel.setContentView(Some(&view));
    (panel, layer)
}

fn without_animation(change: impl FnOnce()) {
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    change();
    CATransaction::commit();
}

fn inside(area: CGRect, frame: CGRect) -> CGRect {
    CGRect::new(
        CGPoint::new(
            area.origin.x - frame.origin.x,
            area.origin.y - frame.origin.y,
        ),
        area.size,
    )
}

struct DarkDisplay {
    panel: Retained<Overlay>,
    shade: Retained<CAShapeLayer>,
    rim: Retained<CAShapeLayer>,
}

/// Everything but the list goes dark. The card stays bright because it lies above.
#[derive(Default)]
pub struct Dark {
    displays: Vec<DarkDisplay>,
    drawn: Option<(Rect, bool)>,
}

impl Dark {
    pub fn show(&mut self, main: MainThreadMarker, list: Option<Rect>, over: bool) {
        if self.displays.is_empty() {
            for screen in NSScreen::screens(main) {
                let (panel, layer) = overlay(main, screen.frame(), DARK_LEVEL);
                let shade = CAShapeLayer::new();
                shade.setFillColor(Some(&NSColor::blackColor().CGColor()));
                // SAFETY: a system constant.
                shade.setFillRule(unsafe { kCAFillRuleEvenOdd });
                shade.setOpacity(0.55);
                let rim = CAShapeLayer::new();
                rim.setFillColor(None);
                rim.setStrokeColor(Some(&NSColor::whiteColor().CGColor()));
                rim.setLineWidth(3.0);
                layer.addSublayer(&shade);
                layer.addSublayer(&rim);
                let appear = CABasicAnimation::animationWithKeyPath(Some(ns_string!("opacity")));
                // SAFETY: opacity is a number.
                unsafe { appear.setFromValue(Some(&NSNumber::new_f64(0.0))) };
                appear.setDuration(0.12);
                layer.addAnimation_forKey(&appear, Some(ns_string!("appear")));
                self.displays.push(DarkDisplay { panel, shade, rim });
            }
            self.drawn = None;
        }
        let list = list.unwrap_or(Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        });
        if self.drawn == Some((list, over)) {
            return;
        }
        let first = self.drawn.replace((list, over)).is_none();
        without_animation(|| {
            for DarkDisplay { panel, shade, rim } in &self.displays {
                let frame = panel.frame();
                let hole = rounded(inside(to_screen(main, list), frame));
                let whole = CGMutablePath::new();
                // SAFETY: a null transform means none.
                unsafe {
                    CGMutablePath::add_rect(
                        Some(&whole),
                        null(),
                        CGRect::new(CGPoint::ZERO, frame.size),
                    );
                    CGMutablePath::add_path(Some(&whole), null(), Some(&hole));
                }
                shade.setPath(Some(&whole));
                rim.setPath(Some(&hole));
                rim.setOpacity(if over { 1.0 } else { 0.6 });
            }
        });
        if first {
            for DarkDisplay { panel, .. } in &self.displays {
                panel.orderFrontRegardless();
            }
        }
    }

    pub fn hide(&mut self) {
        for DarkDisplay { panel, .. } in self.displays.drain(..) {
            panel.orderOut(None);
        }
        self.drawn = None;
    }
}

/// A line from the card to the button that adds an app.
#[derive(Default)]
pub struct Pointer {
    panel: Option<Retained<Overlay>>,
    drawn: Option<[Point; 4]>,
}

impl Pointer {
    pub fn show(&mut self, main: MainThreadMarker, card: Rect, plus: Point) {
        let [start, bend, end] = place::pointer(card, plus);
        let all = [start, bend, end, plus];
        if self.drawn == Some(all) {
            return;
        }
        self.hide();
        self.drawn = Some(all);
        let low = all.iter().fold((f64::MAX, f64::MAX), |low, point| {
            (low.0.min(point.x), low.1.min(point.y))
        });
        let high = all.iter().fold((f64::MIN, f64::MIN), |high, point| {
            (high.0.max(point.x), high.1.max(point.y))
        });
        let frame = to_screen(
            main,
            Rect {
                x: low.0 - POINTER_ROOM,
                y: low.1 - POINTER_ROOM,
                width: high.0 - low.0 + POINTER_ROOM * 2.0,
                height: high.1 - low.1 + POINTER_ROOM * 2.0,
            },
        );
        let (panel, layer) = overlay(main, frame, DARK_LEVEL);
        let local = all.map(|point| {
            CGPoint::new(
                point.x - low.0 + POINTER_ROOM,
                high.1 - point.y + POINTER_ROOM,
            )
        });
        for shape in pointer_shapes(local) {
            layer.addSublayer(&shape);
        }
        let appear = CABasicAnimation::animationWithKeyPath(Some(ns_string!("opacity")));
        // SAFETY: opacity is a number.
        unsafe { appear.setFromValue(Some(&NSNumber::new_f64(0.0))) };
        appear.setDuration(0.2);
        layer.addAnimation_forKey(&appear, Some(ns_string!("appear")));
        panel.orderFrontRegardless();
        self.panel = Some(panel);
    }

    pub fn hide(&mut self) {
        if let Some(panel) = self.panel.take() {
            panel.orderOut(None);
        }
        self.drawn = None;
    }
}

const POINTER_ROOM: f64 = 24.0;

/// A dark rim under the accent colour keeps the line visible on every background.
pub fn pointer_shapes([start, bend, end, plus]: [CGPoint; 4]) -> [Retained<CAShapeLayer>; 2] {
    let path = CGMutablePath::new();
    let (dx, dy) = (end.x - bend.x, end.y - bend.y);
    let far = dx.hypot(dy).max(1.0);
    let (dx, dy) = (dx / far * 9.0, dy / far * 9.0);
    let wing = |side: f64| CGPoint::new(end.x - dx - dy * side, end.y - dy + dx * side);
    let (left, right) = (wing(0.7), wing(-0.7));
    let radius = place::PLUS_RADIUS - 4.0;
    // SAFETY: a null transform means none.
    unsafe {
        CGMutablePath::move_to_point(Some(&path), null(), start.x, start.y);
        CGMutablePath::add_quad_curve_to_point(Some(&path), null(), bend.x, bend.y, end.x, end.y);
        CGMutablePath::move_to_point(Some(&path), null(), left.x, left.y);
        CGMutablePath::add_line_to_point(Some(&path), null(), end.x, end.y);
        CGMutablePath::add_line_to_point(Some(&path), null(), right.x, right.y);
        CGMutablePath::add_ellipse_in_rect(
            Some(&path),
            null(),
            CGRect::new(
                CGPoint::new(plus.x - radius, plus.y - radius),
                CGSize::new(radius * 2.0, radius * 2.0),
            ),
        );
    }
    let stroke = |color: &NSColor, width: f64, opacity: f32| {
        let shape = CAShapeLayer::new();
        shape.setPath(Some(&path));
        shape.setFillColor(None);
        shape.setStrokeColor(Some(&color.CGColor()));
        shape.setLineWidth(width);
        shape.setOpacity(opacity);
        // SAFETY: system constants.
        unsafe {
            shape.setLineCap(kCALineCapRound);
            shape.setLineJoin(kCALineJoinRound);
        }
        shape
    };
    [
        stroke(&NSColor::blackColor(), 5.0, 0.35),
        stroke(&NSColor::controlAccentColor(), 2.5, 1.0),
    ]
}

fn rounded(area: CGRect) -> objc2_core_foundation::CFRetained<CGPath> {
    // CGPath stops the program for a corner larger than half a side.
    let corner = CORNER
        .min(area.size.width / 2.0)
        .min(area.size.height / 2.0);
    // SAFETY: a null transform means none.
    unsafe { CGPath::with_rounded_rect(area, corner, corner, null()) }
}

const CYCLE: f64 = 3.7;
const TRAVEL: (f64, f64) = (0.1, 1.2);
/// Seconds and opacity.
const FADE: [(f64, f64); 5] = [
    (0.0, 0.0),
    (0.2, 0.75),
    (1.5, 0.75),
    (1.9, 0.0),
    (CYCLE, 0.0),
];

/// A copy of the icon, held by a hand, goes to the list again and again.
#[derive(Default)]
pub struct Ghost {
    panel: Option<Retained<Overlay>>,
    drawn: Option<(Point, Rect)>,
    since: Option<Instant>,
}

impl Ghost {
    /// Whether the copy has gone the whole way once.
    pub fn has_arrived(&self) -> bool {
        self.since
            .is_some_and(|since| since.elapsed().as_secs_f64() >= FADE[3].0)
    }

    pub fn show(&mut self, main: MainThreadMarker, image: &NSImage, icon: Point, list: Rect) {
        if self.drawn == Some((icon, list)) {
            return;
        }
        self.hide();
        self.drawn = Some((icon, list));
        let points = place::flight(icon, list).map(|point| {
            to_screen(
                main,
                Rect {
                    x: point.x,
                    y: point.y,
                    width: 0.0,
                    height: 0.0,
                },
            )
            .origin
        });
        let edge = |pick: fn(CGPoint) -> f64, best: fn(f64, f64) -> f64, start: f64| {
            points.iter().map(|point| pick(*point)).fold(start, best)
        };
        let low = CGPoint::new(
            edge(|point| point.x, f64::min, f64::MAX) - GHOST,
            edge(|point| point.y, f64::min, f64::MAX) - GHOST,
        );
        let high = CGPoint::new(
            edge(|point| point.x, f64::max, f64::MIN) + GHOST,
            edge(|point| point.y, f64::max, f64::MIN) + GHOST,
        );
        let frame = CGRect::new(low, CGSize::new(high.x - low.x, high.y - low.y));
        let (panel, layer) = overlay(main, frame, GHOST_LEVEL);
        let [start, bend, end] = points.map(|point| CGPoint::new(point.x - low.x, point.y - low.y));

        let copy = CALayer::layer();
        copy.setBounds(CGRect::new(CGPoint::ZERO, CGSize::new(GHOST, GHOST)));
        copy.setPosition(start);
        copy.setOpacity(0.0);
        let picture: &AnyObject = image;
        // SAFETY: a layer draws an NSImage.
        unsafe { copy.setContents(Some(picture)) };
        let hand = CALayer::layer();
        hand.setFrame(CGRect::new(
            CGPoint::new(GHOST * 0.55, -HAND * 0.2),
            CGSize::new(HAND, HAND),
        ));
        let fist = NSCursor::closedHandCursor().image();
        let fist: &AnyObject = &fist;
        // SAFETY: as above.
        unsafe { hand.setContents(Some(fist)) };
        copy.addSublayer(&hand);
        layer.addSublayer(&copy);

        let path = CGMutablePath::new();
        // SAFETY: a null transform means none.
        unsafe {
            CGMutablePath::move_to_point(Some(&path), null(), start.x, start.y);
            CGMutablePath::add_quad_curve_to_point(
                Some(&path),
                null(),
                bend.x,
                bend.y,
                end.x,
                end.y,
            );
        }
        let travel = CAKeyframeAnimation::animationWithKeyPath(Some(ns_string!("position")));
        travel.setPath(Some(&path));
        travel.setBeginTime(TRAVEL.0);
        travel.setDuration(TRAVEL.1);
        // SAFETY: system constants.
        unsafe {
            travel.setFillMode(kCAFillModeBoth);
            travel.setTimingFunction(Some(&CAMediaTimingFunction::functionWithName(
                kCAMediaTimingFunctionEaseInEaseOut,
            )));
        }
        let fade = CAKeyframeAnimation::animationWithKeyPath(Some(ns_string!("opacity")));
        let numbers = |pick: fn(&(f64, f64)) -> f64| {
            let numbers: Vec<_> = FADE
                .iter()
                .map(|key| NSNumber::new_f64(pick(key)))
                .collect();
            NSArray::from_retained_slice(&numbers)
        };
        let values = numbers(|key| key.1);
        // SAFETY: opacity is a number.
        unsafe { fade.setValues(Some(values.cast_unchecked::<AnyObject>())) };
        fade.setKeyTimes(Some(&numbers(|key| key.0 / CYCLE)));
        fade.setDuration(CYCLE);
        let both = CAAnimationGroup::new();
        let travel: &CAAnimation = &travel;
        let fade: &CAAnimation = &fade;
        both.setAnimations(Some(&NSArray::from_slice(&[travel, fade])));
        both.setDuration(CYCLE);
        both.setRepeatCount(f32::INFINITY);
        copy.addAnimation_forKey(&both, Some(&NSString::from_str("flight")));
        panel.orderFrontRegardless();
        self.panel = Some(panel);
        self.since = Some(Instant::now());
    }

    pub fn hide(&mut self) {
        if let Some(panel) = self.panel.take() {
            panel.orderOut(None);
        }
        self.drawn = None;
        self.since = None;
    }
}
