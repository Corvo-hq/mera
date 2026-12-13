//! Mera's icon (A, the same as the web app's) for the tray.
const PNG_32: &[u8] = include_bytes!("../../web/public/favicon-32.png");

/// The 32×32 icon as RGBA.
pub fn rgba_32() -> Option<(u32, u32, Vec<u8>)> {
    decode(PNG_32)
}

#[cfg(target_os = "linux")]
pub fn tray_icon() -> Option<ksni::Icon> {
    let (w, h, rgba) = rgba_32()?;
    // StatusNotifierItem wants ARGB32, network byte order
    let data = rgba.chunks_exact(4).flat_map(|p| [p[3], p[0], p[1], p[2]]).collect();
    Some(ksni::Icon { width: w as i32, height: h as i32, data })
}

pub fn decode(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = dec.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    buf.truncate(info.buffer_size());
    (info.color_type == png::ColorType::Rgba).then_some((info.width, info.height, buf))
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_bundled_icon_decodes_to_32x32_rgba() {
        let (w, h, px) = super::rgba_32().unwrap();
        assert_eq!((w, h, px.len()), (32, 32, 32 * 32 * 4));
    }
}
