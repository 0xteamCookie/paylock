import { readFile } from 'node:fs/promises';
import { extractText, getDocumentProxy } from 'unpdf';

/** Reads the text layer of each page. hasTextLayer is false for scans (almost no text). */
export async function extractPdfText(path: string): Promise<{ pages: string[]; hasTextLayer: boolean }> {
  const buf = await readFile(path);
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];
  const chars = pages.join('').replace(/\s+/g, '').length;
  return { pages, hasTextLayer: chars >= 40 };
}
