// ============================================================
// NoticeScreen.js — 알림
// ============================================================

import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ScreenHeader from '../../../shared/components/ScreenHeader';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { colors, font, radius, spacing } from '../../../shared/theme/theme';
import Icon from '../../../shared/components/Icon';
import { Chip } from '../../../shared/components/Ui';
import { dateLabel } from '../../memo/components/MemoCard';
import { clearNotices, markAllRead, markRead, removeNotice, useNotices } from '../../../data/notices/NoticeStore';
import { enterSpace, getWorkspaces } from '../../../data/workspaces/WorkspaceStore';
import { maybeRuntime } from '../../../data/hooks';

const KIND = {
  agenda: { label: '안건', icon: 'folder' },
  schedule: { label: '일정', icon: 'calendar' },
  due: { label: '마감', icon: 'clock' },
  brief: { label: '브리핑', icon: 'file' },
  ai: { label: 'AI 확인', icon: 'sparkles' },
  project: { label: '프로젝트', icon: 'folder' },
};
const FILTERS = [{ id: 'all', label: '전체' }, ...Object.keys(KIND).map((k) => ({ id: k, label: KIND[k].label }))];

export default function NoticeScreen({ navigation }) {
  const all = useNotices();
  const [filter, setFilter] = useState('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const list = filter === 'all' ? all : all.filter((n) => n.kind === filter);
  const unread = all.filter((n) => !n.read).length;

  return (
    <View style={styles.root}>
      <ScreenHeader title="알림" onBack={navigation.goBack} />
      <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.content}>
        <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} active={filter === f.id} onPress={() => setFilter(f.id)} />
          ))}
        </ScrollView>
        {all.length > 0 && (
          <View style={styles.actions}>
            {unread > 0 ? (
              <Pressable accessibilityRole="button" onPress={markAllRead} hitSlop={8}>
                <Text style={styles.readAllText} numberOfLines={1}>안 읽은 {unread}개, 모두 읽음</Text>
              </Pressable>
            ) : (
              <Text style={styles.allRead}>모두 읽었어요</Text>
            )}
            <Pressable accessibilityRole="button" onPress={() => setConfirmClear(true)} hitSlop={8}>
              <Text style={styles.clear} numberOfLines={1}>모두 지우기</Text>
            </Pressable>
          </View>
        )}

        {list.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{all.length === 0 ? '새 알림이 없어요' : '이 종류의 알림이 없어요'}</Text>
            <Text style={styles.emptySub}>일정과 할 일 알림, 프로젝트 안건 변경이 여기에 모여요.{'\n'}일정 알림과 방해 금지 시간은 설정 &gt; 알림 설정에서 바꿀 수 있어요.</Text>
          </View>
        ) : (
          list.map((n) => {
            const k = KIND[n.kind] || KIND.project;
            const body = n.body?.replace(/ \u00b7 /g, ', ') ?? '';
            return (
              <Pressable
                key={n.id}
                accessibilityRole="button"
                accessibilityLabel={`${k.label} 알림 ${n.title}. ${body}`}
                onPress={() => {
                  markRead(n.id);
                  if (n.route) {
                    const workspaceId = n.params?.workspaceId;
                    if (workspaceId) {
                      const rt = maybeRuntime();
                      if (rt?.closedSpaces.has(workspaceId) || !getWorkspaces().some(workspace => workspace.id === workspaceId)) return;
                      enterSpace(workspaceId);
                    }
                    navigation.navigate(n.route, n.params);
                  }
                }}
                style={({ pressed }) => [styles.row, !n.read && styles.rowNew, pressed && { opacity: 0.72 }]}
              >
                <View style={[styles.iconWrap, !n.read && styles.iconWrapNew]}>
                  <Icon name={k.icon} size={18} color={n.read ? colors.subtle : colors.ink} />
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <View style={styles.titleRow}>
                    {!n.read && <View style={styles.dot} />}
                    <Text style={[styles.title, n.read && styles.titleRead]} numberOfLines={1}>{n.title}</Text>
                  </View>
                  <Text style={styles.body} numberOfLines={2}>{body}</Text>
                  <Text style={styles.time}>{k.label}, {dateLabel(n.at)}</Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="이 알림 지우기" onPress={() => removeNotice(n.id)} hitSlop={10} style={styles.dismissBtn}>
                  <Icon name="x" size={16} color={colors.subtle} />
                </Pressable>
              </Pressable>
            );
          })
        )}
      </ScrollView>
      <ConfirmDialog
        visible={confirmClear}
        title="알림을 모두 지울까요?"
        sub="지운 알림은 다시 볼 수 없어요."
        confirmText="모두 지우기"
        danger
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          clearNotices();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  content: { paddingHorizontal: 20, paddingBottom: spacing.xxl, gap: 4 },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  allRead: { fontSize: 13, color: colors.subtle },
  clear: { fontSize: 13, fontWeight: '500', color: colors.coral },
  chips: { gap: spacing.xs, paddingVertical: spacing.xs },
  readAllText: { fontSize: 13, fontWeight: '500', color: colors.ink },
  empty: { alignItems: 'center', paddingTop: 72, gap: spacing.sm },
  emptyTitle: { fontSize: 14, fontWeight: '500', color: colors.muted },
  emptySub: { fontSize: 13, color: colors.subtle, textAlign: 'center', lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 14, paddingHorizontal: 8, marginHorizontal: -8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, borderRadius: 6 },
  rowNew: { backgroundColor: colors.card },
  iconWrap: { width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  iconWrapNew: { backgroundColor: colors.raised },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.ink },
  title: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.ink, lineHeight: 21 },
  titleRead: { fontWeight: '500', color: colors.muted },
  body: { fontSize: 13, color: colors.muted, lineHeight: 19 },
  time: { fontSize: 12, color: colors.subtle, marginTop: 2 },
  dismissBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
});
