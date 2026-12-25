import { Archive, Check, ChevronDown, Search, X } from 'lucide-react-native';
import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Modal, ScrollView, useWindowDimensions, Pressable, type StyleProp, TextInput, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { $t } from '@/i18n';
import { tabHeaderGap, useContentTopInset } from './header';
import { Txt } from './text';
import { useTheme } from '@/theme';

export function SearchField({ value, onChangeText, placeholder, style }: {
  value: string; onChangeText: (value: string) => void; placeholder?: string; style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.bgSubtle, borderWidth: 1, borderColor: colors.borderSubtle }, style]}>
      <Search size={16} color={colors.textTertiary} strokeWidth={1.8} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder || $t('搜索')}
        placeholderTextColor={colors.textTertiary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel={placeholder || $t('搜索')}
        style={{ flex: 1, height: 38, fontSize: 16, color: colors.text, paddingVertical: 0 }}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={$t('清除')} hitSlop={10} onPress={() => onChangeText('')}>
          <X size={16} color={colors.textTertiary} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function TabToolbar({ search, onSearchChange, placeholder, children }: {
  search?: string; onSearchChange?: (value: string) => void; placeholder?: string; children?: ReactNode;
}) {

  const { colors } = useTheme();
  const topInset = useContentTopInset();
  return (
    <View style={{ paddingTop: topInset + tabHeaderGap, paddingLeft: 16, paddingRight: 10, paddingBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: colors.bgCanvas }}>
      {onSearchChange ? <SearchField value={search || ''} onChangeText={onSearchChange} placeholder={placeholder} style={{ flex: 1, marginRight: 6 }} /> : <View style={{ flex: 1 }} />}
      {children}
    </View>
  );
}

/** Anchor both status menus to their trigger, including the separate archive action. */
export function StatusFilter<T extends string>({ value, options, onChange }: {
  value: T; options: { id:T; label:string }[]; onChange:(value:T)=>void;
}) {
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const trigger = useRef<ComponentRef<typeof View>>(null);
  const [anchor, setAnchor] = useState<{right:number; bottom:number}>();
  const label = options.find(item=>item.id===value)?.label;
  const close = () => setAnchor(undefined);
  return <>
    <Pressable ref={trigger} accessibilityRole="button" accessibilityState={{expanded:!!anchor}}
      onPress={()=>trigger.current?.measureInWindow((x,y,w,h)=>setAnchor({right:x+w,bottom:y+h}))}
      style={{flexDirection:'row',alignItems:'center',minHeight:42,gap:6,flexShrink:1}}>
      {value==='archived' && <Archive size={16} color={colors.textSecondary}/>}
      <Txt numberOfLines={1} weight="medium" style={{flexShrink:1}}>{label}</Txt>
      <ChevronDown size={15} color={colors.textSecondary}/>
    </Pressable>
    {anchor && <Modal transparent visible statusBarTranslucent onRequestClose={close}>
      <Pressable accessibilityLabel={$t('关闭')} onPress={close} style={{position:'absolute',inset:0}}/>
      <ScrollView style={{position:'absolute',top:anchor.bottom,left:Math.max(12,Math.min(anchor.right-204,width-216)),
        width:204,maxHeight:height-anchor.bottom-insets.bottom-12,backgroundColor:colors.bgCanvas,borderRadius:12,
        borderWidth:1,borderColor:colors.border,boxShadow:'0 6px 20px rgba(0,0,0,0.14)'}}>
        {options.map(item=><Pressable key={item.id} accessibilityRole="radio" accessibilityState={{checked:item.id===value}}
          onPress={()=>{close();onChange(item.id);}}
          style={({pressed})=>({minHeight:44,paddingHorizontal:14,flexDirection:'row',gap:8,alignItems:'center',
            backgroundColor:pressed?colors.bgHover:item.id==='archived'?colors.bgSubtle:colors.bgCanvas})}>
          {item.id==='archived' && <Archive size={16} color={colors.textSecondary}/>}
          <Txt style={{flex:1}}>{item.label}</Txt>
          {item.id===value && <Check size={17} color={colors.accentText}/>}
        </Pressable>)}
      </ScrollView>
    </Modal>}
  </>;
}
