// Browser-side text extraction: files never leave the browser, only their text does.
export interface ExtractedFile {
  name: string;
  mime: string;
  text: string;
}

export const ACCEPTED_FILES = ".md,.markdown,.txt,.pdf,.csv,.json";

export async function extractText(file: File): Promise<ExtractedFile> {
  const name = file.name;
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || file.type === "application/pdf") {
    const pdfjs = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages: string[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => ("str" in it ? it.str : "")).join(" "));
    }
    return { name, mime: "application/pdf", text: pages.join("\n\n") };
  }
  const text = await file.text();
  return { name, mime: file.type || (lower.endsWith(".md") ? "text/markdown" : "text/plain"), text };
}
