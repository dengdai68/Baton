// Message composer shared by task collaboration and chats: reply context,
// attachments, images, @mentions with suggestions and a round send arrow.
import { requireNativeView } from 'expo';
import { Image } from 'expo-image';
import { ArrowUp, AtSign, Image as ImageIcon, Paperclip, X } from 'lucide-react-native';
import { insertedMentionAt, editMentions, insertMention, mentionParts, type Mention } from '@shared/contracts/addresses.mjs';
import { type ReactNode, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, processColor, ScrollView, StyleSheet, Text, TextInput, View, type ViewProps } from 'react-native';

import { $t } from '@/i18n';
import { fileExtension, isImageName, type LocalAttachment } from '@/lib/attachments';
import { useTheme } from '@/theme';
import { Avatar } from './avatar';
import { Button } from './button';
import { MentionLayer, mentionStyle, Txt } from './text';

export type Mentionable = { id: string; name: string; color?: string };

/** Message lists above a composer: iOS drags the keyboard away interactively, Android dismisses it on drag. */
export const listKeyboardDismissMode = Platform.OS === 'ios' ? 'interactive' : 'on-drag';

type KeyboardInsetsProps = ViewProps & {
  onKeyboardOverlap: (event: { nativeEvent: { overlap: number } }) => void;
};
const AndroidKeyboardInsets = Platform.OS === 'android'
  ? requireNativeView<KeyboardInsetsProps>('BatonKeyboardInsets')
  : null;

/** Keep bottom actions above the keyboard in conversations and forms. */
export function ComposerLayout({ children, style, keyboardVerticalOffset = 0 }: {
  children: ReactNode;
  style: ViewProps['style'];
  keyboardVerticalOffset?: number;
}) {
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  if (!AndroidKeyboardInsets) {
    return <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={keyboardVerticalOffset} style={style}>{children}</KeyboardAvoidingView>;
  }
  return (
    <View style={[style, { paddingBottom: keyboardOverlap }]}>
      {children}
      {/* Expo's native view does not implement React Native pointer-event hit testing. */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <AndroidKeyboardInsets
          style={{ flex: 1 }}
          onKeyboardOverlap={({ nativeEvent }) => setKeyboardOverlap(nativeEvent.overlap)}
        />
      </View>
    </View>
  );
}

type Props = {
  value: string;
  onChange: (value: string, tags?: Mention[]) => void;
  onSend: () => void;
  sending?: boolean;
  disabled?: boolean;
  placeholder?: string;
  submitLabel?: string;
  hasSelection?: boolean;
  hideSubmit?: boolean;
  inputLabel?: string;
  inputHeight?: number;
  invalid?: boolean;
  savedThumbnail?: (file: LocalAttachment) => ReactNode;
  askUser?: boolean;
  attachments: LocalAttachment[];
  onAttach?: (kind: 'file' | 'image') => void;
  onRemoveAttachment?: (key: string) => void;
  mentionables?: Mentionable[];
  mentions?: Mention[];
};

export function Composer({ inputLabel, inputHeight, invalid, savedThumbnail, value, onChange, onSend, sending, disabled, placeholder, submitLabel, hasSelection, hideSubmit, askUser, attachments, onAttach, onRemoveAttachment, mentionables = [], mentions = [] }: Props) {
  const { colors, metrics, scheme } = useTheme();
  const [focused, setFocused] = useState(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [selection,setSelection] = useState({start:value.length,end:value.length});
  const caret = Math.min(selection.end,value.length);
  const [mentionAt,setMentionAt] = useState<number | null>(null);
  const suggestions = mentionAt !== null && value[mentionAt] === '@' ? mentionables : [];
  const canSend = !disabled && !sending && (value.trim().length > 0 || attachments.length > 0 || hasSelection);

  function applyEdit(text: string, tags: Mention[], position: number) {
    onChange(text,tags);
    setSelection({start:position,end:position});
    input.current?.focus();
    requestAnimationFrame(()=>input.current?.setSelection(position,position));
  }

  function pick(member: Mentionable) {
    if (mentionAt === null) return;
    setMentionAt(null);
    const next=insertMention(value,mentions,mentionAt,mentionAt+1,member);
    applyEdit(next.value,next.mentions,next.caret);
  }

  function typeAt() {
    setMentionAt(selection.start);
    const text=value.slice(0,selection.start)+'@'+value.slice(caret);
    applyEdit(text,editMentions(value,text,mentions,selection.start+1),selection.start+1);
  }

  function changeText(text:string) {
    setMentionAt(mentionables.length ? insertedMentionAt(value,text,selection) : null);
    if (mentions.length) {
      const position=selection.start+1===selection.end ? selection.start : selection.end+text.length-value.length;
      const erased=mentions.find(tag=>selection.start===selection.end && text.length===value.length-1 &&
        (caret===tag.end || caret===tag.end+1 && value[tag.end]===' ') &&
        text===value.slice(0,caret-1)+value.slice(caret));
      if (erased) {
        const next=value.slice(0,erased.start)+value.slice(caret);
        const tags=editMentions(value,next,mentions,erased.start);
        // ReactEditText preserves the cursor's distance from the end when the
        // styled text is replaced. Moving it first would subtract the label twice.
        if (Platform.OS === 'android') onChange(next,tags);
        else applyEdit(next,tags,erased.start);
        return;
      }
      return onChange(text,editMentions(value,text,mentions,Math.max(0,position)));
    }
    onChange(text);
  }

  const iconButton = (Icon: typeof Paperclip, label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled || sending} hitSlop={6}
      style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.bgHover : 'transparent', opacity: disabled || sending ? 0.45 : 1 })}>
      <Icon size={20} color={colors.textSecondary} strokeWidth={1.7} />
    </Pressable>
  );

  return (
    <View style={submitLabel || hideSubmit ? undefined : { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, backgroundColor: colors.bgCanvas }}>
      {suggestions.length ? (
        <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 220, marginBottom: 6, borderRadius: metrics.radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgRaised, overflow: 'hidden' }}>
          {suggestions.map((member) => (
            <Pressable key={member.id} accessibilityRole="button" onPress={() => pick(member)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, minHeight: 44, backgroundColor: pressed ? colors.bgHover : 'transparent' })}>
              <Avatar member={member} size={24} />
              <Txt numberOfLines={1}>{member.name}</Txt>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ borderRadius: askUser ? 10 : metrics.radius.lg, borderWidth: 1,
        borderColor: invalid ? colors.stFailed : focused ? colors.accent : askUser ? '#8a93a3' : colors.border, backgroundColor: colors.bgInput, overflow: 'hidden' }}>
        {attachments.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, padding: 8, paddingBottom: 0, alignItems: 'flex-start' }}>
            {attachments.map((item) => {
              const remove = onRemoveAttachment ? (
                <Pressable accessibilityRole="button" accessibilityLabel={$t('移除附件 {0}', [item.name])} onPress={() => onRemoveAttachment(item.key)} hitSlop={8}
                  style={{ position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.bgCanvas, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
                  <X size={12} color={colors.textSecondary} strokeWidth={2.2} />
                </Pressable>
              ) : null;
              // Mac draft rule: images show a square preview, other files a named chip.
              return isImageName(item.name) ? (
                <View key={item.key} style={{ width: 56, height: 56, marginTop: 6, marginRight: 6 }}>
                  {!item.uri && savedThumbnail ? savedThumbnail(item) : <Image source={{ uri: item.uri }} style={{ width: 56, height: 56, borderRadius: metrics.radius.sm }} contentFit="cover" accessibilityLabel={item.name} />}
                  <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: metrics.radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]} />
                  {remove}
                </View>
              ) : (
                <View key={item.key} style={{ marginTop: 6, marginRight: 6, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8, paddingRight: 10, height: 44, borderRadius: metrics.radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.bgSubtle, maxWidth: 200 }}>
                  <Paperclip size={15} color={colors.textTertiary} />
                  <View style={{ flexShrink: 1 }}>
                    <Txt variant="small" numberOfLines={1}>{item.name}</Txt>
                    <Txt variant="caption" tone="tertiary">{fileExtension(item.name) || $t('文件')}</Txt>
                  </View>
                  {remove}
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        <View collapsable={false}>
          {mentions.length > 0 && (
            <MentionLayer pointerEvents="none" style={StyleSheet.absoluteFill}
              fillColor={processColor(colors.accentSoft)}
              ranges={mentions.filter(tag => value.slice(tag.start, tag.end) === '@' + tag.name)
                .flatMap(tag => [tag.start, tag.end])} />
          )}
          <TextInput
            ref={input}
            value={mentions.length ? undefined : value}
            onSelectionChange={mentionables.length ? event=>{
              const next = event.nativeEvent.selection;
              setSelection(next);
              setMentionAt(at => at !== null && next.start === next.end && next.start === at+1 ? at : null);
            } : undefined}
            onChangeText={changeText}
            editable={!disabled}
            multiline={!askUser}
            placeholder={placeholder || $t('输入消息…')}
            placeholderTextColor={askUser ? (scheme === 'dark' ? '#abb2c0' : '#5f6775') : colors.textTertiary}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); setMentionAt(null); }}
            onPressIn={() => setMentionAt(null)}
            accessibilityLabel={inputLabel || $t('消息内容')}
            style={{ minHeight: inputHeight ?? (askUser ? 34 : 44), ...(inputHeight && {textAlignVertical: 'top' as const}), maxHeight: askUser ? 34 : 160, paddingHorizontal: 12,
              ...(askUser && Platform.OS === 'android'
                ? { paddingVertical: 0, textAlignVertical: 'center' as const, includeFontPadding: false }
                : { paddingTop: askUser ? 6 : 10, paddingBottom: 6, lineHeight: askUser ? 20 : 22 }),
              fontSize: askUser ? 14 : 16, color: askUser && scheme === 'light' ? '#1b1f26' : colors.text, fontFamily: askUser ? 'Noto Sans SC' : undefined }}
          >{mentions.length ? <Text>{mentionParts(value,mentions).map((part,index)=>part.tag
            ? <Text key={index} style={mentionStyle(colors)}>{part.text}</Text>
            : part.text)}</Text> : undefined}</TextInput>
        </View>
        {(onAttach || mentionables.length || !hideSubmit) ? <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 4 }}>
          {onAttach ? iconButton(Paperclip, $t('添加附件'), () => onAttach('file')) : null}
          {onAttach ? iconButton(ImageIcon, $t('添加图片'), () => onAttach('image')) : null}
          {mentionables.length ? iconButton(AtSign, $t('提及成员'), typeAt) : null}
          <View style={{ flex: 1 }} />
          {!hideSubmit && (submitLabel ? <Button label={submitLabel} loading={sending} disabled={!canSend} onPress={onSend} style={{ marginRight: 8 }} /> : (
          <Pressable accessibilityRole="button" accessibilityLabel={$t('发送')} accessibilityState={{ disabled: !canSend, busy: Boolean(sending) }}
            onPress={onSend} disabled={!canSend} hitSlop={6}
            style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: canSend || sending ? colors.accent : colors.bgActive, opacity: pressed ? 0.8 : 1 })}>
            {sending ? <ActivityIndicator size="small" color={colors.onSolid} /> : <ArrowUp size={19} color={canSend ? colors.onSolid : colors.textDisabled} strokeWidth={2.4} />}
          </Pressable>))}
        </View> : null}
      </View>
    </View>
  );
}
