//! Reference files: only their text goes to the server, read here as the web app reads it in the
//! browser. Markdown, plain text, CSV, JSON and PDF.
use mera_client::dto::NewFile;
use std::path::Path;

/// The file types the picker offers.
pub const EXTENSIONS: [&str; 6] = ["md", "markdown", "txt", "csv", "json", "pdf"];
/// The server takes at most this much text per file.
pub const MAX_CHARS: usize = 2_000_000;

pub fn read(path: &Path) -> Result<NewFile, String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let (mime, text) = match ext.as_str() {
        "pdf" => {
            let bytes = std::fs::read(path).map_err(|e| format!("{name}: {e}"))?;
            ("application/pdf", pdf_extract::extract_text_from_mem(&bytes).map_err(|e| format!("{name}: {e}"))?)
        }
        "md" | "markdown" => ("text/markdown", text_of(path, &name)?),
        "csv" => ("text/csv", text_of(path, &name)?),
        "json" => ("application/json", text_of(path, &name)?),
        "txt" => ("text/plain", text_of(path, &name)?),
        _ => return Err(format!("{name}: only {} files", EXTENSIONS.join(", "))),
    };
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err(format!("{name}: no text in it"));
    }
    if text.chars().count() > MAX_CHARS {
        return Err(format!("{name}: more than {MAX_CHARS} characters"));
    }
    Ok(NewFile { name, mime: mime.to_owned(), text })
}

fn text_of(path: &Path, name: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{name}: {e}"))?;
    String::from_utf8(bytes).map_err(|_| format!("{name}: not UTF-8 text"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_files_are_read_with_their_type() {
        let d = tempfile::tempdir().unwrap();
        let w = |n: &str, s: &[u8]| {
            let p = d.path().join(n);
            std::fs::write(&p, s).unwrap();
            p
        };
        let f = read(&w("報價.md", "# 價格\n\n每席 NT$300\n".as_bytes())).unwrap();
        assert_eq!((f.name.as_str(), f.mime.as_str(), f.text.as_str()), ("報價.md", "text/markdown", "# 價格\n\n每席 NT$300"));
        assert_eq!(read(&w("a.CSV", b"a,b\n1,2")).unwrap().mime, "text/csv");
        assert_eq!(read(&w("a.json", b"{\"x\":1}")).unwrap().mime, "application/json");
        assert!(read(&w("empty.txt", b"  \n")).unwrap_err().contains("no text"));
        assert!(read(&w("bin.txt", &[0xff, 0xfe, 0x00])).unwrap_err().contains("UTF-8"));
        assert!(read(&w("deck.pptx", b"x")).unwrap_err().contains("only"));
        assert!(read(&d.path().join("missing.md")).is_err());
    }

    #[test]
    fn a_pdfs_text_is_read() {
        // a one-page PDF with "Hello Mera" in it
        let pdf = minimal_pdf("Hello Mera");
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("brief.pdf");
        std::fs::write(&p, pdf).unwrap();
        let f = read(&p).unwrap();
        assert_eq!(f.mime, "application/pdf");
        assert!(f.text.contains("Hello Mera"), "{:?}", f.text);
        std::fs::write(&p, b"%PDF-1.4 broken").unwrap();
        assert!(read(&p).is_err());
    }

    fn minimal_pdf(text: &str) -> Vec<u8> {
        let stream = format!("BT /F1 24 Tf 72 720 Td ({text}) Tj ET");
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_owned(),
            format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
        ];
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = vec![];
        for (i, o) in objs.iter().enumerate() {
            offsets.push(out.len());
            out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for o in offsets {
            out.extend(format!("{o:010} 00000 n \n").as_bytes());
        }
        out.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objs.len() + 1).as_bytes());
        out
    }
}
