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

/// Shrinks to `max_edge` by averaging, which keeps small text readable. Never enlarges.
pub fn shrink(frame: Frame, max_edge: usize) -> Frame {
    let edge = frame.width.max(frame.height);
    if edge <= max_edge {
        return frame;
    }
    let scale = |side: usize| ((side * max_edge + edge / 2) / edge).max(1);
    let (width, height) = (scale(frame.width), scale(frame.height));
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
                for pixel in frame.rgba[start..end].chunks_exact(4) {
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

pub fn encode(frame: &Frame) -> Result<Vec<u8>> {
    let rgb: Vec<u8> = frame
        .rgba
        .chunks_exact(4)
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
        let small = shrink(retina(), 200);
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
        let small = shrink(native.clone(), 200);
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
        assert_eq!(shrink(frame.clone(), 10).width, 2);
        assert_eq!(shrink(frame, 1).rgba, [100, 50, 25, 255]);
    }
}
