// Exact waiting-answer surface from the supplied AskUser design. Each question
// still owns its draft and idempotent reply; no option is selected by default.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useMessageDraft, useWorkspaceDraft } from '@/api/queries';
import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { Composer } from '@/ui/composer';
import { Markdown } from '@/ui/markdown';
import { Txt } from '@/ui/text';
import { editClarificationText, emptyReplyDraft, toggleClarificationOption, type Clarification, type ReplyDraft } from './clarification';
import type { Question } from './data';

const light = {
  blue: '#4c59d6', ink: '#1b1f26', secondary: '#566072', border: '#6b7688', font: 'Noto Sans SC',
  question: { color: '#1b1f26', fontFamily: 'Noto Sans SC', fontSize: 14, lineHeight: 22, fontWeight: '600' } as const,
  reason: { color: '#566072', fontFamily: 'Noto Sans SC', fontSize: 12, lineHeight: 18 } as const,
};

const dark = {
  ...light, ink: '#edeef1', secondary: '#b4bac6', border: '#a1aabc',
  question: { ...light.question, color: '#edeef1' },
  reason: { ...light.reason, color: '#b4bac6' },
};

function OptionIcon({ selected, multi }: { selected: boolean; multi: boolean }) {
  const { scheme, colors } = useTheme();
  const design = scheme === 'dark' ? dark : light;
  const color = selected ? design.blue : design.border;
  return (
    <Svg width={16} height={16} viewBox="0 0 16 16">
      {multi ? (
        <Rect x={0.75} y={0.75} width={14.5} height={14.5} rx={4} fill={selected ? design.blue : colors.bgInput} stroke={color} strokeWidth={1.5} />
      ) : (
        <Circle cx={8} cy={8} r={7.25} fill={selected ? design.blue : colors.bgInput} stroke={color} strokeWidth={1.5} />
      )}
      {selected ? multi ? (
        <Path d="M12 5L7.5 10.5L5 8" fill="none" stroke="#fff" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round" />
      ) : <Circle cx={8} cy={8} r={3} fill="#fff" /> : null}
    </Svg>
  );
}

export type ClarificationAnswerControl = {
  text: string;
  draft: ReplyDraft;
  update: (value: ReplyDraft) => void;
  clearText: () => void;
};

export function ClarificationReply({ question, disabled, submitting, onSubmit, hideSubmit = false, onControl }: {
  question: Question;
  disabled: boolean;
  submitting: boolean;
  onSubmit?: (id: string, text: string, draft: ReplyDraft, update: (value: ReplyDraft) => void, clearText: () => void) => void;
  hideSubmit?: boolean;
  onControl?: (id: string, control: ClarificationAnswerControl | null) => void;
}) {
  const { scheme } = useTheme();
  const isDark = scheme === 'dark';
  const design = isDark ? dark : light;
  const [text, setText] = useMessageDraft('run-reply', question.id);
  const [draft, setDraft] = useWorkspaceDraft<ReplyDraft>('run-reply', question.id, 'answer', emptyReplyDraft);
  const { selectedIndices, attachments } = draft;
  const update = (value: ReplyDraft) => setDraft(value);
  const clarification: Clarification | undefined = question.clarification;
  const [optionWidth, setOptionWidth] = useState(0);
  const [stackAt, setStackAt] = useState(0);
  const stacked = optionWidth > 0 && optionWidth === stackAt;
  const hasSelection = Boolean(clarification?.options.length && selectedIndices.length);

  useEffect(() => {
    onControl?.(question.id, { text, draft, update, clearText: () => setText('') });
  }, [onControl, question.id, text, draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onControl?.(question.id, null), [onControl, question.id]);

  return (
    <View style={{ gap: 8 }}>
      {clarification?.reason ? <Txt style={design.reason}>{clarification.reason}</Txt> : null}
      {clarification?.options.length ? <View onLayout={event => setOptionWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: stacked ? 'column' : 'row', flexWrap: stacked ? 'nowrap' : 'wrap', gap: 6 }}>{clarification.options.map((option, index) => {
        const selected = selectedIndices.includes(index);
        return (
          <Pressable key={optionWidth + ':' + index}
            onLayout={!stacked && index === clarification.options.length - 1 ? event => {
              if (event.nativeEvent.layout.y > 0) setStackAt(optionWidth);
            } : undefined}
            accessibilityRole="button" accessibilityLabel={option.label}
            accessibilityState={{ selected, checked: selected, disabled: disabled || submitting }} disabled={disabled || submitting}
            onPress={() => {
              setText('');
              update({ ...draft, selectedIndices: toggleClarificationOption(selectedIndices, index, clarification.multiSelect), error: undefined });
            }}
            style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: 6, paddingHorizontal: 10, paddingVertical: 7, minHeight: 34,
              maxWidth: '100%', borderRadius: 10, backgroundColor: selected ? (isDark ? '#313962' : '#eef0fd') : (isDark ? '#282b32' : '#f2f4f9') }}>
            <OptionIcon selected={selected} multi={clarification.multiSelect} />
            <View style={{ flexShrink: 1, gap: 2 }}>
              <Txt weight={selected ? 'semibold' : 'medium'} color={selected ? (isDark ? '#d2d8ff' : '#2a3596') : design.ink}
                style={{ fontFamily: design.font, fontSize: 14, lineHeight: 20 }}>{option.label}</Txt>
              {option.description ? <Txt color={selected ? (isDark ? '#d2d8ff' : '#2a3596') : design.secondary}
                style={{ fontFamily: design.font, fontSize: 12, lineHeight: 18 }}>{option.description}</Txt> : null}
            </View>
          </Pressable>
        );
      })}</View> : null}
      {clarification?.allowInput !== false && <Composer askUser value={text} onChange={(value) => { setText(value); update(editClarificationText(draft, value)); }}
        placeholder={clarification?.options.length ? $t('可自填答复或补充说明…') : $t('输入答复…')} submitLabel={hideSubmit ? undefined : $t('提交答复')} hasSelection={hasSelection} hideSubmit={hideSubmit}
        onSend={() => onSubmit?.(question.id, text, draft, update, () => setText(''))}
        sending={submitting} disabled={disabled || submitting} attachments={attachments}
        onRemoveAttachment={(key) => update({ ...draft, attachments: attachments.filter((item) => item.key !== key), error: undefined })} />}
      {draft.error ? <Txt variant="small" tone="danger" accessibilityLiveRegion="polite">{$t('未确认答复已保存：{0} 可原样重试。', [draft.error])}</Txt> : null}
      {!hideSubmit ? <Txt variant="caption" tone="tertiary">{$t('答复对本任务成员可见')}</Txt> : null}
    </View>
  );
}

/** A saved MCP batch has one visible submit action and independent reply payloads. */
export function ClarificationBatchReply({ questions, disabled, submitting, onSubmit }: {
  questions: Question[];
  disabled: boolean;
  submitting: boolean;
  onSubmit: (controls: ReadonlyMap<string, ClarificationAnswerControl>) => void;
}) {
  const { scheme, colors } = useTheme();
  const isDark = scheme === 'dark';
  const design = isDark ? dark : light;
  const controls = useRef(new Map<string, ClarificationAnswerControl>());
  const mounted = useRef(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const register = useCallback((id: string, control: ClarificationAnswerControl | null) => {
    if (control) controls.current.set(id, control);
    else controls.current.delete(id);
    if (mounted.current) setRevision(value => value + 1);
  }, []);
  const ready = useMemo(() => questions.every(question => {
    const control = controls.current.get(question.id);
    if (question.clarification?.allowInput === false) return Boolean(control?.draft.selectedIndices.length);
    return Boolean(control && (control.text.trim() || control.draft.selectedIndices.length || control.draft.attachments.length));
  }), [questions, revision]);
  return (
    <View style={{ gap: 10, marginTop: 6, padding: 11, borderRadius: 10, borderWidth: 1, borderColor: isDark ? '#594331' : '#f1d7b9', backgroundColor: isDark ? '#241e19' : '#fffbf6' }}>
      <View style={{ minHeight: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Txt weight="semibold" color={isDark ? '#ffb776' : '#a94a0c'} style={{ fontFamily: design.font, fontSize: 14, lineHeight: 20 }}>{questions.length > 1 ? $t('需要你回答 · 共 {0} 题', [questions.length]) : $t('需要你回答')}</Txt>
        <Txt color={isDark ? '#ffb776' : '#8a5a00'} style={{ fontFamily: design.font, fontSize: 12, lineHeight: 18, fontWeight: '500' }}>{$t('当前: 等待答复')}</Txt>
      </View>
      {questions.map((question, index) => (
        <View key={question.id} style={{ gap: 8, padding: 11, borderRadius: 8, borderWidth: 1, borderColor: isDark ? '#423b36' : '#efdfcf', backgroundColor: colors.bgRaised }}>
          <View style={{ minHeight: 22, flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
            <Txt style={design.question}>{index + 1}.</Txt>
            <View style={{ flex: 1 }}><Markdown size="body" content={question.content} textStyle={design.question} /></View>
            {question.sequence ? <Txt style={design.reason}>#{question.sequence}</Txt> : null}
          </View>
          <ClarificationReply question={question} disabled={disabled} submitting={submitting} hideSubmit onControl={register} />
        </View>
      ))}
      <View style={{ minHeight: 36, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}><Txt color={design.secondary} style={{ fontFamily: design.font, fontSize: 12, lineHeight: 16 }}>{questions.length > 1 ? $t('全部回答后一次提交 · 对任务成员可见') : $t('答复对本任务成员可见')}</Txt></View>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: disabled || submitting || !ready, busy: submitting }}
          disabled={disabled || submitting || !ready} onPress={() => onSubmit(controls.current)}
          style={{ width: 116, height: 36, borderRadius: 10, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: design.blue }}>
          {submitting ? <ActivityIndicator size="small" color="#fff" /> : <Txt weight="semibold" color="#fff"
            style={{ fontFamily: design.font, fontSize: 14, lineHeight: 20 }}>{questions.length > 1 ? $t('提交全部答复') : $t('提交答复')}</Txt>}
        </Pressable>
      </View>
    </View>
  );
}
