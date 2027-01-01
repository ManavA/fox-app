//! ScreenCaptureKit stills. Callers check the Screen Recording permission first,
//! because asking for content without it makes macOS show a request.
use crate::image::Frame;
use crate::model::{Rect, Result, fail};
use crate::turn;
use block2::RcBlock;
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo,
};
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::{
    SCContentFilter, SCScreenshotManager, SCShareableContent, SCStreamConfiguration,
};
use std::sync::mpsc;
use std::time::Duration;

/// The longest side of a capture in pixels, which is also the largest picture an agent can get.
const LARGEST: f64 = 2_560.0;
const LIMIT: Duration = Duration::from_secs(5);
/// As long as one capture that gets no answer, for the list and for the picture.
const TURN_LIMIT: Duration = Duration::from_secs(10);

pub enum Subject<'a> {
    Window(u32),
    Display { id: u32, hide_pids: &'a [i32] },
}

fn describe(error: *mut NSError) -> String {
    // SAFETY: the framework passes null or a live error.
    unsafe { error.as_ref() }.map_or_else(
        || "no reason given".to_owned(),
        |error| error.localizedDescription().to_string(),
    )
}

fn pixels(image: &CGImage, rect: Rect) -> Result<Frame> {
    let (width, height) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
    let mut rgba = vec![0u8; width * height * 4];
    let space = CGColorSpace::new_device_rgb();
    // SAFETY: the buffer holds height rows of width * 4 bytes and outlives the context.
    let context = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            space.as_deref(),
            CGImageAlphaInfo::PremultipliedLast.0,
        )
    }
    .ok_or_else(|| fail("failed", "Could not read the screenshot."))?;
    let area = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width as f64, height as f64),
    );
    CGContext::draw_image(Some(&context), area, Some(image));
    drop(context);
    Ok(Frame {
        width,
        height,
        rgba,
        rect,
    })
}

fn content(limit: Duration) -> Result<Retained<SCShareableContent>> {
    struct Shared(Retained<SCShareableContent>);
    // SAFETY: the content is immutable and handed over whole.
    unsafe impl Send for Shared {}
    let (send, receive) = mpsc::channel();
    let handler = RcBlock::new(
        move |content: *mut SCShareableContent, error: *mut NSError| {
            // SAFETY: the framework passes null or a live object.
            let content = unsafe { Retained::retain(content) };
            let _ = send.send(content.map(Shared).ok_or_else(|| describe(error)));
        },
    );
    // SAFETY: the block is copied by the framework and called once.
    unsafe {
        SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
            false, false, &handler,
        );
    }
    match receive.recv_timeout(limit) {
        Ok(Ok(content)) => Ok(content.0),
        Ok(Err(reason)) => Err(fail(
            "failed",
            format!("macOS refused the capture: {reason}"),
        )),
        Err(_) => Err(fail("timeout", "macOS did not list what can be captured.")),
    }
}

pub fn capture(subject: &Subject, full: bool) -> Result<Frame> {
    capture_within(subject, full, LIMIT)
}

/// `limit` is for each answer of macOS.
pub fn capture_within(subject: &Subject, full: bool, limit: Duration) -> Result<Frame> {
    let _turn = turn::take(
        &std::env::temp_dir().join("t3-computer-control-capture.lock"),
        TURN_LIMIT,
    );
    let content = content(limit)?;
    // SAFETY: plain property reads and initializers with matching argument types.
    let (filter, rect) = unsafe {
        match subject {
            Subject::Window(number) => {
                let window = content
                    .windows()
                    .iter()
                    .find(|window| window.windowID() == *number)
                    .ok_or_else(|| {
                        fail(
                            "not_found",
                            "The window cannot be captured. It may be minimized or closed.",
                        )
                    })?;
                let filter = SCContentFilter::initWithDesktopIndependentWindow(
                    SCContentFilter::alloc(),
                    &window,
                );
                (filter, window.frame())
            }
            Subject::Display { id, hide_pids } => {
                let display = content
                    .displays()
                    .iter()
                    .find(|display| display.displayID() == *id)
                    .ok_or_else(|| fail("not_found", "That display is not connected."))?;
                let hidden: Vec<_> = content
                    .applications()
                    .iter()
                    .filter(|app| hide_pids.contains(&app.processID()))
                    .collect();
                let filter =
                    SCContentFilter::initWithDisplay_excludingApplications_exceptingWindows(
                        SCContentFilter::alloc(),
                        &display,
                        &NSArray::from_retained_slice(&hidden),
                        &NSArray::new(),
                    );
                (filter, display.frame())
            }
        }
    };
    let rect = Rect {
        x: rect.origin.x,
        y: rect.origin.y,
        width: rect.size.width,
        height: rect.size.height,
    };
    let (send, receive) = mpsc::channel();
    let handler = RcBlock::new(move |image: *mut CGImage, error: *mut NSError| {
        // SAFETY: the framework passes null or an image that lives for this call.
        let frame = match unsafe { image.as_ref() } {
            Some(image) => pixels(image, rect),
            None => Err(fail(
                "failed",
                format!("macOS refused the capture: {}", describe(error)),
            )),
        };
        let _ = send.send(frame);
    });
    // SAFETY: the configuration is set before use and the block is copied by the framework.
    unsafe {
        let scale = f64::from(filter.pointPixelScale()).max(1.0);
        let config = SCStreamConfiguration::new();
        // A full screen window on a 5K display has 15 million pixels, which nobody reads.
        let scale = if full {
            scale
        } else {
            scale.min(LARGEST / rect.width.max(rect.height).max(1.0))
        };
        config.setWidth((rect.width * scale).round() as usize);
        config.setHeight((rect.height * scale).round() as usize);
        config.setShowsCursor(false);
        config.setIgnoreShadowsSingleWindow(true);
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            &filter,
            &config,
            Some(&handler),
        );
    }
    receive
        .recv_timeout(limit)
        .map_err(|_| fail("timeout", "macOS did not return a screenshot."))?
}
