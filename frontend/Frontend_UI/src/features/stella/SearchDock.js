// 탭 화면 공통 하단 (Notion 모바일과 같은 배치): 왼쪽 검색, 가운데 AI에게 질문하기, 오른쪽 새로 만들기.
// 검색을 누르면 돋보기가 검색창으로 길게 늘어나며 검색 화면이 열린다: 맨 위 AI에게 묻기, 아래로 오늘, 어제, 이번 주,
// 이번 달, 이전 문서. 검색창 오른쪽 필터에서 정렬과 제목만 검색을 고른다. 새로 만들기는 음성 메모, 캘린더, 문서, 프로젝트.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, BackHandler, Easing, Keyboard, Platform, Pressable, ScrollView, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import Icon from '../../shared/components/Icon';
import { SheetModal } from '../../shared/components/Motion';
import { documentSubtitle, duplicateTitleSet, filterDockEntities } from './model.mjs';
import { palette as c, styles as s } from './theme';

const DAY = 86400000;
const SORTS = [['updated', '최근 수정순'], ['created', '최근 생성순'], ['title', '제목순']];
// 오늘, 어제, 이번 주(지난 7일), 이번 달(지난 30일), 이전
export function groupByAge(items, now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const label = t => t >= today ? '오늘' : t >= today - DAY ? '어제' : t >= today - 6 * DAY ? '이번 주' : t >= today - 29 * DAY ? '이번 달' : '이전';
  const groups = [];
  for (const item of items) {
    const name = label(item.time);
    const last = groups.at(-1);
    if (last?.name === name) last.items.push(item); else groups.push({ name, items: [item] });
  }
  return groups;
}

export default function SearchDock({ docs, tasks = [], projects = [], files = [], spaceNames = {}, bottomInset, onOpen, onOpenEntity, onAskAI, onAskInline, onAction, onOverlayChange }) {
  // 검색 화면의 AI: 화면을 옮기지 않고 그 자리 입력 바에서 묻고 답을 본다. 화면 이동 요청은 바로 이동한다.
  const [asking, setAsking] = useState(false);
  // 하단 가운데 AI → 채팅: 입력창이 좌우로 넓어진 뒤(0.1초) 화면 전체로 커지고(0.17초) 채팅 화면으로 바뀐다
  const pillRef = useRef(null);
  const originRef = useRef(null);   // 덮개 기준점(이 화면의 왼쪽 위)과 크기
  const [pillGrow, setPillGrow] = useState(null);   // { x, y, w, h }
  const growAnim = useRef(new Animated.Value(0)).current;
  const openChat = () => {
    if (pillGrow) return;
    const target = pillRef.current, origin = originRef.current;
    if (!target?.measureInWindow || !origin?.measureInWindow) { onAskAI('', { fromDock: true }); return; }
    origin.measureInWindow((ox, oy, ow, oh) => target.measureInWindow((x, y, w, h) => {
      growAnim.setValue(0);
      setPillGrow({ x: x - ox, y: y - oy, w, h, W: ow, H: oh });
      Animated.sequence([
        Animated.timing(growAnim, { toValue: 1, duration: 100, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(growAnim, { toValue: 2, duration: 170, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }),
      ]).start(() => {
        // 채팅 화면이 덮개와 같은 배경색으로 위에 그려지므로, 그린 뒤 덮개를 걷어도 깜빡이지 않는다
        onAskAI('', { fromDock: true });
        setTimeout(() => setPillGrow(null), 300);
      });
    }));
  };
  const [askText, setAskText] = useState('');
  const [askState, setAskState] = useState({ busy: false, reply: null });
  const askAbort = useRef(null);
  const startAsk = () => { if (!onAskInline) { hide(); onAskAI(query.trim()); return; } setAskText(query.trim()); setAskState({ busy: false, reply: null }); setAsking(true); };
  const sendAsk = async () => {
    const text = askText.trim();
    if (!text || askState.busy) return;
    askAbort.current?.abort(); const controller = new AbortController(); askAbort.current = controller;
    setAskState({ busy: true, reply: null });
    try {
      const reply = await onAskInline(text, controller.signal);
      if (controller.signal.aborted) return;
      if (!reply) { setAsking(false); hide(); return; }   // 화면 이동 같은 바로 처리된 요청
      setAskState({ busy: false, reply });
    } catch (error) {
      if (!controller.signal.aborted) setAskState({ busy: false, reply: { text: error?.message || 'AI 요청에 실패했어요.' } });
    }
  };
  const { width, height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');
  const [titleOnly, setTitleOnly] = useState(false);
  const [filters, setFilters] = useState(false);
  const filterAfterKeyboard = useRef(false);
  const [menu, setMenu] = useState(false);
  const [keyboard, setKeyboard] = useState(0); // 화면이 키보드만큼 줄지 않는 기기에서도 검색창을 키보드 위에 둔다
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', e => setKeyboard(e.endCoordinates?.height ?? 0));
    // 키보드가 다 내려간 뒤에 필터 시트를 연다 (내려가는 중에 시트가 같이 올라오면 화면이 출렁임)
    const down = Keyboard.addListener('keyboardDidHide', () => { setKeyboard(0); if (filterAfterKeyboard.current) { filterAfterKeyboard.current = false; setFilters(true); } });
    return () => { up.remove(); down.remove(); };
  }, []);
  const grow = useRef(new Animated.Value(0)).current;
  const input = useRef(null);
  const animate = to => Animated.timing(grow, { toValue: to, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: false });
  // focusSearch=false: AI 입력 바로 바로 열 때(검색창이 포커스를 가져가지 않게)
  const show = (focusSearch = true) => { setMenu(false); setOpen(true); animate(1).start(() => { if (focusSearch !== false) input.current?.focus(); }); };
  const hide = () => { filterAfterKeyboard.current = false; askAbort.current?.abort(); Keyboard.dismiss(); animate(0).start(() => { setOpen(false); setQuery(''); setAsking(false); }); };
  useEffect(() => {
    onOverlayChange?.(open || menu);
    return () => onOverlayChange?.(false);
  }, [open, menu, onOverlayChange]);
  useEffect(() => {
    if (!open && !menu) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (menu) { setMenu(false); return true; }
      hide();
      return true;
    });
    return () => back.remove();
  }, [open, menu]);

  const duplicateTitles = useMemo(() => duplicateTitleSet(docs, d => d.title), [docs]);
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = d => !q || d.title.toLowerCase().includes(q) || (!titleOnly && d.body.toLowerCase().includes(q));
    const list = docs.filter(hit).map(d => ({ ...d, time: sort === 'created' ? d.createdAt : d.updatedAt }));
    if (sort === 'title') return list.length ? [{ name: '제목순', items: list.sort((a, b) => a.title.localeCompare(b.title, 'ko')) }] : [];
    return groupByAge(list.sort((a, b) => b.time - a.time));
  }, [docs, query, sort, titleOnly]);
  const entities = useMemo(
    () => filterDockEntities({ query, titleOnly, tasks, projects, files, spaceNames }),
    [query, titleOnly, tasks, projects, files, spaceNames],
  );
  const entitySections = [
    { key: 'tasks', label: '일정 · 할 일', items: entities.tasks },
    { key: 'projects', label: '프로젝트', items: entities.projects },
    { key: 'files', label: '파일', items: entities.files },
  ].filter(section => section.items.length > 0);
  const entityIcon = type => (type === 'event' ? 'calendar' : type === 'task' ? 'checkSquare' : type === 'project' ? 'folder' : 'paperclip');
  const hasAnyResult = results.length > 0 || entitySections.length > 0;

  // 검색창 너비: 돋보기 원(44)에서 닫기 버튼만 남기고 루트 최대폭(412) 안에서 가로 전체로
  const dockWidth = Math.min(width, 412);
  const fieldWidth = grow.interpolate({ inputRange: [0, 1], outputRange: [44, Math.max(44, dockWidth - 32 - 44 - 8)] });
  const fade = grow.interpolate({ inputRange: [0, 0.5], outputRange: [1, 0], extrapolate: 'clamp' });

  return <>
    {open && <Animated.View accessibilityViewIsModal style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: c.background, opacity: grow }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 56, paddingBottom: 120 }}>
        <Text style={[s.pageTitle ?? {}, { color: c.text, fontSize: 26, fontWeight: '700', marginBottom: 12 }]} accessibilityRole="header">검색</Text>
        {asking ? <View style={{ minHeight: 52, justifyContent: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon name="sparkles" size={20} color={c.muted} />
            <TextInput autoFocus value={askText} onChangeText={setAskText} onSubmitEditing={sendAsk} returnKeyType="send" editable={!askState.busy}
              accessibilityLabel="AI에게 물어볼 내용" placeholder="AI에게 무엇이든 물어보기" placeholderTextColor={c.subtle}
              style={{ flex: 1, color: c.text, fontSize: 15, minHeight: 44, paddingVertical: 8 }} />
            {askState.busy ? <ActivityIndicator color={c.muted} accessibilityLabel="AI가 답하는 중" />
              : <Pressable accessibilityRole="button" accessibilityLabel="보내기" disabled={!askText.trim()} onPress={sendAsk} hitSlop={8}
                style={({ pressed }) => [{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, (pressed || !askText.trim()) && { opacity: .5 }]}>
                <Icon name="send" size={18} color={c.text} /></Pressable>}
          </View>
          {!!askState.reply && <View accessibilityLiveRegion="polite" style={{ paddingLeft: 30, paddingBottom: 10 }}>
            <Text selectable style={{ color: c.text, fontSize: 15, lineHeight: 22 }}>{askState.reply.text}</Text>
            {!!askState.reply.action && <Pressable accessibilityRole="button" onPress={() => { hide(); askState.reply.action.run(); }} hitSlop={6}
              style={({ pressed }) => [{ marginTop: 8, minHeight: 44, justifyContent: 'center' }, pressed && { opacity: .6 }]}>
              <Text style={{ color: c.muted, fontSize: 14, fontWeight: '600' }}>{askState.reply.action.label}</Text></Pressable>}
          </View>}
        </View>
        : <Pressable accessibilityRole="button" onPress={startAsk} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }, pressed && { opacity: .6 }]}>
          <Icon name="sparkles" size={20} color={c.muted} />
          <Text style={{ color: c.text, fontSize: 15, flex: 1 }} numberOfLines={1}>{query.trim() ? `AI에게 "${query.trim()}" 물어보기` : 'AI에게 무엇이든 물어보기'}</Text>
        </Pressable>}
        {results.map(group => <View key={group.name}>
          <Text style={[s.homeSectionLabel, { marginTop: 14, marginBottom: 4 }]}>{group.name}</Text>
          {group.items.map(d => {
            const sub = duplicateTitles.has(d.title) ? documentSubtitle(d) : '';
            const detail = [d.parent ? `(${d.parent})` : '', sub].filter(Boolean).join(' · ');
            return <Pressable key={d.id} accessibilityRole="button" onPress={() => { hide(); onOpen(d.id); }} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }, pressed && { opacity: .6 }]}>
              <Icon name="file" size={18} color={c.subtle} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.text, fontSize: 15 }} numberOfLines={1}>{d.title}</Text>
                {!!detail && <Text style={{ color: c.subtle, fontSize: 12, marginTop: 2 }} numberOfLines={1}>{detail}</Text>}
              </View>
            </Pressable>;
          })}
        </View>)}
        {entitySections.map(section => <View key={section.key}>
          <Text style={[s.homeSectionLabel, { marginTop: 14, marginBottom: 4 }]}>{section.label}</Text>
          {section.items.map(item => <Pressable key={`${item.type}-${item.id}`} accessibilityRole="button" onPress={() => { hide(); onOpenEntity?.(item); }} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }, pressed && { opacity: .6 }]}>
            <Icon name={entityIcon(item.type)} size={18} color={c.subtle} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.text, fontSize: 15 }} numberOfLines={1}>{item.title}</Text>
              {!!item.meta && <Text style={{ color: c.subtle, fontSize: 12, marginTop: 2 }} numberOfLines={1}>{item.meta}</Text>}
            </View>
          </Pressable>)}
        </View>)}
        {!hasAnyResult && <Text style={[s.emptyInline ?? {}, { color: c.subtle, marginTop: 16 }]}>{query.trim() ? '검색 결과가 없어요' : '아직 문서가 없어요'}</Text>}
      </ScrollView>
    </Animated.View>}

    {menu && <>
      <Pressable accessibilityLabel="새로 만들기 닫기" onPress={() => setMenu(false)} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View accessibilityViewIsModal style={{ position: 'absolute', right: 16, bottom: Math.max(10, bottomInset) + 60, minWidth: 180, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 10, paddingVertical: 4, elevation: 6, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } }}>
        {[['mic', '음성 메모', 'note'], ['calendar', '캘린더', 'calendar'], ['file', '문서', 'document'], ['folder', '프로젝트', 'project']].map(([icon, label, kind]) =>
          <Pressable key={kind} accessibilityRole="button" onPress={() => { setMenu(false); onAction(kind); }} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16 }, pressed && { backgroundColor: c.raised }]}>
            <Icon name={icon} size={18} color={c.muted} /><Text style={{ color: c.text, fontSize: 15 }}>{label}</Text>
          </Pressable>)}
      </View>
    </>}

    <View style={[s.homeDock, { gap: 8, paddingBottom: open && keyboard ? keyboard + bottomInset + 8 : Math.max(10, bottomInset), backgroundColor: c.background }]}>
      <Animated.View style={{ width: fieldWidth, height: 44, borderRadius: 22, backgroundColor: c.surface, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="검색" onPress={open ? () => input.current?.focus() : show} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="search" size={19} color={c.muted} />
        </Pressable>
        {open && <>
          <TextInput ref={input} accessibilityLabel="통합 검색" value={query} onChangeText={setQuery} placeholder="문서, 일정, 프로젝트 검색..." placeholderTextColor={c.subtle} returnKeyType="search"
            style={{ flex: 1, color: c.text, fontSize: 15, paddingVertical: 0 }} />
          <Pressable accessibilityRole="button" accessibilityLabel="검색 필터" onPress={() => { if (keyboard) { filterAfterKeyboard.current = true; Keyboard.dismiss(); } else setFilters(true); }} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="list" size={18} color={sort !== 'updated' || titleOnly ? c.text : c.muted} />
          </Pressable>
        </>}
      </Animated.View>
      {open ? <Pressable accessibilityRole="button" accessibilityLabel="검색 닫기" onPress={hide} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="x" size={18} color={c.muted} />
        </Pressable>
        : <Animated.View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, opacity: fade }}>
          <Pressable ref={pillRef} accessibilityRole="button" accessibilityLabel="AI에게 질문하기" onPress={openChat} style={({ pressed }) => [s.askPill, pressed && { opacity: .6 }]}>
            <Icon name="sparkles" size={17} color={c.muted} /><Text style={s.homeSearchText}>AI에게 질문하기</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="새로 만들기" accessibilityState={{ expanded: menu }} onPress={() => setMenu(!menu)} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="pencil" size={18} color={c.text} />
          </Pressable>
        </Animated.View>}
    </View>

    <View ref={originRef} collapsable={false} pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} />
    {!!pillGrow && <Animated.View pointerEvents="none" style={{ position: 'absolute', zIndex: 50, elevation: 50, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, overflow: 'hidden',
      backgroundColor: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [c.surface, c.surface, c.background] }),
      left: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [pillGrow.x, 0, 0] }),
      width: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [pillGrow.w, pillGrow.W, pillGrow.W] }),
      top: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [pillGrow.y, pillGrow.y, 0] }),
      height: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [pillGrow.h, pillGrow.h, pillGrow.H] }),
      borderRadius: growAnim.interpolate({ inputRange: [0, 1, 2], outputRange: [22, 22, 0] }) }}>
      <Animated.View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, opacity: growAnim.interpolate({ inputRange: [0, 1, 1.5, 2], outputRange: [1, 1, 0, 0] }) }}>
        <Icon name="sparkles" size={17} color={c.muted} /><Text style={s.homeSearchText}>AI에게 질문하기</Text>
      </Animated.View>
    </Animated.View>}

    <SheetModal visible={filters} onClose={() => setFilters(false)} label="검색 필터">
      <View style={s.handle} />
      <Text style={[s.sectionTitle, { textAlign: 'center', marginBottom: 8 }]}>필터</Text>
      {SORTS.map(([key, label]) => <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: sort === key }} onPress={() => setSort(key)} style={s.menuRow}>
        <Icon name="arrowUp" size={16} color={c.muted} /><Text style={[s.menuLabel, { flex: 1 }]}>{label}</Text>{sort === key && <Icon name="check" size={16} color={c.text} />}
      </Pressable>)}
      <View style={s.menuRow}>
        <Text style={{ color: c.muted, fontSize: 14, width: 24 }} numberOfLines={1}>Aa</Text><Text style={[s.menuLabel, { flex: 1 }]}>제목만</Text>
        <Switch accessibilityLabel="제목만 검색" value={titleOnly} onValueChange={setTitleOnly} trackColor={{ true: c.subtle, false: c.raised }} thumbColor={c.text} {...(Platform.OS === 'web' ? { activeThumbColor: c.text } : {})} />
      </View>
    </SheetModal>
  </>;
}
