//! The displays the overlay spans, and their layout in overlay CSS pixels.
//!
//! On Windows the overlay is ONE window over the bounding box of every
//! display's work area, so characters can live on every screen. Elsewhere, and
//! whenever there's only one display, it covers the primary display's work
//! area. Everything here is pure, so it's unit-tested on made-up layouts
//! (displays left of or above the primary, stacked, portrait, side and top
//! taskbars, mixed scaling).

use serde::Serialize;

/// The largest overlay (per axis, physical px) we ask for. GPUs commonly refuse
/// bigger surfaces; beyond it the overlay falls back to the primary display.
pub const MAX_SPAN: u32 = 16_384;

/// A screen rectangle in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Area {
    fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0
    }
}

/// One display, in physical pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Display {
    pub id: String,
    pub primary: bool,
    /// The display's own scale factor.
    pub scale: f64,
    pub bounds: Area,
    /// The display minus taskbars; its bottom is that screen's floor.
    pub work: Area,
}

/// What the overlay window covers, and the displays it shows (physical px).
#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    pub area: Area,
    /// Primary first, then left to right and top to bottom.
    pub displays: Vec<Display>,
}

/// Builds the layout from the displays the OS reports. `span`: the overlay may
/// cover several displays (Windows). `strip`: the dev-only bottom strip in CSS
/// px, applied only when the overlay covers one display. `full_monitor`: the
/// dev-only QA switch that covers the primary display's whole bounds as one
/// screen whose work area is the whole display (like an auto-hidden taskbar).
pub fn layout_from(
    displays: Vec<Display>,
    span: bool,
    strip: Option<f64>,
    full_monitor: bool,
) -> Option<Layout> {
    let mut displays: Vec<Display> = displays
        .into_iter()
        .filter(|d| !d.bounds.is_empty())
        .map(|mut d| {
            if d.work.is_empty() {
                d.work = d.bounds;
            }
            d
        })
        .collect();
    displays.sort_by(|a, b| {
        b.primary
            .cmp(&a.primary)
            .then(a.bounds.x.cmp(&b.bounds.x))
            .then(a.bounds.y.cmp(&b.bounds.y))
    });
    // Mirrored displays report the same rectangle; keep one (the primary, if any).
    let mut unique: Vec<Display> = Vec::with_capacity(displays.len());
    for d in displays {
        if !unique.iter().any(|u| u.bounds == d.bounds) {
            unique.push(d);
        }
    }
    let first = unique.first_mut()?;
    // No display flagged primary: the first one stands in for it.
    first.primary = true;
    for other in unique.iter_mut().skip(1) {
        other.primary = false;
    }

    if full_monitor {
        let mut primary = unique.swap_remove(0);
        primary.work = primary.bounds;
        return Some(Layout {
            area: primary.bounds,
            displays: vec![primary],
        });
    }

    if span && unique.len() > 1 {
        let bbox = bounding_box(unique.iter().map(|d| d.work));
        if bbox.width <= MAX_SPAN && bbox.height <= MAX_SPAN {
            return Some(Layout {
                area: bbox,
                displays: unique,
            });
        }
        eprintln!(
            "ponkotsu: the displays span {}x{} px, too much for one overlay; using the primary display only",
            bbox.width, bbox.height
        );
    }
    let primary = unique.swap_remove(0);
    let area = match strip {
        Some(css_px) => bottom_strip(primary.work, css_px, primary.scale),
        None => primary.work,
    };
    Some(Layout {
        area,
        displays: vec![primary],
    })
}

fn bounding_box(areas: impl Iterator<Item = Area>) -> Area {
    let (mut left, mut top, mut right, mut bottom) = (i64::MAX, i64::MAX, i64::MIN, i64::MIN);
    for a in areas {
        left = left.min(i64::from(a.x));
        top = top.min(i64::from(a.y));
        right = right.max(a.right());
        bottom = bottom.max(a.bottom());
    }
    Area {
        x: left as i32,
        y: top as i32,
        width: (right - left).clamp(0, i64::from(u32::MAX)) as u32,
        height: (bottom - top).clamp(0, i64::from(u32::MAX)) as u32,
    }
}

/// The bottom `css_px` of `area`: full width, same bottom edge, never taller
/// than the area itself.
pub fn bottom_strip(area: Area, css_px: f64, scale: f64) -> Area {
    let height = ((css_px * scale).round().max(1.0) as u32).min(area.height);
    Area {
        y: area.y + (area.height - height) as i32,
        height,
        ..area
    }
}

/// Where the overlay window actually is: its client area's top-left corner and
/// size (physical px) and its scale factor (CSS px to physical px).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// A rectangle in overlay CSS pixels.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct RectCss {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct SizeCss {
    pub width: f64,
    pub height: f64,
}

/// One display as the frontend sees it (`ScreenInfo` in `src/overlay/types.ts`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCss {
    pub id: String,
    pub primary: bool,
    pub scale: f64,
    pub bounds: RectCss,
    pub work_area: RectCss,
}

/// Maps the previous layout's CSS px to this one's: `p' = p * k + d`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Remap {
    pub k: f64,
    pub dx: f64,
    pub dy: f64,
}

impl Remap {
    pub const IDENTITY: Remap = Remap {
        k: 1.0,
        dx: 0.0,
        dy: 0.0,
    };

    /// So that a point keeps its physical position when the window moves from
    /// `prev` to `next` (a display added left or above, the scale changed...).
    pub fn between(prev: Frame, next: Frame) -> Remap {
        Remap {
            k: prev.scale / next.scale,
            dx: f64::from(prev.x - next.x) / next.scale,
            dy: f64::from(prev.y - next.y) / next.scale,
        }
    }
}

/// The layout the frontend sees (`ScreenLayout` in `src/overlay/types.ts`).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ScreensPayload {
    pub seq: u64,
    pub scale: f64,
    pub size: SizeCss,
    pub screens: Vec<ScreenCss>,
    pub remap: Remap,
}

impl ScreensPayload {
    /// The same layout, ignoring `seq` and `remap`.
    pub fn same_as(&self, scale: f64, size: SizeCss, screens: &[ScreenCss]) -> bool {
        self.scale == scale && self.size == size && self.screens == screens
    }
}

/// Converts a physical rectangle to overlay CSS px for the window at `frame`.
pub fn to_css(area: Area, frame: Frame) -> RectCss {
    RectCss {
        x: f64::from(area.x - frame.x) / frame.scale,
        y: f64::from(area.y - frame.y) / frame.scale,
        width: f64::from(area.width) / frame.scale,
        height: f64::from(area.height) / frame.scale,
    }
}

/// The overlay's CSS size and every display in its CSS px.
pub fn screens_css(layout: &Layout, frame: Frame) -> (SizeCss, Vec<ScreenCss>) {
    let size = SizeCss {
        width: f64::from(frame.width) / frame.scale,
        height: f64::from(frame.height) / frame.scale,
    };
    let screens = layout
        .displays
        .iter()
        .map(|d| ScreenCss {
            id: d.id.clone(),
            primary: d.primary,
            scale: d.scale,
            bounds: to_css(d.bounds, frame),
            work_area: to_css(d.work, frame),
        })
        .collect();
    (size, screens)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, y: i32, width: u32, height: u32) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }

    fn display(id: &str, primary: bool, scale: f64, bounds: Area, work: Area) -> Display {
        Display {
            id: id.into(),
            primary,
            scale,
            bounds,
            work,
        }
    }

    fn frame_of(layout: &Layout, scale: f64) -> Frame {
        Frame {
            x: layout.area.x,
            y: layout.area.y,
            width: layout.area.width,
            height: layout.area.height,
            scale,
        }
    }

    /// Two displays side by side: DISPLAY2 is right of the primary, lower down, and its floor is 161 px higher.
    fn two_displays() -> Vec<Display> {
        vec![
            display(
                "\\\\.\\DISPLAY2",
                false,
                1.0,
                area(2560, 199, 1920, 1080),
                area(2560, 199, 1920, 1032),
            ),
            display(
                "\\\\.\\DISPLAY1",
                true,
                1.0,
                area(0, 0, 2560, 1440),
                area(0, 0, 2560, 1392),
            ),
        ]
    }

    #[test]
    fn one_display_is_exactly_its_work_area() {
        let only = vec![two_displays().remove(1)];
        for span in [true, false] {
            let layout = layout_from(only.clone(), span, None, false).unwrap();
            assert_eq!(layout.area, area(0, 0, 2560, 1392));
            assert_eq!(layout.displays.len(), 1);
            let (size, screens) = screens_css(&layout, frame_of(&layout, 1.0));
            assert_eq!(
                size,
                SizeCss {
                    width: 2560.0,
                    height: 1392.0
                }
            );
            assert_eq!(
                screens[0].work_area,
                RectCss {
                    x: 0.0,
                    y: 0.0,
                    width: 2560.0,
                    height: 1392.0
                }
            );
            // The taskbar is below the overlay, inside the display's bounds.
            assert_eq!(screens[0].bounds.height, 1440.0);
        }
    }

    #[test]
    fn two_displays_span_the_work_area_box_on_windows_only() {
        let layout = layout_from(two_displays(), true, None, false).unwrap();
        assert_eq!(layout.area, area(0, 0, 4480, 1392));
        assert_eq!(layout.displays[0].id, "\\\\.\\DISPLAY1");
        let (_, screens) = screens_css(&layout, frame_of(&layout, 1.0));
        // DISPLAY2's floor is 161 px higher than the primary's.
        let floor = |s: &ScreenCss| s.work_area.y + s.work_area.height;
        assert_eq!(floor(&screens[0]) - floor(&screens[1]), 161.0);

        let primary_only = layout_from(two_displays(), false, None, false).unwrap();
        assert_eq!(primary_only.area, area(0, 0, 2560, 1392));
        assert_eq!(primary_only.displays.len(), 1);
    }

    #[test]
    fn displays_left_of_and_above_the_primary_give_negative_origins() {
        let left = vec![
            display(
                "p",
                true,
                1.0,
                area(0, 0, 1920, 1080),
                area(0, 0, 1920, 1040),
            ),
            display(
                "l",
                false,
                1.0,
                area(-2560, -200, 2560, 1440),
                area(-2560, -200, 2560, 1400),
            ),
        ];
        let layout = layout_from(left, true, None, false).unwrap();
        assert_eq!(layout.area, area(-2560, -200, 4480, 1400));
        let (size, screens) = screens_css(&layout, frame_of(&layout, 1.0));
        assert_eq!(
            size,
            SizeCss {
                width: 4480.0,
                height: 1400.0
            }
        );
        // In CSS px everything is relative to the box: nothing negative.
        assert_eq!(
            screens[0].work_area,
            RectCss {
                x: 2560.0,
                y: 200.0,
                width: 1920.0,
                height: 1040.0
            }
        );
        assert_eq!(
            screens[1].work_area,
            RectCss {
                x: 0.0,
                y: 0.0,
                width: 2560.0,
                height: 1400.0
            }
        );
    }

    #[test]
    fn stacked_portrait_and_side_or_top_taskbars() {
        // A display above the primary with its taskbar on top, and a portrait one
        // to the right with its taskbar on the left.
        let displays = vec![
            display(
                "p",
                true,
                1.0,
                area(0, 0, 1920, 1080),
                area(0, 0, 1920, 1040),
            ),
            display(
                "top",
                false,
                1.0,
                area(0, -1080, 1920, 1080),
                area(0, -1040, 1920, 1040),
            ),
            display(
                "portrait",
                false,
                1.0,
                area(1920, -500, 1080, 1920),
                area(1980, -500, 1020, 1920),
            ),
        ];
        let layout = layout_from(displays, true, None, false).unwrap();
        assert_eq!(layout.area, area(0, -1040, 3000, 2460));
        let ids: Vec<&str> = layout.displays.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["p", "top", "portrait"]);
        let (_, screens) = screens_css(&layout, frame_of(&layout, 1.0));
        // Floors are each work area's bottom edge.
        let floors: Vec<f64> = screens
            .iter()
            .map(|s| s.work_area.y + s.work_area.height)
            .collect();
        assert_eq!(floors, [2080.0, 1040.0, 2460.0]);
        // The top display's taskbar (its first 40 px) lies above its work area.
        assert_eq!(screens[1].bounds.y, -40.0);
        assert_eq!(screens[1].work_area.y, 0.0);
        // The portrait display's left taskbar is outside its work area.
        assert_eq!(screens[2].work_area.x - screens[2].bounds.x, 60.0);
    }

    #[test]
    fn mixed_scaling_uses_the_window_scale_everywhere() {
        // Laptop at 200% (primary) and a monitor at 100% to its right.
        let displays = vec![
            display(
                "laptop",
                true,
                2.0,
                area(0, 0, 2880, 1800),
                area(0, 0, 2880, 1704),
            ),
            display(
                "monitor",
                false,
                1.0,
                area(2880, 0, 2560, 1440),
                area(2880, 0, 2560, 1392),
            ),
        ];
        let layout = layout_from(displays, true, None, false).unwrap();
        assert_eq!(layout.area, area(0, 0, 5440, 1704));
        // The window takes the scale of the display it overlaps most (the laptop).
        let (size, screens) = screens_css(&layout, frame_of(&layout, 2.0));
        assert_eq!(
            size,
            SizeCss {
                width: 2720.0,
                height: 852.0
            }
        );
        assert_eq!(screens[0].work_area.y + screens[0].work_area.height, 852.0);
        assert_eq!(
            screens[1].work_area,
            RectCss {
                x: 1440.0,
                y: 0.0,
                width: 1280.0,
                height: 696.0
            }
        );
        assert_eq!(screens[1].scale, 1.0);
        // Fractional scales give fractional floors.
        let (_, at_125) = screens_css(&layout, frame_of(&layout, 1.25));
        assert_eq!(at_125[1].work_area.height, 1113.6);
    }

    #[test]
    fn remap_keeps_points_where_they_were() {
        let before = Frame {
            x: 0,
            y: 0,
            width: 2560,
            height: 1392,
            scale: 1.0,
        };
        // A display was added on the left, and the window is now at 150%.
        let after = Frame {
            x: -1920,
            y: 0,
            width: 4480,
            height: 1392,
            scale: 1.5,
        };
        let remap = Remap::between(before, after);
        let (x, y) = (100.0, 1392.0);
        let physical = (
            x * before.scale + f64::from(before.x),
            y * before.scale + f64::from(before.y),
        );
        let mapped = (x * remap.k + remap.dx, y * remap.k + remap.dy);
        let back = (
            mapped.0 * after.scale + f64::from(after.x),
            mapped.1 * after.scale + f64::from(after.y),
        );
        assert!((back.0 - physical.0).abs() < 1e-9 && (back.1 - physical.1).abs() < 1e-9);
        assert_eq!(Remap::between(before, before), Remap::IDENTITY);
    }

    #[test]
    fn mirrored_empty_and_unflagged_displays() {
        let displays = vec![
            display(
                "a",
                false,
                1.0,
                area(0, 0, 1920, 1080),
                area(0, 0, 1920, 1040),
            ),
            display(
                "mirror",
                false,
                1.0,
                area(0, 0, 1920, 1080),
                area(0, 0, 1920, 1040),
            ),
            display("off", false, 1.0, area(5000, 0, 0, 0), area(5000, 0, 0, 0)),
            // A display that reports no work area uses its bounds.
            display("b", false, 1.0, area(1920, 0, 1920, 1080), area(0, 0, 0, 0)),
        ];
        let layout = layout_from(displays, true, None, false).unwrap();
        let ids: Vec<&str> = layout.displays.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
        assert!(layout.displays[0].primary && !layout.displays[1].primary);
        assert_eq!(layout.area, area(0, 0, 3840, 1080));
        assert_eq!(layout_from(vec![], true, None, false), None);
    }

    #[test]
    fn too_wide_falls_back_to_the_primary_display() {
        let displays: Vec<Display> = (0..5)
            .map(|i| {
                let a = area(i * 3840, 0, 3840, 2160);
                display(&format!("d{i}"), i == 0, 1.0, a, a)
            })
            .collect();
        let layout = layout_from(displays, true, None, false).unwrap();
        assert_eq!(layout.area, area(0, 0, 3840, 2160));
        assert_eq!(layout.displays.len(), 1);
    }

    #[test]
    fn full_monitor_covers_the_primary_bounds_as_one_screen() {
        // Whatever other displays exist (and even with the strip set), the dev
        // switch covers the primary's whole bounds, taskbar included.
        for (span, strip) in [(true, None), (false, None), (true, Some(300.0))] {
            let layout = layout_from(two_displays(), span, strip, true).unwrap();
            assert_eq!(layout.area, area(0, 0, 2560, 1440));
            assert_eq!(layout.displays.len(), 1);
            let primary = &layout.displays[0];
            assert!(primary.primary);
            assert_eq!(primary.work, primary.bounds);
            let (size, screens) = screens_css(&layout, frame_of(&layout, 1.0));
            assert_eq!(
                size,
                SizeCss {
                    width: 2560.0,
                    height: 1440.0
                }
            );
            // The floor is the display's bottom edge, as with an auto-hidden taskbar.
            assert_eq!(screens[0].work_area, screens[0].bounds);
            assert_eq!(screens[0].work_area.height, 1440.0);
        }
    }

    #[test]
    fn strip_keeps_the_floor_line_and_only_applies_to_one_display() {
        let work = area(0, 0, 2560, 1392);
        assert_eq!(bottom_strip(work, 300.0, 1.0), area(0, 1092, 2560, 300));
        // CSS px are scaled to physical px.
        assert_eq!(bottom_strip(work, 300.0, 1.5), area(0, 942, 2560, 450));
        // Never taller than the work area, never empty.
        assert_eq!(bottom_strip(work, 5000.0, 1.0), work);
        assert_eq!(bottom_strip(work, 0.2, 1.0), area(0, 1391, 2560, 1));
        // Monitors left of or below the primary one.
        let offset = area(-1920, 100, 1920, 1000);
        assert_eq!(
            bottom_strip(offset, 200.0, 1.0),
            area(-1920, 900, 1920, 200)
        );

        let one = vec![two_displays().remove(1)];
        assert_eq!(
            layout_from(one, true, Some(300.0), false).unwrap().area,
            area(0, 1092, 2560, 300)
        );
        // With several displays the strip is ignored.
        assert_eq!(
            layout_from(two_displays(), true, Some(300.0), false)
                .unwrap()
                .area,
            area(0, 0, 4480, 1392)
        );
    }
}
