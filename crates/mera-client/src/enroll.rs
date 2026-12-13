//! The reading guide while you record your voiceprint (`/ws/enroll`): the audio goes to the server,
//! which says back what it has heard so far, so the passage lights up as you read it. Nothing is kept
//! on the server from this socket; the voiceprint is built by a separate, consented request.
use crate::Api;
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::thread;
use tungstenite::Message;

#[derive(Debug, Clone, PartialEq)]
pub enum GuideEvent {
    /// connected; `simulated`: no recognition here, the guide follows how long you have spoken
    Ready { simulated: bool },
    /// everything heard since the passage started
    Heard(String),
    Error(String),
}

enum Cmd {
    Passage(usize),
    Audio(Vec<i16>),
}

/// A running guide. Dropping it closes the socket.
pub struct Guide {
    tx: Sender<Cmd>,
    pub events: Receiver<GuideEvent>,
}

impl Guide {
    pub fn start(api: &Api, language: &str) -> Self {
        let (tx, crx) = channel();
        let (etx, events) = channel();
        let (url, cookie) = (api.enroll_url(language), api.cookie());
        thread::Builder::new()
            .name("mera-enroll".into())
            .spawn(move || {
                if let Err(e) = run(&url, &cookie, crx, &etx) {
                    let _ = etx.send(GuideEvent::Error(e));
                }
            })
            .expect("spawn enroll guide");
        Self { tx, events }
    }
    /// Start (or restart) passage `index`: what was heard so far is forgotten.
    pub fn passage(&self, index: usize) {
        let _ = self.tx.send(Cmd::Passage(index));
    }
    pub fn audio(&self, frame: &[i16]) {
        let _ = self.tx.send(Cmd::Audio(frame.to_vec()));
    }
}

fn run(url: &url::Url, cookie: &Option<String>, commands: Receiver<Cmd>, events: &Sender<GuideEvent>) -> Result<(), String> {
    let mut ws = crate::session::connect(url, cookie)?;
    loop {
        loop {
            match commands.try_recv() {
                Ok(Cmd::Passage(i)) => ws.send(Message::text(serde_json::json!({ "type": "passage", "index": i }).to_string())).map_err(|e| e.to_string())?,
                Ok(Cmd::Audio(f)) => ws.send(Message::binary(pcm_bytes(&f))).map_err(|e| e.to_string())?,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    let _ = ws.close(None);
                    return Ok(());
                }
            }
        }
        match ws.read() {
            Ok(Message::Text(t)) => {
                if let Some(e) = parse(&t) {
                    if events.send(e).is_err() {
                        return Ok(());
                    }
                }
            }
            Ok(Message::Close(_)) => return Err("the reading guide closed".into()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn parse(text: &str) -> Option<GuideEvent> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    match v["type"].as_str()? {
        "ready" => Some(GuideEvent::Ready { simulated: v["mode"] != "asr" }),
        "heard" => Some(GuideEvent::Heard(v["text"].as_str().unwrap_or_default().to_owned())),
        "error" => Some(GuideEvent::Error(v["message"].as_str().unwrap_or_default().to_owned())),
        _ => None,
    }
}

/// Little-endian PCM16 bytes.
pub fn pcm_bytes(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

/// Standard base64 with padding.
pub fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= c.len() { A[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        // RFC 4648 test vectors: what the server's Buffer.from(…, "base64") decodes
        for (raw, enc) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(base64(raw.as_bytes()), enc);
        }
        assert_eq!(base64(&[0xfb, 0xff]), "+/8=");
    }

    #[test]
    fn samples_go_up_as_little_endian_pcm16() {
        assert_eq!(pcm_bytes(&[1, -2, 0x1234]), vec![1, 0, 0xfe, 0xff, 0x34, 0x12]);
    }

    #[test]
    fn the_guides_messages_are_read() {
        assert_eq!(parse(r#"{"type":"ready","mode":"simulated"}"#), Some(GuideEvent::Ready { simulated: true }));
        assert_eq!(parse(r#"{"type":"ready","mode":"asr"}"#), Some(GuideEvent::Ready { simulated: false }));
        assert_eq!(parse(r#"{"type":"heard","text":"早安"}"#), Some(GuideEvent::Heard("早安".into())));
        assert_eq!(parse(r#"{"type":"other"}"#), None);
        assert_eq!(parse("not json"), None);
    }
}
