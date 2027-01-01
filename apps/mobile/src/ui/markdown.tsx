import { useQuery } from '@tanstack/react-query';
import { flowchartDefinition } from '@shared/flowcharts.mjs';
import { useWorkspaceKey } from '@/api/queries';
import { useClient } from '@/workspace/session';
import { mentionMarkdown, messageTokenizer, mentionKey, mentionLabel } from '@shared/contracts/addresses.mjs';
// Safe Markdown for collaboration, chat and file previews. Parsed with marked
// (the Mac client's parser) and rendered to native views: raw HTML is shown as
// text, only http(s)/mailto links open, @mentions of known members are tinted.
import { type Token, type Tokens, Tokenizer, lexer, walkTokens } from 'marked';
import { type ReactNode, useMemo } from 'react';
import { Platform, StyleSheet, processColor, Linking, ScrollView, Text, type TextStyle, View } from 'react-native';

import { MentionLayer, mentionStyle } from './text';
import { WebView } from 'react-native-webview';
import { monoFont, useTheme } from '@/theme';

export type Flowchart = {code: string; uri: string; ratio: number};
type Props = { renderImage?: (href: string) => ReactNode; flowcharts?: Flowchart[]; content: string; mentions?: Array<string | {id:string;name:string}>; size?: 'read' | 'body' | 'small'; tone?: string; textStyle?: TextStyle };

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const decodeEntities = (value: string) =>
  value.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name as 'amp']);

export function Markdown({ content, renderImage, flowcharts: supplied, mentions = [], size = 'read', tone, textStyle }: Props) {
  const theme = useTheme();
  const { colors, type } = theme;
  const tokens = useMemo(() => {
    try {
      return lexer(mentionMarkdown(content || ''), { gfm: true, breaks: true, tokenizer: messageTokenizer(Tokenizer) });
    } catch {
      return [{ type: 'paragraph', raw: content, text: content, tokens: [{ type: 'text', raw: content, text: content }] }] as Token[];
    }
  }, [content]);
  const blocks = useMemo(() => {
    const charts: {language: string; code: string}[] = [];
    if (!supplied) walkTokens(tokens, token => {
      if (token.type === 'code' && charts.length < 12 && flowchartDefinition(token.lang, token.text))
        charts.push({ language: token.lang!, code: token.text });
    });
    return charts;
  }, [tokens, supplied]);
  const client = useClient();
  const scope = useWorkspaceKey();
  const preview = useQuery({
    queryKey: [...scope, 'flowcharts', blocks],
    enabled: blocks.length > 0,
    queryFn: () => client.post<{flowcharts: Flowchart[]}>('/api/markdown/flowcharts', { blocks }),
    staleTime: Infinity, retry: false,
  });
  const flowcharts = supplied ?? preview.data?.flowcharts;
  const mentionPattern = useMemo(() => {
    const names = [...new Set(mentions.filter(Boolean).map(mentionKey))].sort((a, b) => b.length - a.length);
    return names.length ? new RegExp('((?:' + names.map(escapeRegExp).join('|') + '))', 'g') : null;
  }, [mentions]);

  const step = type[size];
  const baseText: TextStyle = { color: tone || colors.text, fontSize: step.size, lineHeight: step.line, ...textStyle };
  const codeText: TextStyle = { fontFamily: monoFont, fontSize: step.size - 2, color: colors.text, backgroundColor: colors.codeBg };

  function textWithMentions(value: string, key: string): ReactNode {
    const text = decodeEntities(value);
    if (!mentionPattern) return text;
    return text.split(mentionPattern).map((part, index) =>
      index % 2 ? (
        Platform.OS === 'android' ? <Text key={key + ':' + index} style={mentionStyle(colors)}>{mentionLabel(part,mentions)}</Text> :
        <View key={key + ':' + index} style={{ backgroundColor: colors.accentSoftHover, borderRadius: 3, paddingHorizontal: 3 }}>
          <Text style={[baseText, mentionStyle(colors)]}>{mentionLabel(part,mentions)}</Text>
        </View>
      ) : (
        part
      ),
    );
  }

  function inline(list: Token[] = [], key: string): ReactNode[] {
    return list.map((token, index) => {
      const id = key + '.' + index;
      switch (token.type) {
        case 'strong':
          return <Text key={id} style={{ fontWeight: '600' }}>{inline((token as Tokens.Strong).tokens, id)}</Text>;
        case 'em':
          return <Text key={id} style={{ fontStyle: 'italic' }}>{inline((token as Tokens.Em).tokens, id)}</Text>;
        case 'del':
          return <Text key={id} style={{ textDecorationLine: 'line-through' }}>{inline((token as Tokens.Del).tokens, id)}</Text>;
        case 'codespan':
          return <Text key={id} style={codeText}>{' ' + decodeEntities((token as Tokens.Codespan).text) + ' '}</Text>;
        case 'br':
          return '\n';
        case 'link': {
          const link = token as Tokens.Link;
          const safe = /^(https?:|mailto:)/i.test(link.href);
          return (
            <Text
              key={id}
              accessibilityRole={safe ? 'link' : undefined}
              style={{ color: colors.textLink, textDecorationLine: safe ? 'underline' : 'none' }}
              onPress={safe ? () => void Linking.openURL(link.href) : undefined}
            >
              {inline(link.tokens, id)}
            </Text>
          );
        }
        case 'image': {
          const image = token as Tokens.Image;
          return <Text key={id} style={{ color: colors.textLink }}>{'[' + (image.text || image.href) + ']'}</Text>;
        }
        case 'text': {
          const text = token as Tokens.Text;
          return text.tokens?.length ? <Text key={id}>{inline(text.tokens, id)}</Text> : <Text key={id}>{textWithMentions(text.text, id)}</Text>;
        }
        case 'escape':
          return (token as Tokens.Escape).text;
        default:
          return <Text key={id}>{textWithMentions((token as { raw?: string }).raw || '', id)}</Text>;
      }
    });
  }

  function paragraphText(id: string, children: ReactNode) {
    const text = <Text key={id} selectable style={baseText}>{children}</Text>;
    if (!mentionPattern || Platform.OS !== 'android') return text;
    return <View key={id} collapsable={false} style={{ paddingHorizontal: 3 }}>
      <MentionLayer pointerEvents="none" style={StyleSheet.absoluteFill}
        mentionColor={processColor(colors.accentText)} fillColor={processColor(colors.accentSoftHover)} />
      {text}
    </View>;
  }

  // Native image viewers must sit outside selectable Text, including in list items.
  function paragraph(parts: Token[], key: string) {
    const children: ReactNode[] = [];
    let start = 0;
    function flush(end: number) {
      if (end <= start) return;
      const id = key + '.text.' + start;
      children.push(paragraphText(id, inline(parts.slice(start, end), id)));
    }
    if (renderImage) parts.forEach((part, index) => {
      if (part.type !== 'image' && part.type !== 'link') return;
      const image = renderImage(part.href);
      if (!image) return;
      flush(index);
      children.push(<View key={key + '.image.' + index}>{image}</View>);
      start = index + 1;
    });
    flush(parts.length);
    return children;
  }

  function block(token: Token, key: string, depth = 0): ReactNode {
    switch (token.type) {
      case 'space':
        return null;
      case 'paragraph':
        return paragraph((token as Tokens.Paragraph).tokens, key);
      case 'text': {
        const text = token as Tokens.Text;
        return text.tokens ? paragraph(text.tokens, key) : paragraphText(key, textWithMentions(text.text, key));
      }
      case 'heading': {
        const heading = token as Tokens.Heading;
        const sizeFor = [0, 21, 19, 17, 16, 15, 15][heading.depth] || 15;
        return (
          <Text key={key} selectable accessibilityRole="header" style={[baseText, { fontSize: sizeFor, lineHeight: sizeFor + 7, fontWeight: '600', marginTop: 4 }]}>
            {inline(heading.tokens, key)}
          </Text>
        );
      }
      case 'code': {
        const code = token as Tokens.Code;
        const diagram = flowchartDefinition(code.lang, code.text) && flowcharts?.find(item => item.code === code.text);
        if (diagram && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(diagram.uri)) {
          const html = `<meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>:root{color-scheme:only ${theme.scheme};background:${colors.bgCanvas}}*{margin:0}img{width:100%;display:block}</style><img src="${diagram.uri}" alt="">`;
          return <View key={key} accessible accessibilityLabel={code.text} style={{ width: '100%', aspectRatio: diagram.ratio, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.bgCanvas }}>
            <WebView style={{backgroundColor: colors.bgCanvas}} source={{html}} originWhitelist={['*']} javaScriptEnabled={false} domStorageEnabled={false} allowFileAccess={false} scrollEnabled={false} />
          </View>;
        }
        return (
          <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, borderRadius: 6, borderWidth: 1, borderColor: colors.borderSubtle, backgroundColor: colors.codeBg }} contentContainerStyle={{ padding: 10 }}>
            <Text selectable style={{ fontFamily: monoFont, fontSize: 13, lineHeight: 19, color: colors.text }}>{code.text}</Text>
          </ScrollView>
        );
      }
      case 'blockquote':
        return (
          <View key={key} style={{ borderLeftWidth: 3, borderLeftColor: colors.borderStrong, paddingLeft: 10, gap: 6 }}>
            {(token as Tokens.Blockquote).tokens.map((child, index) => block(child, key + '.' + index, depth))}
          </View>
        );
      case 'list': {
        const list = token as Tokens.List;
        const start = typeof list.start === 'number' ? list.start : 1;
        return (
          <View key={key} style={{ gap: 4, paddingLeft: depth ? 14 : 2 }}>
            {list.items.map((item, index) => (
              <View key={key + '.' + index} style={{ flexDirection: 'row', gap: 6 }}>
                <Text style={[baseText, { color: colors.textSecondary, minWidth: list.ordered ? 20 : 12 }]}>
                  {item.task ? (item.checked ? '☑' : '☐') : list.ordered ? start + index + '.' : '•'}
                </Text>
                {/* Let the text size a shrink-wrapped human bubble before wrapping to its max width. */}
                <View style={{ flexShrink: 1, gap: 4 }}>{item.tokens.map((child, childIndex) => block(child, key + '.' + index + '.' + childIndex, depth + 1))}</View>
              </View>
            ))}
          </View>
        );
      }
      case 'hr':
        return <View key={key} style={{ height: 1, backgroundColor: colors.borderSubtle, marginVertical: 4 }} />;
      case 'table': {
        const table = token as Tokens.Table;
        const cell = (content: Tokens.TableCell, id: string, header = false) => (
          <View key={id} style={{ minWidth: 96, maxWidth: 240, padding: 8, borderRightWidth: 1, borderColor: colors.borderSubtle }}>
            <Text selectable style={[baseText, { fontSize: step.size - 1, fontWeight: header ? '600' : '400' }]}>{inline(content.tokens, id)}</Text>
          </View>
        );
        return (
          <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6 }}>
            <View>
              <View style={{ flexDirection: 'row', backgroundColor: colors.bgSubtle }}>{table.header.map((head, index) => cell(head, key + '.h' + index, true))}</View>
              {table.rows.map((row, rowIndex) => (
                <View key={key + '.r' + rowIndex} style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: colors.borderSubtle }}>
                  {row.map((value, index) => cell(value, key + '.r' + rowIndex + '.' + index))}
                </View>
              ))}
            </View>
          </ScrollView>
        );
      }
      case 'html':
        return <Text key={key} selectable style={[baseText, { color: colors.textSecondary }]}>{(token as Tokens.HTML).text}</Text>;
      default:
        return <Text key={key} selectable style={baseText}>{(token as { raw?: string }).raw || ''}</Text>;
    }
  }

  return <View style={{ gap: 8 }}>{tokens.map((token, index) => block(token, 'b' + index))}</View>;
}
