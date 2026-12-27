//! Reads the text in a picture with Apple's Vision. It runs on this Mac and sends nothing anywhere.
use crate::image::Frame;
use crate::model::Rect;
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2_core_foundation::CFRetained;
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGImage, CGImageAlphaInfo,
};
use objc2_foundation::{NSArray, NSDictionary};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};
use std::sync::atomic::{AtomicU8, Ordering};

/// The accurate reader can take 20 seconds to load in each new process, and on some Macs it then
/// fails from its second picture on. So the fast one reads until the accurate one has proved itself.
static ACCURATE: AtomicU8 = AtomicU8::new(UNTRIED);
const UNTRIED: u8 = 0;
const LOADING: u8 = 1;
const READY: u8 = 2;
const BROKEN: u8 = 3;

fn load_accurate(frame: Frame) {
    std::thread::spawn(move || {
        let read = || {
            let image = image(&frame)?;
            recognize(&frame, &image, VNRequestTextRecognitionLevel::Accurate)
        };
        let state = match (read(), read()) {
            // Without text in the picture, only half of the reader is loaded.
            (Some(first), Some(_)) if first.is_empty() => UNTRIED,
            (Some(_), Some(_)) => READY,
            _ => BROKEN,
        };
        ACCURATE.store(state, Ordering::Release);
    });
}

fn image(frame: &Frame) -> Option<CFRetained<CGImage>> {
    let mut rgba = frame.rgba.clone();
    let space = CGColorSpace::new_device_rgb();
    // SAFETY: the buffer holds height rows of width * 4 bytes, and the image is a copy of it.
    let context = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            frame.width,
            frame.height,
            8,
            frame.width * 4,
            space.as_deref(),
            CGImageAlphaInfo::NoneSkipLast.0,
        )
    }?;
    CGBitmapContextCreateImage(Some(&context))
}

/// Each line of text and where on the screen it is, top to bottom.
pub fn read(frame: &Frame) -> Vec<(String, Rect)> {
    let Some(image) = image(frame) else {
        return Vec::new();
    };
    let accurate = if ACCURATE.load(Ordering::Acquire) == READY {
        recognize(frame, &image, VNRequestTextRecognitionLevel::Accurate)
    } else {
        None
    };
    let mut lines = accurate
        .or_else(|| recognize(frame, &image, VNRequestTextRecognitionLevel::Fast))
        .unwrap_or_default();
    if !lines.is_empty()
        && ACCURATE
            .compare_exchange(UNTRIED, LOADING, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
    {
        load_accurate(frame.clone());
    }
    lines.sort_by(|(_, a), (_, b)| a.y.total_cmp(&b.y));
    lines
}

fn recognize(
    frame: &Frame,
    image: &CGImage,
    level: VNRequestTextRecognitionLevel,
) -> Option<Vec<(String, Rect)>> {
    let request = VNRecognizeTextRequest::new();
    request.setRecognitionLevel(level);
    // Labels, file names and commands are not sentences to correct.
    request.setUsesLanguageCorrection(false);
    request.setAutomaticallyDetectsLanguage(true);
    let base: Retained<VNRequest> = Retained::into_super(Retained::into_super(request.clone()));
    // SAFETY: the image lives through the call, and no options are passed.
    unsafe {
        let handler = VNImageRequestHandler::initWithCGImage_options(
            VNImageRequestHandler::alloc(),
            image,
            &NSDictionary::new(),
        );
        handler
            .performRequests_error(&NSArray::from_retained_slice(&[base]))
            .ok()?;
    }
    let lines = request
        .results()?
        .iter()
        .filter_map(|found| {
            let words = found.topCandidates(1).firstObject()?.string().to_string();
            // Fractions of the picture, from its bottom left corner.
            // SAFETY: a plain property read.
            let place = unsafe { found.boundingBox() };
            let (width, height) = (frame.rect.width, frame.rect.height);
            let rect = Rect {
                x: frame.rect.x + place.origin.x * width,
                y: frame.rect.y + (1.0 - place.origin.y - place.size.height) * height,
                width: place.size.width * width,
                height: place.size.height * height,
            };
            Some((words, rect))
        })
        .collect();
    Some(lines)
}
