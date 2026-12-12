import { marked } from 'marked';
import type { Token, Tokens } from 'marked';
import { Fragment, useMemo } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ActionButton, Icon, SelectableText, useColors } from './ui';

type Colors = ReturnType<typeof useColors>;

const webLink = (url: string) => /^https?:\/\//i.test(url);
const openLink = (url: string) => { void Linking.openURL(url).catch(() => {}); };

function inline(tokens: Token[], colors: Colors) {
  return tokens.map((token, index) => {
    const item = token as Tokens.Generic;
    const contents = item.tokens ? inline(item.tokens, colors) : item.text;
    switch (item.type) {
      case 'strong': return <Text key={index} style={styles.strong}>{contents}</Text>;
      case 'em': return <Text key={index} style={styles.em}>{contents}</Text>;
      case 'del': return <Text key={index} style={styles.strike}>{contents}</Text>;
      case 'codespan': return <Text key={index} style={[styles.codeInline, { backgroundColor: colors.code }]}>{item.text}</Text>;
      case 'br': return '\n';
      case 'link': return <Text key={index} style={[styles.link, { color: colors.accent }]}
        onPress={Platform.OS !== 'ios' && webLink(item.href) ? () => openLink(item.href) : undefined}>{contents}</Text>;
      case 'image': return <Text key={index}>[{item.text || 'Image'}]</Text>;
      default: return <Fragment key={index}>{contents ?? item.raw}</Fragment>;
    }
  });
}

function blocks(tokens: Token[], colors: Colors) {
  return tokens.filter(token => token.type !== 'space').map((token, index) => <Fragment key={index}>
    {index > 0 && '\n\n'}
    {block(token, colors)}
  </Fragment>);
}

function block(token: Token, colors: Colors) {
  switch (token.type) {
    case 'hr': return <Text style={{ color: colors.separator }}>────────</Text>;
    case 'code': return <Text style={[styles.codeText, { backgroundColor: colors.code }]}>{(token as Tokens.Code).text}</Text>;
    case 'heading': return <Text style={styles.heading}>{inline((token as Tokens.Heading).tokens, colors)}</Text>;
    case 'blockquote': return <Text style={[styles.quote, { color: colors.secondary }]}>{blocks((token as Tokens.Blockquote).tokens, colors)}</Text>;
    case 'list': {
      const list = token as Tokens.List;
      return list.items.map((item, position) => <Fragment key={position}>
        {position > 0 && (list.loose ? '\n\n' : '\n')}
        {list.ordered ? `${Number(list.start) + position}. ` : '• '}
        {blocks(item.tokens, colors)}
      </Fragment>);
    }
    default: {
      const item = token as Tokens.Generic;
      return item.tokens ? inline(item.tokens, colors) : item.raw;
    }
  }
}

export function Markdown({ text, copy }: { text: string; copy: (text: string) => void }) {
  const colors = useColors();
  const { tokens, code, links } = useMemo(() => {
    const tokens = marked.lexer(text);
    const code: Tokens.Code[] = [];
    const links = new Map<string, string>();
    marked.walkTokens(tokens, token => {
      if (token.type === 'code') code.push(token as Tokens.Code);
      if (Platform.OS === 'ios' && token.type === 'link') {
        const { href, text } = token as Tokens.Link;
        if (webLink(href) && text !== href) links.set(href, text);
      }
    });
    return { tokens, code, links };
  }, [text]);
  return <View>
    <SelectableText style={[styles.base, { color: colors.text }]}>{blocks(tokens, colors)}</SelectableText>
    {!!(code.length || links.size) && <View style={styles.actions}>
      {code.map((snippet, index) => <Pressable key={index} accessibilityRole="button" onPress={() => copy(snippet.text)}
        style={({ pressed }) => [styles.copy, pressed && { backgroundColor: colors.pressed }]}>
        <Icon name="copy-outline" size={16} />
        <Text style={[styles.copyLabel, { color: colors.accent }]}>
          {code.length === 1 ? 'Copy code' : `Copy code block ${index + 1}`}
        </Text>
      </Pressable>)}
      {Array.from(links, ([href, label]) =>
        <ActionButton key={href} icon="open-outline" label={label} quiet onPress={() => openLink(href)} />)}
    </View>}
  </View>;
}

const monospace = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const styles = StyleSheet.create({
  base: { fontSize: 16, lineHeight: 24 },
  heading: { fontWeight: '700', fontSize: 18 },
  strong: { fontWeight: '700' },
  em: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  link: { textDecorationLine: 'underline' },
  quote: { fontStyle: 'italic' },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  copy: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, borderRadius: 9 },
  copyLabel: { fontSize: 13, fontWeight: '600' },
  codeText: { fontFamily: monospace, fontSize: 14 },
  codeInline: { fontFamily: monospace, fontSize: 13 },
});
