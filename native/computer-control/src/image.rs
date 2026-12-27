use crate::model::{Point, Rect, Result, fail};

/// A capture in the display's own pixels, and the part of the screen it shows.
#[derive(Debug, Clone)]
pub struct Frame {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
    pub rect: Rect,
}

/// The picture an agent got, kept so its pixel positions can be turned back into screen points.
#[derive(Debug, Clone, PartialEq)]
pub struct Shot {
    pub width: usize,
    pub height: usize,
    pub rect: Rect,
}

impl Shot {
    pub fn to_screen(&self, x: f64, y: f64) -> Result<Point> {
        if !(0.0..=self.width as f64).contains(&x) || !(0.0..=self.height as f64).contains(&y) {
            return Err(fail(
                "invalid",
                format!(
                    "({x}, {y}) is outside the last screenshot, which is {}x{}.",
                    self.width, self.height
                ),
            ));
        }
        Ok(Point {
            x: self.rect.x + x / self.width as f64 * self.rect.width,
            y: self.rect.y + y / self.height as f64 * self.rect.height,
        })
    }

    pub fn region(&self, region: Rect) -> Result<Rect> {
        let start = self.to_screen(region.x, region.y)?;
        let end = self.to_screen(region.x + region.width, region.y + region.height)?;
        if end.x <= start.x || end.y <= start.y {
            return Err(fail("invalid", "The region to zoom into is empty."));
        }
        Ok(Rect {
            x: start.x,
            y: start.y,
            width: end.x - start.x,
            height: end.y - start.y,
        })
    }
}

pub fn crop(frame: &Frame, region: Rect) -> Result<Frame> {
    let region = frame
        .rect
        .intersect(&region)
        .ok_or_else(|| fail("invalid", "The region is outside the window."))?;
    let across = frame.width as f64 / frame.rect.width;
    let down = frame.height as f64 / frame.rect.height;
    let left = (((region.x - frame.rect.x) * across).round() as usize).min(frame.width - 1);
    let top = (((region.y - frame.rect.y) * down).round() as usize).min(frame.height - 1);
    let width = ((region.width * across).round() as usize).clamp(1, frame.width - left);
    let height = ((region.height * down).round() as usize).clamp(1, frame.height - top);
    let mut rgba = Vec::with_capacity(width * height * 4);
    for row in top..top + height {
        let start = (row * frame.width + left) * 4;
        rgba.extend_from_slice(&frame.rgba[start..start + width * 4]);
    }
    Ok(Frame {
        width,
        height,
        rgba,
        rect: region,
    })
}

/// Vision models read a picture in squares of this many pixels.
const PATCH: usize = 28;

/// The largest size within `max_edge` and `max_patches`. A model's API shrinks a larger picture
/// without saying so, and then the model's coordinates no longer fit it.
fn fit(width: usize, height: usize, max_edge: usize, max_patches: usize) -> (usize, usize) {
    let edge = width.max(height);
    let at = |limit: usize| {
        let scale = |side: usize| ((side * limit + edge / 2) / edge).max(1);
        (scale(width), scale(height))
    };
    let mut limit = max_edge.min(edge);
    loop {
        let (width, height) = at(limit);
        let patches = width.div_ceil(PATCH) * height.div_ceil(PATCH);
        if patches <= max_patches || limit == 1 {
            return (width, height);
        }
        let ratio = (max_patches as f64 / patches as f64).sqrt();
        limit = ((limit as f64 * ratio) as usize).clamp(1, limit - 1);
    }
}

/// Shrinks by averaging, which keeps small text readable. Never enlarges.
pub fn shrink(frame: Frame, max_edge: usize, max_patches: usize) -> Frame {
    let (width, height) = fit(frame.width, frame.height, max_edge, max_patches);
    if (width, height) == (frame.width, frame.height) {
        return frame;
    }
    let mut rgba = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        let rows = y * frame.height / height..((y + 1) * frame.height).div_ceil(height);
        for x in 0..width {
            let columns = x * frame.width / width..((x + 1) * frame.width).div_ceil(width);
            let mut sum = [0u32; 4];
            let mut count = 0;
            for row in rows.clone() {
                let start = (row * frame.width + columns.start) * 4;
                let end = (row * frame.width + columns.end) * 4;
                for pixel in frame.rgba[start..end].as_chunks::<4>().0 {
                    for (total, value) in sum.iter_mut().zip(pixel) {
                        *total += u32::from(*value);
                    }
                    count += 1;
                }
            }
            rgba.extend(sum.map(|total| ((total + count / 2) / count) as u8));
        }
    }
    Frame {
        width,
        height,
        rgba,
        rect: frame.rect,
    }
}

/// Whether two pictures of a window show the same, apart from a blinking caret.
pub fn same(before: &Frame, after: &Frame) -> bool {
    if (before.width, before.height) != (after.width, after.height) {
        return false;
    }
    let pixels = before.rgba.as_chunks::<4>().0.iter();
    let changed = pixels
        .zip(after.rgba.as_chunks::<4>().0)
        .filter(|(a, b)| a.iter().zip(*b).any(|(a, b)| a.abs_diff(*b) > 24))
        .count();
    changed <= before.width * before.height / 5_000
}

/// Pixels that count as a change. A check mark has a few dozen.
const FEWEST: usize = 8;

/// The part of `after` that differs from `before`, on the screen. `None` when nothing does.
pub fn changed(before: &Frame, after: &Frame) -> Option<Rect> {
    if (before.width, before.height) != (after.width, after.height) {
        return Some(after.rect);
    }
    let mut count = 0;
    let (mut left, mut top, mut right, mut bottom) = (after.width, after.height, 0, 0);
    let pixels = before.rgba.as_chunks::<4>().0.iter();
    for (index, (a, b)) in pixels.zip(after.rgba.as_chunks::<4>().0).enumerate() {
        if a.iter().zip(b).any(|(a, b)| a.abs_diff(*b) > 24) {
            count += 1;
            let (x, y) = (index % after.width, index / after.width);
            left = left.min(x);
            right = right.max(x + 1);
            top = top.min(y);
            bottom = bottom.max(y + 1);
        }
    }
    if count < FEWEST {
        return None;
    }
    let across = after.rect.width / after.width as f64;
    let down = after.rect.height / after.height as f64;
    Some(Rect {
        x: after.rect.x + left as f64 * across,
        y: after.rect.y + top as f64 * down,
        width: (right - left) as f64 * across,
        height: (bottom - top) as f64 * down,
    })
}

pub fn encode(frame: &Frame) -> Result<Vec<u8>> {
    let rgb: Vec<u8> = frame
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|pixel| [pixel[0], pixel[1], pixel[2]])
        .collect();
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, frame.width as u32, frame.height as u32);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_deflate_compression(png::DeflateCompression::Level(2));
    encoder
        .write_header()
        .and_then(|mut writer| writer.write_image_data(&rgb))
        .map_err(|error| {
            fail(
                "failed",
                format!("Could not encode the screenshot: {error}"),
            )
        })?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_part_of_a_picture_that_changed() {
        let rect = Rect {
            x: 100.0,
            y: 50.0,
            width: 200.0,
            height: 100.0,
        };
        let before = Frame {
            width: 400,
            height: 200,
            rgba: vec![0; 400 * 200 * 4],
            rect,
        };
        let mut after = before.clone();
        assert_eq!(changed(&before, &after), None);
        for y in 40..60 {
            for x in 100..140 {
                after.rgba[(y * 400 + x) * 4] = 255;
            }
        }
        assert_eq!(
            changed(&before, &after),
            Some(Rect {
                x: 150.0,
                y: 70.0,
                width: 20.0,
                height: 10.0
            })
        );
    }

    /// A window at (100, 50) sized 400x200 points on a display with two pixels to a point.
    fn retina() -> Frame {
        let (width, height) = (800, 400);
        let rgba = (0..height)
            .flat_map(|y| (0..width).flat_map(move |x| [(x / 4) as u8, (y / 2) as u8, 7, 255]))
            .collect();
        Frame {
            width,
            height,
            rgba,
            rect: Rect {
                x: 100.0,
                y: 50.0,
                width: 400.0,
                height: 200.0,
            },
        }
    }

    fn shot(frame: &Frame) -> Shot {
        Shot {
            width: frame.width,
            height: frame.height,
            rect: frame.rect,
        }
    }

    #[test]
    fn a_shrunk_screenshot_still_maps_to_screen_points() {
        let small = shrink(retina(), 200, 1_568);
        assert_eq!((small.width, small.height), (200, 100));
        let point = shot(&small).to_screen(100.0, 25.0).unwrap();
        assert_eq!(point, Point { x: 300.0, y: 100.0 });
        assert_eq!(
            shot(&small).to_screen(201.0, 5.0).unwrap_err().code,
            "invalid"
        );
    }

    #[test]
    fn zoom_reads_native_pixels_and_maps_back() {
        let native = retina();
        let small = shrink(native.clone(), 200, 1_568);
        let region = shot(&small)
            .region(Rect {
                x: 100.0,
                y: 50.0,
                width: 50.0,
                height: 25.0,
            })
            .unwrap();
        let zoomed = crop(&native, region).unwrap();
        assert_eq!((zoomed.width, zoomed.height), (200, 100));
        assert_eq!(&zoomed.rgba[..4], &[100, 100, 7, 255]);
        assert_eq!(
            shot(&zoomed).to_screen(0.0, 0.0).unwrap(),
            Point { x: 300.0, y: 150.0 }
        );
    }

    #[test]
    fn never_enlarges_and_averages_when_it_shrinks() {
        let frame = Frame {
            width: 2,
            height: 1,
            rgba: vec![0, 0, 0, 255, 200, 100, 50, 255],
            rect: Rect {
                x: 0.0,
                y: 0.0,
                width: 2.0,
                height: 1.0,
            },
        };
        assert_eq!(shrink(frame.clone(), 10, 1_568).width, 2);
        assert_eq!(shrink(frame, 1, 1_568).rgba, [100, 50, 25, 255]);
    }

    #[test]
    fn a_picture_stays_within_what_models_take_unscaled() {
        for (width, height) in [(3_456, 2_234), (2_000, 2_000), (1_280, 960), (5_120, 200)] {
            let (small, low) = fit(width, height, 1_280, 1_568);
            assert!(small.max(low) <= 1_280);
            assert!(small.div_ceil(PATCH) * low.div_ceil(PATCH) <= 1_568);
        }
        assert_eq!(fit(1_280, 800, 1_280, 1_568), (1_280, 800));
        assert_eq!(fit(1_000, 1_000, 1_280, 1_568), (1_000, 1_000));
    }

    #[test]
    fn a_caret_is_no_change_and_a_new_line_of_text_is() {
        let before = retina();
        let mut after = before.clone();
        let mut paint = |pixels: usize| {
            for value in &mut after.rgba[..pixels * 4] {
                *value ^= 0x80;
            }
            same(&before, &after)
        };
        assert!(paint(32));
        assert!(!paint(2_000));
    }
}
