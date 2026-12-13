//! A profile picture: PNG, JPEG or WebP up to 4 MB, cut square from the middle and made 256 px, as
//! the data URL the server keeps (as the web app does).
use std::path::Path;

pub const MAX_BYTES: u64 = 4 * 1024 * 1024;
pub const SIZE: u32 = 256;

pub fn data_url(path: &Path) -> Result<String, String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    if !["png", "jpg", "jpeg", "webp"].contains(&ext.as_str()) {
        return Err(crate::i18n::t("profile.avatarType"));
    }
    if std::fs::metadata(path).map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err(crate::i18n::t("profile.avatarSize"));
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    from_bytes(&bytes)
}

pub fn from_bytes(bytes: &[u8]) -> Result<String, String> {
    let img = image::load_from_memory(bytes).map_err(|_| crate::i18n::t("profile.avatarType"))?;
    let side = img.width().min(img.height());
    let square = img.crop_imm((img.width() - side) / 2, (img.height() - side) / 2, side, side);
    let small = square.resize_exact(SIZE, SIZE, image::imageops::FilterType::Lanczos3);
    let mut png = std::io::Cursor::new(vec![]);
    small.write_to(&mut png, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", mera_client::enroll::base64(png.get_ref())))
}

/// The picture's bytes from a data URL the server gave back (to show it).
pub fn decode(url: &str) -> Option<(image::ImageFormat, Vec<u8>)> {
    let (head, data) = url.split_once(";base64,")?;
    let format = match head.strip_prefix("data:image/")? {
        "png" => image::ImageFormat::Png,
        "jpeg" => image::ImageFormat::Jpeg,
        "webp" => image::ImageFormat::WebP,
        _ => return None,
    };
    Some((format, unbase64(data)?))
}

fn unbase64(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let s = s.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    for chunk in s.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        out.extend_from_slice(&n.to_be_bytes()[1..chunk.len()]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, _| if x < w / 2 { image::Rgb([255, 0, 0]) } else { image::Rgb([0, 0, 255]) });
        let mut out = std::io::Cursor::new(vec![]);
        image::DynamicImage::ImageRgb8(img).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn a_picture_becomes_a_small_square_png_the_server_takes() {
        let url = from_bytes(&png(800, 400)).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(url.len() < 700_000, "under the server's limit");
        let (format, bytes) = decode(&url).unwrap();
        assert_eq!(format, image::ImageFormat::Png);
        let back = image::load_from_memory(&bytes).unwrap();
        assert_eq!((back.width(), back.height()), (SIZE, SIZE));
        // cut from the middle: both halves are still there
        let rgb = back.to_rgb8();
        assert_eq!(rgb.get_pixel(10, 128)[0], 255);
        assert_eq!(rgb.get_pixel(245, 128)[2], 255);
    }

    #[test]
    fn other_files_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.gif");
        std::fs::write(&p, b"GIF89a").unwrap();
        assert!(data_url(&p).is_err());
        let p = dir.path().join("broken.png");
        std::fs::write(&p, b"not a png").unwrap();
        assert!(data_url(&p).is_err());
    }

    #[test]
    fn base64_round_trips() {
        for raw in [&b""[..], b"f", b"fo", b"foo", b"foob", &[0xfb, 0xff, 0x00, 0x10]] {
            assert_eq!(unbase64(&mera_client::enroll::base64(raw)).unwrap(), raw);
        }
    }
}
