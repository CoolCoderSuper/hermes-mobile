import { Marked, type Token, type Tokens } from 'marked';

// Recognize file deliveries only on their own line, outside code blocks.
const delivery = /^ {0,3}MEDIA:[ \t]*["'`]?((?:[A-Za-z]:[\\/]|\/(?!\/))[^\r\n"\0]*?)["'`]?[ \t]*(?:\n|$)/i;
const lexer = new Marked({ extensions: [{
  name: 'delivery', level: 'block',
  start(src) { return src.search(/^ {0,3}MEDIA:/mi); },
  tokenizer(src) {
    const hit = src.match(delivery);
    if (hit && !/[\\/]$/.test(hit[1])) return { type: 'delivery', raw: hit[0], text: hit[1] };
  },
}] });

export function parseBlocks(text: string) {
  try { return lexer.lexer(text); }
  catch { return [{ type: 'text', text, raw: text }] as Token[]; }
}

function hasImage(tokens: Token[]): boolean {
  return tokens.some(t => t.type === 'image' || ('tokens' in t && t.tokens && hasImage(t.tokens)));
}

// Android selection handles cannot cross native Text views. Keep consecutive
// paragraphs together, stopping at anything that needs its own native view.
export function groupParagraphs(tokens: Token[]) {
  const groups: (Token | Tokens.Paragraph[])[] = [];
  for (const token of tokens) {
    if (token.type === 'space' || token.type === 'checkbox') continue;
    if (token.type === 'paragraph' && token.tokens && !hasImage(token.tokens)) {
      const last = groups.at(-1);
      if (Array.isArray(last)) last.push(token as Tokens.Paragraph);
      else groups.push([token as Tokens.Paragraph]);
    } else groups.push(token);
  }
  return groups;
}

function rendered(tokens: Token[], separator = ''): string {
  return tokens.map((token): string => {
    const item = token as Tokens.Generic;
    if (item.type === 'table') {
      const table = token as Tokens.Table;
      const rowText = (row: Tokens.TableCell[]) => row.map(cell => rendered(cell.tokens)).join(' ');
      return [rowText(table.header), ...table.rows.map(rowText)].join(' ');
    }
    if (item.type === 'list') return rendered((token as Tokens.List).items, ' ');
    if (item.type === 'space' || item.type === 'br') return ' ';
    if (item.type === 'checkbox') return '';
    return item.tokens ? rendered(item.tokens) : item.text ?? item.raw;
  }).join(separator);
}

export function plainText(text: string) {
  return rendered(parseBlocks(text), ' ').replace(/\s+/g, ' ').trim();
}
