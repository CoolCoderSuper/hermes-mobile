import type { Token, Tokens } from 'marked';
import { Fragment, memo, useMemo } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Delivery } from './Delivery';
import { parseBlocks, groupParagraphs, isMermaid, tableColumns } from './markdownText';
import { MermaidDiagram } from './MermaidDiagram';
import { Icon, SelectableText, useColors } from './ui';

type Props = { text: string; copy: (text: string) => void; highlight?: string };
type Colors = ReturnType<typeof useColors>;
type Options = Pick<Props, 'copy' | 'highlight'> & { colors: Colors };

function highlightText(value: string, o: Options) {
  const q = o.highlight;
  if (!q) return value;
  const terms = value.split(new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'));
  return terms.map((s, i) => i % 2 ? <Text key={i} style={{ color: o.colors.onAccent, backgroundColor: o.colors.accent }}>{s}</Text> : s);
}

function inline(tokens: Token[], o: Options): React.ReactNode {
  return tokens.map((token, i) => {
    const t = token as Tokens.Generic;
    const contents = t.tokens ? inline(t.tokens, o) : highlightText(t.text ?? t.raw, o);
    switch (t.type) {
      case 'strong': return <Text key={i} style={styles.strong}>{contents}</Text>;
      case 'em': return <Text key={i} style={{ fontStyle: 'italic' }}>{contents}</Text>;
      case 'del': return <Text key={i} style={{ textDecorationLine: 'line-through' }}>{contents}</Text>;
      case 'codespan': return <Text key={i} style={[styles.code, { backgroundColor: o.colors.code }]}>{contents}</Text>;
      case 'br': return '\n';
      case 'checkbox': return null;
      case 'link':
        if (!/^(https?:\/\/|mailto:)/i.test(t.href)) return <Fragment key={i}>{contents}</Fragment>;
        return <Text key={i} accessibilityRole="link" style={{ textDecorationLine: 'underline', color: o.colors.accent }}
          onPress={() => void Linking.openURL(t.href).catch(() => Alert.alert('Could not open link'))}>{contents}</Text>;
      default: return <Fragment key={i}>{contents}</Fragment>;
    }
  });
}

function Table({ token, o }: { token: Tokens.Table; o: Options }) {
  const c = o.colors;
  const columns = tableColumns(token);
  return <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ flexGrow: 1 }}
    style={{ borderWidth: 1, borderColor: c.separator, borderRadius: 9 }}>
    <View style={{ flexGrow: 1 }}>{[token.header, ...token.rows].map((cells, row) =>
      <View key={row} style={{ flexDirection: 'row', backgroundColor: row ? c.background : c.grouped }}>
        {cells.map((cell, col) => <Text key={col} selectable style={{ color: c.text, fontWeight: row ? '400' : '700',
          ...columns[col], textAlign: cell.align || 'left', padding: 10, lineHeight: 21,
          borderColor: c.separator, borderLeftWidth: col ? StyleSheet.hairlineWidth : 0,
          borderTopWidth: row ? StyleSheet.hairlineWidth : 0 }}>{inline(cell.tokens, o)}</Text>)}
      </View>)}</View>
  </ScrollView>;
}

function block(token: Token, o: Options): React.ReactNode {
  const c = o.colors;
  const t = token as Tokens.Generic;
  const body = [styles.base, { color: c.text }];
  switch (token.type) {
    case 'delivery': return <Delivery path={t.text} />;
    case 'hr': return <View style={{ height: 1, backgroundColor: c.separator }} />;
    case 'code': {
      const code = token as Tokens.Code;
      const source = <ScrollView horizontal nestedScrollEnabled><Text selectable style={[styles.code, { color: c.text }]}>{highlightText(code.text, o)}</Text></ScrollView>;
      if (isMermaid(code)) return <MermaidDiagram key={code.text} text={code.text} copy={o.copy} highlight={o.highlight}>{source}</MermaidDiagram>;
      return <View style={{ backgroundColor: c.code, borderRadius: 10, paddingHorizontal: 12, paddingBottom: 12 }}>
        <View style={styles.line}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.secondary }}>{code.lang || 'Code'}</Text>
          <Pressable accessibilityRole="button" style={[styles.line, { minHeight: 44 }]} onPress={() => o.copy(code.text)}>
            <Icon name="copy-outline" size={16} /><Text style={{ color: c.accent }}>Copy code</Text>
          </Pressable>
        </View>
        {source}
      </View>;
    }
    case 'table': return <Table token={token as Tokens.Table} o={o} />;
    case 'heading': return <Text accessibilityRole="header" selectable style={[body, styles.strong,
      { fontSize: t.depth === 1 ? 22 : t.depth === 2 ? 20 : 17, lineHeight: 28 }]}>{inline(t.tokens ?? [], o)}</Text>;
    case 'blockquote': return <View style={{ borderLeftWidth: 3, borderColor: c.accent, paddingLeft: 12 }}>{blocks(t.tokens ?? [], o)}</View>;
    case 'list': {
      const list = token as Tokens.List;
      return <View style={{ gap: list.loose ? 12 : 6 }}>{list.items.map((item, i) =>
        <View key={i} style={[styles.line, { alignItems: 'flex-start' }]}>
          {item.task ? <View style={{ paddingTop: 3 }} accessible accessibilityLabel={item.checked ? 'Checked' : 'Unchecked'}>
            <Icon size={18} name={item.checked ? 'checkbox' : 'square-outline'} /></View>
            : <Text style={body}>{list.ordered ? String(Number(list.start) + i) + '.' : '•'}</Text>}
          <View style={{ flex: 1 }}>{blocks(item.tokens, o)}</View>
        </View>)}</View>;
    }
    default: {
      const tokens: Token[] = t.tokens ?? [token];
      const images: Tokens.Image[] = [];
      function collect(children: Token[]) {
        for (const child of children) {
          if (child.type === 'image') images.push(child as Tokens.Image);
          else if ('tokens' in child && child.tokens) collect(child.tokens);
        }
      }
      collect(tokens);
      return <>
        {tokens.some(x => x.type !== 'image' && x.raw.trim()) && <Text selectable style={body}>{inline(tokens, o)}</Text>}
        {images.map((image, i) => <Delivery key={image.href + i} path={image.href} label={image.text} />)}
      </>;
    }
  }
}

function blocks(tokens: Token[], options: Options) {
  return <View style={{ gap: 10 }}>{groupParagraphs(tokens).map((group, i) =>
    Array.isArray(group)
      ? <SelectableText key={i} style={[styles.base, { color: options.colors.text }]}>
          {group.map((paragraph, j) => <Fragment key={j}>{j > 0 && '\n\n'}{inline(paragraph.tokens, options)}</Fragment>)}
        </SelectableText>
      : <Fragment key={i}>{block(group, options)}</Fragment>)}</View>;
}

export const Markdown = memo(function Markdown({ text, copy, highlight }: Props) {
  const colors = useColors();
  const tokens = useMemo(() => parseBlocks(text), [text]);
  return blocks(tokens, { colors, copy, highlight });
});

const styles = StyleSheet.create({
  base: { fontSize: 16, lineHeight: 24 },
  strong: { fontWeight: '700' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  code: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 14, lineHeight: 21 },
});
