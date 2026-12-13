//! Friends: people whose voiceprints may name their lines in your meetings (and yours in theirs).
//! Added by username or by your link; a request is accepted or declined by the other side.
use mera_client::dto::Friend;

#[derive(Default)]
pub struct Friends {
    pub list: Option<Vec<Friend>>,
    /// asking whether to unfriend (or take a request back)
    pub confirm_remove: Option<String>,
    pub qr_open: bool,
    pub busy: bool,
    /// text for the username field
    pub fill: Option<String>,
}

impl Friends {
    /// Requests to you first, then friends, then yours waiting.
    pub fn sorted(&self) -> Vec<&Friend> {
        let order = |s: &str| match s {
            "incoming" => 0,
            "accepted" => 1,
            _ => 2,
        };
        let mut v: Vec<&Friend> = self.list.iter().flatten().collect();
        v.sort_by_key(|f| order(&f.status));
        v
    }
    pub fn incoming(&self) -> usize {
        self.list.iter().flatten().filter(|f| f.status == "incoming").count()
    }
}

/// The link that adds you (the web app opens it as an invite).
pub fn share_link(server: &str, username: &str) -> String {
    format!("{}/add/{username}", server.trim_end_matches('/'))
}

/// What was typed, as a username: "@Bob " → "bob"; a pasted link to someone works too.
pub fn username(typed: &str) -> Option<String> {
    let s = typed.trim();
    let s = s.rsplit_once("/add/").map(|(_, u)| u).unwrap_or(s);
    let s = s.trim_start_matches('@').trim_end_matches('/').trim().to_lowercase();
    (!s.is_empty() && !s.contains(char::is_whitespace)).then_some(s)
}

/// The link as a QR code: a PNG, dark on white, `px` pixels a module with a quiet border.
pub fn qr_png(text: &str, px: u32) -> Option<Vec<u8>> {
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    let n = code.width() as u32;
    let quiet = 2;
    let side = (n + 2 * quiet) * px;
    let colors = code.to_colors();
    let img = image::GrayImage::from_fn(side, side, |x, y| {
        let (mx, my) = (x / px, y / px);
        let dark = mx >= quiet && my >= quiet && mx < n + quiet && my < n + quiet && colors[((my - quiet) * n + (mx - quiet)) as usize] == qrcode::Color::Dark;
        image::Luma([if dark { 20 } else { 255 }])
    });
    let mut out = std::io::Cursor::new(vec![]);
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn friend(id: &str, status: &str) -> Friend {
        Friend { user_id: id.into(), status: status.into(), ..Default::default() }
    }

    #[test]
    fn requests_to_you_come_first() {
        let f = Friends { list: Some(vec![friend("a", "outgoing"), friend("b", "accepted"), friend("c", "incoming")]), ..Default::default() };
        assert_eq!(f.sorted().iter().map(|f| f.user_id.as_str()).collect::<Vec<_>>(), ["c", "b", "a"]);
        assert_eq!(f.incoming(), 1);
    }

    #[test]
    fn a_username_is_read_from_what_is_typed_or_pasted() {
        assert_eq!(username(" @Bob ").as_deref(), Some("bob"));
        assert_eq!(username("https://mera.example.com/add/ann_2/").as_deref(), Some("ann_2"));
        assert_eq!(username("  @ "), None);
        assert_eq!(username("two words"), None);
        assert_eq!(share_link("http://h:1/", "me"), "http://h:1/add/me");
    }

    #[test]
    fn the_qr_code_is_a_square_png_with_a_quiet_border() {
        let png = qr_png("https://mera.example.com/add/yuankai", 4).unwrap();
        let img = image::load_from_memory(&png).unwrap().to_luma8();
        assert_eq!(img.width(), img.height());
        assert_eq!(img.width() % 4, 0);
        // the corner is quiet (white); the finder pattern starts dark just inside it
        assert_eq!(img.get_pixel(0, 0)[0], 255);
        assert_eq!(img.get_pixel(8, 8)[0], 20);
        // it reads back as the same modules
        let n = qrcode::QrCode::new(b"https://mera.example.com/add/yuankai").unwrap().width() as u32;
        assert_eq!(img.width(), (n + 4) * 4);
    }
}
