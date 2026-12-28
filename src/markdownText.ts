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

// Marked emits a code token as soon as the opening fence arrives. Wait for
// a matching closing line so streaming doesn't lay out every partial diagram.
export function isMermaid(code: Tokens.Code) {
  if (!/^mermaid(?:\s|$)/i.test(code.lang ?? '')) return false;
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(code.raw)?.[1];
  const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(code.raw)?.[1];
  return !!open && !!close && close.startsWith(open);
}

export function tableColumns(table: Tokens.Table) {
  // Share one layout across all rows. Short numeric columns leave the spare
  // width for prose, while a wide table still scrolls at its natural width.
  const compact = table.header.map((cell, i) => cell.text.length <= 12 && table.rows.length > 0 &&
    table.rows.every(row => /^[\d.,%+−$ -]*$/.test(row[i].text)));
  const allCompact = compact.every(Boolean);
  return compact.map(numeric => ({
    width: numeric ? 112 : 142,
    flexGrow: numeric && !allCompact ? 0 : 1,
    flexShrink: 0,
  }));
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
