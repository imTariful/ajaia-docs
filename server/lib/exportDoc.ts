import PDFDocument from 'pdfkit';

interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: TiptapMark[];
  content?: TiptapNode[];
}

export function safeExportFilename(title: string, ext: 'md' | 'pdf'): string {
  const cleaned = (title || 'document')
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .trim()
    .replace(/\s+/g, '_');
  const base = cleaned.slice(0, 80) || 'document';
  return `${base}.${ext}`;
}

function serializeInlineMarkdown(nodes?: TiptapNode[]): string {
  if (!nodes || nodes.length === 0) return '';
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '  \n';
      if (node.type !== 'text') return serializeInlineMarkdown(node.content);
      let text = node.text || '';
      const marks = node.marks || [];
      for (const mark of marks) {
        if (mark.type === 'code') {
          text = `\`${text.replace(/`/g, '\\`')}\``;
        } else if (mark.type === 'bold') {
          text = `**${text}**`;
        } else if (mark.type === 'italic') {
          text = `*${text}*`;
        } else if (mark.type === 'underline') {
          text = `<u>${text}</u>`;
        } else if (mark.type === 'strike') {
          text = `~~${text}~~`;
        } else if (mark.type === 'link') {
          const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '#';
          text = `[${text}](${href})`;
        }
      }
      return text;
    })
    .join('');
}

function extractPlainText(node: TiptapNode): string {
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return ' ';
  if (!node.content) return '';
  return node.content.map(extractPlainText).join('');
}

function serializeBlockMarkdown(node: TiptapNode, listIndent = ''): string {
  switch (node.type) {
    case 'heading': {
      const level = Math.min(3, Math.max(1, Number(node.attrs?.level || 1)));
      return `${'#'.repeat(level)} ${serializeInlineMarkdown(node.content)}\n\n`;
    }
    case 'paragraph': {
      const text = serializeInlineMarkdown(node.content);
      return text ? `${text}\n\n` : '\n';
    }
    case 'bulletList': {
      const items = (node.content || [])
        .map((item) => {
          const inner = (item.content || [])
            .map((child, idx) => {
              if (child.type === 'paragraph') {
                return `${idx === 0 ? '' : `${listIndent}  `}${serializeInlineMarkdown(child.content)}`;
              }
              return serializeBlockMarkdown(child, `${listIndent}  `).trimEnd();
            })
            .join('\n');
          return `${listIndent}- ${inner}`;
        })
        .join('\n');
      return `${items}\n\n`;
    }
    case 'orderedList': {
      const start = Number(node.attrs?.start || 1);
      const items = (node.content || [])
        .map((item, index) => {
          const inner = (item.content || [])
            .map((child, idx) => {
              if (child.type === 'paragraph') {
                return `${idx === 0 ? '' : `${listIndent}   `}${serializeInlineMarkdown(child.content)}`;
              }
              return serializeBlockMarkdown(child, `${listIndent}   `).trimEnd();
            })
            .join('\n');
          return `${listIndent}${start + index}. ${inner}`;
        })
        .join('\n');
      return `${items}\n\n`;
    }
    case 'blockquote': {
      const inner = (node.content || [])
        .map((child) => serializeBlockMarkdown(child).trim())
        .filter(Boolean)
        .join('\n\n');
      const quoted = inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      return `${quoted}\n\n`;
    }
    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      const code = extractPlainText(node);
      return `\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
    }
    case 'horizontalRule':
      return '---\n\n';
    case 'calloutBox': {
      const inner = (node.content || [])
        .map((child) => serializeBlockMarkdown(child))
        .join('')
        .trim();
      return `:::box\n${inner}\n:::\n\n`;
    }
    case 'table': {
      const rows = (node.content || []).filter((r) => r.type === 'tableRow');
      if (rows.length === 0) return '';
      const mdRows = rows.map((row) => {
        const cells = (row.content || []).map((cell) => {
          const cellText = (cell.content || [])
            .map((c) => serializeInlineMarkdown(c.content))
            .join(' ')
            .replace(/\|/g, '\\|')
            .trim();
          return cellText || ' ';
        });
        return `| ${cells.join(' | ')} |`;
      });
      const colCount = Math.max(1, (rows[0].content || []).length);
      const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      return [mdRows[0], separator, ...mdRows.slice(1)].join('\n') + '\n\n';
    }
    default:
      return (node.content || []).map((child) => serializeBlockMarkdown(child)).join('');
  }
}

export function tiptapJsonToMarkdown(title: string, docJson: Record<string, unknown>): string {
  const root = docJson as unknown as TiptapNode;
  const body = (root.content || []).map((node) => serializeBlockMarkdown(node)).join('').trim();
  const hasTopH1 =
    Array.isArray(root.content) &&
    root.content[0]?.type === 'heading' &&
    Number(root.content[0]?.attrs?.level) === 1;

  if (hasTopH1 || !title.trim()) {
    return `${body}\n`;
  }
  return `# ${title.trim()}\n\n${body}\n`;
}

export async function tiptapJsonToPdfBuffer(
  title: string,
  docJson: Record<string, unknown>
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 56, bottom: 56, left: 56, right: 56 },
      info: { Title: title || 'Ajaia Document' },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));

    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Document title
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0F172A').text(title || 'Untitled Document', {
      width: contentWidth,
    });
    doc.moveDown(0.5);
    doc
      .strokeColor('#E2E8F0')
      .lineWidth(0.75)
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.margins.left + contentWidth, doc.y)
      .stroke();
    doc.moveDown(0.8);

    const renderInlineRuns = (
      nodes: TiptapNode[] | undefined,
      fontSize: number,
      baseColor = '#1E293B',
      indent = 0
    ) => {
      const runs: Array<{ text: string; font: string; underline: boolean; color: string }> = [];
      const collect = (list?: TiptapNode[]) => {
        for (const n of list || []) {
          if (n.type === 'hardBreak') {
            runs.push({ text: '\n', font: 'Helvetica', underline: false, color: baseColor });
          } else if (n.type === 'text') {
            const marks = n.marks || [];
            const bold = marks.some((m) => m.type === 'bold');
            const italic = marks.some((m) => m.type === 'italic');
            const underline = marks.some((m) => m.type === 'underline');
            const isLink = marks.some((m) => m.type === 'link');
            const isCode = marks.some((m) => m.type === 'code');
            let font = 'Helvetica';
            if (isCode) {
              font = 'Courier';
            } else if (bold && italic) {
              font = 'Helvetica-BoldOblique';
            } else if (bold) {
              font = 'Helvetica-Bold';
            } else if (italic) {
              font = 'Helvetica-Oblique';
            }
            runs.push({
              text: n.text || '',
              font,
              underline: underline || isLink,
              color: isLink ? '#1D4ED8' : baseColor,
            });
          } else if (n.content) {
            collect(n.content);
          }
        }
      };
      collect(nodes);

      if (runs.length === 0) {
        doc.moveDown(0.4);
        return;
      }

      const x = doc.page.margins.left + indent;
      const width = Math.max(100, contentWidth - indent);
      runs.forEach((run, index) => {
        const isLast = index === runs.length - 1;
        doc.font(run.font).fontSize(fontSize).fillColor(run.color).text(run.text, index === 0 ? x : undefined, undefined, {
          width,
          continued: !isLast,
          underline: run.underline,
          lineGap: 3,
        });
      });
    };

    const ensureSpace = (neededHeight: number) => {
      if (doc.y + neededHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
      }
    };

    const renderBlock = (node: TiptapNode, indent = 0) => {
      switch (node.type) {
        case 'heading': {
          const level = Math.min(3, Math.max(1, Number(node.attrs?.level || 1)));
          const size = level === 1 ? 16 : level === 2 ? 13.5 : 11.5;
          ensureSpace(32);
          doc.moveDown(0.35);
          doc.font('Helvetica-Bold').fontSize(size).fillColor('#0F172A').text(extractPlainText(node), doc.page.margins.left + indent, undefined, {
            width: contentWidth - indent,
          });
          doc.moveDown(0.3);
          break;
        }
        case 'paragraph': {
          ensureSpace(22);
          renderInlineRuns(node.content, 10.5, '#1E293B', indent);
          doc.moveDown(0.35);
          break;
        }
        case 'bulletList': {
          for (const item of node.content || []) {
            ensureSpace(20);
            const yStart = doc.y;
            doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#475569').text('•', doc.page.margins.left + indent + 6, yStart);
            doc.y = yStart;
            for (const child of item.content || []) {
              renderBlock(child, indent + 20);
            }
          }
          doc.moveDown(0.2);
          break;
        }
        case 'orderedList': {
          const start = Number(node.attrs?.start || 1);
          (node.content || []).forEach((item, idx) => {
            ensureSpace(20);
            const yStart = doc.y;
            doc.font('Helvetica').fontSize(10.5).fillColor('#475569').text(`${start + idx}.`, doc.page.margins.left + indent + 2, yStart);
            doc.y = yStart;
            for (const child of item.content || []) {
              renderBlock(child, indent + 22);
            }
          });
          doc.moveDown(0.2);
          break;
        }
        case 'blockquote': {
          ensureSpace(24);
          for (const child of node.content || []) {
            renderBlock(child, indent + 16);
          }
          break;
        }
        case 'codeBlock': {
          ensureSpace(30);
          doc
            .font('Courier')
            .fontSize(9)
            .fillColor('#0F172A')
            .text(extractPlainText(node), doc.page.margins.left + indent + 8, undefined, {
              width: contentWidth - indent - 16,
            });
          doc.moveDown(0.4);
          break;
        }
        case 'calloutBox': {
          const boxText = (node.content || []).map(extractPlainText).filter(Boolean).join('\n\n') || ' ';
          const boxWidth = contentWidth - indent;
          const textHeight = doc
            .font('Helvetica')
            .fontSize(10)
            .heightOfString(boxText, { width: boxWidth - 24 });
          const totalHeight = Math.max(36, textHeight + 20);
          ensureSpace(totalHeight + 8);
          const x = doc.page.margins.left + indent;
          const y = doc.y;
          doc
            .save()
            .roundedRect(x, y, boxWidth, totalHeight, 4)
            .fillAndStroke('#F8FAFC', '#CBD5E1')
            .restore();
          doc.y = y + 10;
          for (const child of node.content || []) {
            renderBlock(child, indent + 12);
          }
          doc.y = Math.max(doc.y, y + totalHeight) + 8;
          break;
        }
        case 'table': {
          const rows = (node.content || []).filter((r) => r.type === 'tableRow');
          if (rows.length === 0) break;
          const colCount = Math.max(1, ...(rows.map((r) => (r.content || []).length)));
          const tableWidth = contentWidth - indent;
          const colWidth = tableWidth / colCount;
          const xStart = doc.page.margins.left + indent;

          for (const row of rows) {
            const cells = row.content || [];
            let maxRowHeight = 24;
            const cellTexts = cells.map((cell) =>
              (cell.content || []).map(extractPlainText).filter(Boolean).join('\n')
            );
            cellTexts.forEach((txt) => {
              const h = doc.font('Helvetica').fontSize(9.5).heightOfString(txt || ' ', {
                width: Math.max(20, colWidth - 12),
              });
              maxRowHeight = Math.max(maxRowHeight, h + 12);
            });

            ensureSpace(maxRowHeight + 4);
            const rowY = doc.y;

            for (let cIdx = 0; cIdx < colCount; cIdx++) {
              const cell = cells[cIdx];
              const isHeader = cell?.type === 'tableHeader';
              const cx = xStart + cIdx * colWidth;
              doc
                .save()
                .rect(cx, rowY, colWidth, maxRowHeight)
                .fillAndStroke(isHeader ? '#F8FAFC' : '#FFFFFF', '#CBD5E1')
                .restore();
              doc
                .font(isHeader ? 'Helvetica-Bold' : 'Helvetica')
                .fontSize(9.5)
                .fillColor('#0F172A')
                .text(cellTexts[cIdx] || '', cx + 6, rowY + 6, {
                  width: Math.max(20, colWidth - 12),
                });
            }
            doc.y = rowY + maxRowHeight;
          }
          doc.moveDown(0.5);
          break;
        }
        case 'horizontalRule': {
          ensureSpace(16);
          doc.moveDown(0.3);
          doc
            .strokeColor('#E2E8F0')
            .lineWidth(0.75)
            .moveTo(doc.page.margins.left + indent, doc.y)
            .lineTo(doc.page.margins.left + contentWidth, doc.y)
            .stroke();
          doc.moveDown(0.5);
          break;
        }
        default: {
          for (const child of node.content || []) {
            renderBlock(child, indent);
          }
        }
      }
    };

    const root = docJson as unknown as TiptapNode;
    for (const block of root.content || []) {
      renderBlock(block, 0);
    }

    doc.end();
  });
}
