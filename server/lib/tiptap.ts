import { getSchema } from '@tiptap/core';
import { DOMParser as ProseMirrorDOMParser } from '@tiptap/pm/model';
import { JSDOM } from 'jsdom';
import sanitizeHtml from 'sanitize-html';
import { buildBaseExtensions } from '../../shared/tiptapExtensions.js';

export const DEFAULT_EMPTY_DOC: Record<string, unknown> = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

const MAX_CONTENT_JSON_BYTES = 2 * 1024 * 1024; // 2 MB

const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

function sanitizeTiptapNode(node: unknown, depth = 0): Record<string, unknown> {
  if (depth > 40) {
    throw new Error('Document structure exceeds maximum nesting depth');
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new Error('Invalid document node structure');
  }

  const record = node as Record<string, unknown>;
  if (typeof record.type !== 'string' || record.type.length === 0 || record.type.length > 64) {
    throw new Error('Invalid or missing node type');
  }

  const sanitized: Record<string, unknown> = { type: record.type };

  if (record.attrs && typeof record.attrs === 'object' && !Array.isArray(record.attrs)) {
    sanitized.attrs = { ...(record.attrs as Record<string, unknown>) };
  }

  if (typeof record.text === 'string') {
    sanitized.text = record.text;
  }

  if (Array.isArray(record.marks)) {
    sanitized.marks = record.marks
      .filter(
        (m): m is Record<string, unknown> =>
          Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).type === 'string')
      )
      .map((mark) => {
        if (mark.type === 'link') {
          const attrs = (
            mark.attrs && typeof mark.attrs === 'object'
              ? { ...(mark.attrs as Record<string, unknown>) }
              : {}
          ) as Record<string, unknown>;
          const href = typeof attrs.href === 'string' ? attrs.href : '';
          if (!isSafeHref(href)) {
            return null;
          }
          return {
            type: 'link',
            attrs: {
              href: href.trim(),
              target: '_blank',
              rel: 'noopener noreferrer nofollow',
            },
          };
        }
        return mark;
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
  }

  if (Array.isArray(record.content)) {
    sanitized.content = record.content.map((child) => sanitizeTiptapNode(child, depth + 1));
  }

  return sanitized;
}

export function validateAndSanitizeTiptapDoc(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('content_json must be a valid Tiptap document object');
  }

  const raw = input as Record<string, unknown>;
  if (raw.type !== 'doc') {
    throw new Error('content_json root node must have type "doc"');
  }

  const serializedSize = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  if (serializedSize > MAX_CONTENT_JSON_BYTES) {
    throw new Error('Document content exceeds maximum allowed size');
  }

  const sanitized = sanitizeTiptapNode(raw, 0);
  if (!Array.isArray(sanitized.content) || sanitized.content.length === 0) {
    sanitized.content = [{ type: 'paragraph' }];
  }
  return sanitized;
}

const serverSchema = getSchema(buildBaseExtensions({ resizableTables: false }));

export function sanitizeImportedHtml(rawHtml: string): string {
  return sanitizeHtml(rawHtml, {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'br',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'del',
      'ul',
      'ol',
      'li',
      'blockquote',
      'code',
      'pre',
      'hr',
      'a',
      'div',
      'aside',
      'table',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
      'colgroup',
      'col',
    ],
    allowedAttributes: {
      a: ['href', 'title'],
      div: ['data-type'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    disallowedTagsMode: 'discard',
    transformTags: {
      h4: 'h3',
      h5: 'h3',
      h6: 'h3',
      div: (tagName, attribs): sanitizeHtml.Tag => {
        if (attribs['data-type'] === 'callout-box') {
          return {
            tagName: 'div',
            attribs: { 'data-type': 'callout-box' },
          };
        }
        return {
          tagName: 'div',
          attribs: {} as sanitizeHtml.Attributes,
        };
      },
      a: (tagName, attribs): sanitizeHtml.Tag => {
        const href = attribs.href || '';
        if (!isSafeHref(href)) {
          return { tagName: 'span', attribs: {} as sanitizeHtml.Attributes };
        }
        return {
          tagName,
          attribs: {
            href: href.trim(),
            rel: 'noopener noreferrer nofollow',
            target: '_blank',
          },
        };
      },
    },
  });
}

export function htmlToTiptapJson(rawHtml: string): Record<string, unknown> {
  const cleanHtml = sanitizeImportedHtml(rawHtml);
  const dom = new JSDOM(`<!doctype html><html><body>${cleanHtml}</body></html>`);
  const parsed = ProseMirrorDOMParser.fromSchema(serverSchema).parse(dom.window.document.body);
  const json = parsed.toJSON() as Record<string, unknown>;
  return validateAndSanitizeTiptapDoc(json);
}

export function plainTextToTiptapJson(text: string): Record<string, unknown> {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) {
    return structuredClone(DEFAULT_EMPTY_DOC);
  }

  const blocks = normalized.split(/\n{2,}/);
  const content = blocks.map((block) => {
    const lines = block.split('\n');
    const inlineContent: Array<Record<string, unknown>> = [];
    lines.forEach((line, index) => {
      if (line.length > 0) {
        inlineContent.push({ type: 'text', text: line });
      }
      if (index < lines.length - 1) {
        inlineContent.push({ type: 'hardBreak' });
      }
    });
    return inlineContent.length > 0
      ? { type: 'paragraph', content: inlineContent }
      : { type: 'paragraph' };
  });

  return validateAndSanitizeTiptapDoc({
    type: 'doc',
    content: content.length > 0 ? content : [{ type: 'paragraph' }],
  });
}
