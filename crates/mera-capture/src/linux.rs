use crate::{Chunk, Sources};
use mera_audio::{MIC, Pcm16Decoder, SYSTEM};
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread;

fn pactl(arg: &str) -> Option<String> {
    let out = Command::new("pactl").arg(arg).output().ok()?;
    let s = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (out.status.success() && !s.is_empty()).then_some(s)
}

/// `parec` already resamples and down-mixes to what we want, so no Resampler on Linux.
fn parec(device: &str, source: usize, tx: Sender<Chunk>) -> Result<Child, String> {
    let mut child = Command::new("parec")
        .args(["--device", device, "--format=s16le", "--rate=16000", "--channels=1", "--raw", "--latency-msec=40"])
        .arg(format!("--client-name=Mera ({})", if source == SYSTEM { "system audio" } else { "microphone" }))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("parec: {e} (install pulseaudio-utils)"))?;
    let mut out = child.stdout.take().unwrap();
    thread::Builder::new()
        .name(format!("mera-parec-{source}"))
        .spawn(move || {
            let mut dec = Pcm16Decoder::default();
            let mut buf = [0u8; 3200];
            let error = loop {
                match out.read(&mut buf) {
                    Ok(0) => break None,
                    Ok(n) => {
                        if tx.send(Chunk::Samples { source, samples: dec.decode(&buf[..n]) }).is_err() {
                            return;
                        }
                    }
                    Err(e) => break Some(e.to_string()),
                }
            };
            let _ = tx.send(Chunk::Closed { source, error });
        })
        .expect("spawn parec reader");
    Ok(child)
}

/// `system`: also record what plays (the default sink's monitor); false for the microphone alone.
pub fn start(tx: Sender<Chunk>, system: bool) -> Result<(Sources, Box<dyn FnMut() + Send>), String> {
    let monitor = pactl("get-default-sink").map(|s| format!("{s}.monitor")).unwrap_or_else(|| "@DEFAULT_MONITOR@".into());
    let mic = pactl("get-default-source").unwrap_or_else(|| "@DEFAULT_SOURCE@".into());
    let sys = if system { parec(&monitor, SYSTEM, tx.clone()) } else { Err("not asked for".into()) };
    let mic = parec(&mic, MIC, tx);
    let sources = Sources { system: sys.is_ok(), mic: mic.is_ok() };
    if !sources.system && !sources.mic {
        return Err(mic.err().or(if system { sys.err() } else { None }).unwrap_or_default());
    }
    let children: Arc<Mutex<Vec<Child>>> = Arc::new(Mutex::new([sys.ok(), mic.ok()].into_iter().flatten().collect()));
    Ok((
        sources,
        Box::new(move || {
            for c in children.lock().unwrap().iter_mut() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }),
    ))
}
