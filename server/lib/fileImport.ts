import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { marked } from 'marked';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { htmlToTiptapJson, plainTextToTiptapJson } from './tiptap.js';

export const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export const IMPORT_ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.docx']);
export const IMPORT_ALLOWED_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/octet-stream', // Some browsers/OS send octet-stream for .md
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

export const ATTACHMENT_ALLOWED_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.docx',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
]);
export const ATTACHMENT_ALLOWED_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/octet-stream',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/pdf',
  'image/png',
  'image/jpeg',
]);

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const V_NS = 'urn:schemas-microsoft-com:vml';
const BOX_START_MARKER = '__AJAIA_BOX_START__';
const BOX_END_MARKER = '__AJAIA_BOX_END__';

export class FileValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function resolveSafeUploadPath(uploadDir: string, storedFilename: string): string {
  const baseDir = path.resolve(uploadDir);
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  const safeName = path.basename(storedFilename);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new FileValidationError('Invalid file storage path', 400);
  }
  return resolved;
}

export function deriveTitleFromFilename(originalName: string): string {
  const base = path.basename(originalName, path.extname(originalName));
  const cleaned = base.replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N}\s.,'()-]/gu, '').trim();
  if (!cleaned) return 'Imported Document';
  return cleaned.slice(0, 140);
}

function isValidUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0x00)) {
    return false;
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function hasMagicBytes(buffer: Buffer, ext: string): boolean {
  if (ext === '.docx') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      buffer[2] === 0x03 &&
      buffer[3] === 0x04
    );
  }
  if (ext === '.pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (ext === '.txt' || ext === '.md') {
    return isValidUtf8Text(buffer);
  }
  return false;
}

export function validateAttachmentBuffer(
  originalName: string,
  mimeType: string,
  buffer: Buffer,
  maxBytes: number
): { ext: string; normalizedMime: string } {
  if (!buffer || buffer.length === 0) {
    throw new FileValidationError('Uploaded file is empty');
  }
  if (buffer.length > maxBytes) {
    throw new FileValidationError(
      `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`,
      413
    );
  }

  const ext = path.extname(originalName || '').toLowerCase();
  if (!ATTACHMENT_ALLOWED_EXTENSIONS.has(ext)) {
    throw new FileValidationError(
      'Unsupported attachment file type. Allowed: .txt, .md, .docx, .pdf, .png, .jpg'
    );
  }

  const baseMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (baseMime && !ATTACHMENT_ALLOWED_MIMES.has(baseMime)) {
    throw new FileValidationError(`Unsupported MIME type: ${baseMime}`);
  }

  if (!hasMagicBytes(buffer, ext)) {
    throw new FileValidationError('File contents do not match the declared file format');
  }

  return {
    ext,
    normalizedMime: baseMime || 'application/octet-stream',
  };
}

function createMarkerParagraph(xmlDoc: Document, markerText: string): Element {
  const p = xmlDoc.createElementNS(W_NS, 'w:p');
  const r = xmlDoc.createElementNS(W_NS, 'w:r');
  const t = xmlDoc.createElementNS(W_NS, 'w:t');
  t.textContent = markerText;
  r.appendChild(t);
  p.appendChild(r);
  return p;
}

function wrapTxbxIntoVmlPict(xmlDoc: Document, txbxContent: Element): Element {
  const pict = xmlDoc.createElementNS(W_NS, 'w:pict');
  const shape = xmlDoc.createElementNS(V_NS, 'v:shape');
  const textbox = xmlDoc.createElementNS(V_NS, 'v:textbox');
  const wrappedTxbx = xmlDoc.createElementNS(W_NS, 'w:txbxContent');

  wrappedTxbx.appendChild(createMarkerParagraph(xmlDoc, BOX_START_MARKER));
  for (const child of Array.from(txbxContent.childNodes)) {
    wrappedTxbx.appendChild(child.cloneNode(true));
  }
  wrappedTxbx.appendChild(createMarkerParagraph(xmlDoc, BOX_END_MARKER));

  textbox.appendChild(wrappedTxbx);
  shape.appendChild(textbox);
  pict.appendChild(shape);
  return pict;
}

function findElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const results: Element[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      const elLocal = el.localName || el.tagName.split(':').pop();
      if (elLocal === localName) {
        results.push(el);
      }
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child);
    }
  };
  walk(root);
  return results;
}

function isBorderedOrShadedParagraph(el: Element): boolean {
  const elLocal = el.localName || el.tagName.split(':').pop();
  if (elLocal !== 'p') return false;
  const pPr = Array.from(el.children).find(
    (c) => (c.localName || c.tagName.split(':').pop()) === 'pPr'
  );
  if (!pPr) return false;

  const pBdr = Array.from(pPr.children).find(
    (c) => (c.localName || c.tagName.split(':').pop()) === 'pBdr'
  );
  if (pBdr && pBdr.children.length > 0) {
    return true;
  }

  const shd = Array.from(pPr.children).find(
    (c) => (c.localName || c.tagName.split(':').pop()) === 'shd'
  );
  if (shd) {
    const fill = (shd.getAttribute('w:fill') || shd.getAttribute('fill') || '').toLowerCase();
    if (fill && fill !== 'auto' && fill !== 'ffffff') {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes Word text boxes (DrawingML wps:txbx, VML v:textbox, mc:AlternateContent)
 * and bordered/shaded paragraph boxes so mammoth extracts their full rich content
 * inside box boundary markers without dropping DrawingML boxes or duplicating fallback text.
 */
async function preprocessDocxBoxes(buffer: Buffer): Promise<Buffer> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) return buffer;

    const xmlText = await docEntry.async('string');
    const dom = new JSDOM(xmlText, { contentType: 'text/xml' });
    const xmlDoc = dom.window.document;

    let modified = false;

    // 1. Handle mc:AlternateContent containing w:txbxContent (use first txbxContent only)
    for (const alt of findElementsByLocalName(xmlDoc, 'AlternateContent')) {
      if (!alt.parentNode) continue;
      const txbxList = findElementsByLocalName(alt, 'txbxContent');
      if (txbxList.length > 0) {
        const replacement = wrapTxbxIntoVmlPict(xmlDoc, txbxList[0]);
        alt.parentNode.replaceChild(replacement, alt);
        modified = true;
      }
    }

    // 2. Handle standalone DrawingML <w:drawing> containing w:txbxContent
    for (const drawing of findElementsByLocalName(xmlDoc, 'drawing')) {
      if (!drawing.parentNode) continue;
      const txbxList = findElementsByLocalName(drawing, 'txbxContent');
      if (txbxList.length > 0) {
        const replacement = wrapTxbxIntoVmlPict(xmlDoc, txbxList[0]);
        drawing.parentNode.replaceChild(replacement, drawing);
        modified = true;
      }
    }

    // 3. Handle standalone VML <w:pict> containing w:txbxContent not yet marked
    for (const txbx of findElementsByLocalName(xmlDoc, 'txbxContent')) {
      const text = txbx.textContent || '';
      if (!text.includes(BOX_START_MARKER)) {
        txbx.insertBefore(createMarkerParagraph(xmlDoc, BOX_START_MARKER), txbx.firstChild);
        txbx.appendChild(createMarkerParagraph(xmlDoc, BOX_END_MARKER));
        modified = true;
      }
    }

    // 4. Wrap consecutive top-level bordered/shaded paragraphs in body with box markers
    const body = findElementsByLocalName(xmlDoc, 'body')[0];
    if (body) {
      const children = Array.from(body.children);
      let idx = 0;
      while (idx < children.length) {
        if (isBorderedOrShadedParagraph(children[idx])) {
          const startNode = children[idx];
          let endIdx = idx;
          while (endIdx + 1 < children.length && isBorderedOrShadedParagraph(children[endIdx + 1])) {
            endIdx += 1;
          }
          const endNode = children[endIdx];
          body.insertBefore(createMarkerParagraph(xmlDoc, BOX_START_MARKER), startNode);
          body.insertBefore(createMarkerParagraph(xmlDoc, BOX_END_MARKER), endNode.nextSibling);
          modified = true;
          idx = endIdx + 1;
        } else {
          idx += 1;
        }
      }
    }

    if (!modified) {
      return buffer;
    }

    const serialized = new dom.window.XMLSerializer().serializeToString(xmlDoc);
    zip.file('word/document.xml', serialized);
    return await zip.generateAsync({ type: 'nodebuffer' });
  } catch {
    return buffer;
  }
}

function wrapMarkedBoxesInHtml(html: string): string {
  return html
    .replace(
      /<p>\s*__AJAIA_BOX_START__\s*<\/p>([\s\S]*?)<p>\s*__AJAIA_BOX_END__\s*<\/p>/g,
      (_match, inner: string) => `<div data-type="callout-box">${inner}</div>`
    )
    .replace(/__AJAIA_BOX_START__|__AJAIA_BOX_END__/g, '');
}

function preprocessMarkdownBoxes(markdown: string): string {
  // Convert :::box ... ::: blocks into callout-box HTML wrappers around rendered inner Markdown
  return markdown.replace(
    /^:::box\s*\n([\s\S]*?)\n:::\s*$/gm,
    (_match, innerMd: string) => {
      const innerHtml = marked.parse(innerMd, { async: false, gfm: true, breaks: false }) as string;
      return `\n<div data-type="callout-box">\n${innerHtml}\n</div>\n`;
    }
  );
}

export async function parseImportedDocument(
  originalName: string,
  mimeType: string,
  buffer: Buffer,
  maxBytes: number
): Promise<{
  title: string;
  contentJson: Record<string, unknown>;
  ext: string;
  normalizedMime: string;
  warnings: string[];
}> {
  if (!buffer || buffer.length === 0) {
    throw new FileValidationError('Uploaded file is empty');
  }
  if (buffer.length > maxBytes) {
    throw new FileValidationError(
      `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`,
      413
    );
  }

  const ext = path.extname(originalName || '').toLowerCase();
  if (!IMPORT_ALLOWED_EXTENSIONS.has(ext)) {
    throw new FileValidationError('Unsupported file format. Supported formats: .txt, .md, .docx');
  }

  const baseMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (baseMime && !IMPORT_ALLOWED_MIMES.has(baseMime)) {
    throw new FileValidationError(`Unsupported MIME type: ${baseMime}`);
  }

  if (
    ext === '.docx' &&
    baseMime &&
    baseMime !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
    baseMime !== 'application/octet-stream'
  ) {
    throw new FileValidationError('Invalid MIME type for .docx file');
  }

  if (!hasMagicBytes(buffer, ext)) {
    throw new FileValidationError('File contents do not match the declared file extension');
  }

  const title = deriveTitleFromFilename(originalName);
  const warnings: string[] = [];

  if (ext === '.txt') {
    const text = buffer.toString('utf8');
    return {
      title,
      contentJson: plainTextToTiptapJson(text),
      ext,
      normalizedMime: 'text/plain',
      warnings,
    };
  }

  if (ext === '.md') {
    const markdown = preprocessMarkdownBoxes(buffer.toString('utf8'));
    const renderedHtml = marked.parse(markdown, {
      async: false,
      gfm: true,
      breaks: false,
    }) as string;
    return {
      title,
      contentJson: htmlToTiptapJson(renderedHtml),
      ext,
      normalizedMime: 'text/markdown',
      warnings,
    };
  }

  // .docx
  try {
    const preprocessedBuffer = await preprocessDocxBoxes(buffer);
    const result = await mammoth.convertToHtml(
      { buffer: preprocessedBuffer },
      {
        styleMap: [
          "p[style-name='Title'] => h1:fresh",
          "p[style-name='Heading 1'] => h1:fresh",
          "p[style-name='Heading 2'] => h2:fresh",
          "p[style-name='Heading 3'] => h3:fresh",
          'u => u',
        ],
      }
    );
    for (const msg of result.messages) {
      if (msg.type === 'warning') {
        warnings.push(msg.message);
      }
    }
    const htmlWithBoxes = wrapMarkedBoxesInHtml(result.value);
    return {
      title,
      contentJson: htmlToTiptapJson(htmlWithBoxes),
      ext,
      normalizedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      warnings,
    };
  } catch {
    throw new FileValidationError('Failed to parse .docx file. Ensure it is a valid Word document.');
  }
}

export function saveUploadedBuffer(uploadDir: string, ext: string, buffer: Buffer): string {
  const storedFilename = `${uuidv4()}${ext}`;
  const targetPath = resolveSafeUploadPath(uploadDir, storedFilename);
  fs.writeFileSync(targetPath, buffer);
  return storedFilename;
}

export function deleteStoredFile(uploadDir: string, storedFilename: string): void {
  try {
    const targetPath = resolveSafeUploadPath(uploadDir, storedFilename);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
  } catch {
    // Ignore cleanup errors
  }
}
