//! The window frame where the app has to draw its own (GNOME on Wayland gives apps no title bar):
//! a title bar to drag (double-click maximizes), minimize / maximize / close, edges to resize, a
//! shadow and rounded corners. Where the window system draws the frame, the content is used as is.
use super::theme::Tokens;
use gpui::{
    AnyElement, App, BoxShadow, CursorStyle, Decorations, HitboxBehavior, Hsla, IntoElement, MouseButton, Pixels, Point, ResizeEdge, Size, Window, canvas, div, point, prelude::*, px,
};

/// how far outside the visible window the resize edges and shadow reach
pub const INSET: f32 = 10.;
const RADIUS: f32 = 12.;
pub const TITLE_BAR: f32 = 36.;

/// Which edge or corner a pointer at `pos` resizes, in a window of `size` with `inset` around it.
pub fn resize_edge(pos: Point<Pixels>, inset: Pixels, size: Size<Pixels>) -> Option<ResizeEdge> {
    let (top, bottom) = (pos.y < inset, pos.y > size.height - inset);
    let (left, right) = (pos.x < inset, pos.x > size.width - inset);
    Some(match (top, bottom, left, right) {
        (true, _, true, _) => ResizeEdge::TopLeft,
        (true, _, _, true) => ResizeEdge::TopRight,
        (_, true, true, _) => ResizeEdge::BottomLeft,
        (_, true, _, true) => ResizeEdge::BottomRight,
        (true, ..) => ResizeEdge::Top,
        (_, true, ..) => ResizeEdge::Bottom,
        (_, _, true, _) => ResizeEdge::Left,
        (_, _, _, true) => ResizeEdge::Right,
        _ => return None,
    })
}

fn cursor(edge: ResizeEdge) -> CursorStyle {
    match edge {
        ResizeEdge::Top | ResizeEdge::Bottom => CursorStyle::ResizeUpDown,
        ResizeEdge::Left | ResizeEdge::Right => CursorStyle::ResizeLeftRight,
        ResizeEdge::TopLeft | ResizeEdge::BottomRight => CursorStyle::ResizeUpLeftDownRight,
        ResizeEdge::TopRight | ResizeEdge::BottomLeft => CursorStyle::ResizeUpRightDownLeft,
    }
}

/// A title-bar button: a small square with a drawn glyph (no icon font needed).
fn control(id: &'static str, glyph: impl IntoElement, tk: &Tokens, on: impl Fn(&mut Window, &mut App) + 'static) -> impl IntoElement {
    div()
        .id(id)
        .size(px(28.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(6.))
        .hover({
            let soft = tk.soft;
            move |s| s.bg(soft)
        })
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(move |_, w, cx| on(w, cx))
        .child(glyph)
}

fn line(w: f32, h: f32, tk: &Tokens) -> gpui::Div {
    div().w(px(w)).h(px(h)).bg(tk.ink)
}

/// The draggable bar with the window buttons. `title` sits on the left; `on_close` runs for ×.
pub fn title_bar(window: &Window, tk: &Tokens, title: impl IntoElement, on_close: impl Fn(&mut Window, &mut App) + 'static) -> impl IntoElement {
    let controls = window.window_controls();
    let maximized = window.is_maximized();
    div()
        .id("title-bar")
        .h(px(TITLE_BAR))
        .flex_none()
        .flex()
        .items_center()
        .justify_between()
        .pl(px(16.))
        .pr(px(6.))
        .on_mouse_down(MouseButton::Left, |e, w, _| {
            if e.click_count == 2 {
                w.zoom_window();
            } else {
                w.start_window_move();
            }
        })
        .on_mouse_down(MouseButton::Right, |e, w, _| w.show_window_menu(e.position))
        .child(div().text_size(px(12.)).text_color(tk.muted).child(title))
        .child(
            div()
                .flex()
                .gap(px(2.))
                .when(controls.minimize, |d| d.child(control("minimize", line(10., 1.5, tk).mt(px(6.)), tk, |w, _| w.minimize_window())))
                .when(controls.maximize, |d| {
                    let glyph = div().size(px(10.)).border_1().border_color(tk.ink).when(maximized, |d| d.size(px(8.)));
                    d.child(control("maximize", glyph, tk, |w, _| w.zoom_window()))
                })
                .child(control("close", div().text_size(px(15.)).text_color(tk.ink).child("✕"), tk, on_close)),
        )
}

/// How this window is framed. `MERA_DRAW_FRAME=1` makes the app draw its frame anyway (to see it on
/// a desktop that frames windows itself, or on Xvfb).
fn decorations(window: &Window) -> Decorations {
    match window.window_decorations() {
        Decorations::Server if std::env::var_os("MERA_DRAW_FRAME").is_some() => Decorations::Client { tiling: Default::default() },
        d => d,
    }
}

/// Wrap a window's content in the frame the app draws, when it has to draw one.
pub fn frame(window: &mut Window, tk: &Tokens, content: impl IntoElement) -> AnyElement {
    let Decorations::Client { tiling } = decorations(window) else {
        window.set_client_inset(px(0.));
        return content.into_any_element();
    };
    let inset = px(INSET);
    window.set_client_inset(inset);
    let line = tk.line;
    div()
        .id("frame")
        .size_full()
        .when(!tiling.top, |d| d.pt(inset))
        .when(!tiling.bottom, |d| d.pb(inset))
        .when(!tiling.left, |d| d.pl(inset))
        .when(!tiling.right, |d| d.pr(inset))
        // the edges resize (cursor shows how)
        .child(
            canvas(
                |_, window, _| window.insert_hitbox(gpui::Bounds::new(point(px(0.), px(0.)), window.window_bounds().get_bounds().size), HitboxBehavior::Normal),
                move |_, hitbox, window, _| {
                    let size = window.window_bounds().get_bounds().size;
                    if let Some(edge) = resize_edge(window.mouse_position(), inset, size) {
                        window.set_cursor_style(cursor(edge), &hitbox);
                    }
                },
            )
            .size_full()
            .absolute(),
        )
        .on_mouse_move(|_, w, _| w.refresh())
        .on_mouse_down(MouseButton::Left, move |e, w, _| {
            if let Some(edge) = resize_edge(e.position, inset, w.window_bounds().get_bounds().size) {
                w.start_window_resize(edge);
            }
        })
        .child(
            div()
                .size_full()
                .overflow_hidden()
                .cursor(CursorStyle::Arrow)
                .on_mouse_move(|_, _, cx| cx.stop_propagation())
                .border_color(line)
                .bg(tk.surface)
                .when(!tiling.top, |d| d.border_t_1())
                .when(!tiling.bottom, |d| d.border_b_1())
                .when(!tiling.left, |d| d.border_l_1())
                .when(!tiling.right, |d| d.border_r_1())
                .when(!(tiling.top || tiling.left), |d| d.rounded_tl(px(RADIUS)))
                .when(!(tiling.top || tiling.right), |d| d.rounded_tr(px(RADIUS)))
                .when(!(tiling.bottom || tiling.left), |d| d.rounded_bl(px(RADIUS)))
                .when(!(tiling.bottom || tiling.right), |d| d.rounded_br(px(RADIUS)))
                .when(!tiling.is_tiled(), |d| d.shadow(vec![BoxShadow::new(px(0.), px(2.), Hsla { h: 0., s: 0., l: 0., a: 0.25 }).blur_radius(inset / 2.)]))
                .child(content),
        )
        .into_any_element()
}

/// Whether the app draws its own title bar in this window.
pub fn draws_title_bar(window: &Window) -> bool {
    matches!(decorations(window), Decorations::Client { .. })
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    #[test]
    fn edges_and_corners_resize_and_the_middle_does_not() {
        let s = size(px(440.), px(600.));
        let i = px(INSET);
        let at = |x: f32, y: f32| resize_edge(point(px(x), px(y)), i, s);
        assert_eq!(at(2., 2.), Some(ResizeEdge::TopLeft));
        assert_eq!(at(438., 598.), Some(ResizeEdge::BottomRight));
        assert_eq!(at(438., 2.), Some(ResizeEdge::TopRight));
        assert_eq!(at(2., 598.), Some(ResizeEdge::BottomLeft));
        assert_eq!(at(200., 3.), Some(ResizeEdge::Top));
        assert_eq!(at(200., 595.), Some(ResizeEdge::Bottom));
        assert_eq!(at(4., 300.), Some(ResizeEdge::Left));
        assert_eq!(at(436., 300.), Some(ResizeEdge::Right));
        // just inside the frame: the title bar and content, not a resize
        assert_eq!(at(200., 12.), None);
        assert_eq!(at(12., 300.), None);
    }
}
