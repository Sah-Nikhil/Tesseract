// v0.45.1: an open folder or Tag: its name, and its Objects as cards. The two were one list already
// (v0.31.30); they are two views of the Vault now, so it lives here.

import { type ComponentProps, useCallback, useState } from 'react';
import { BackHandler, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import type { TesseractObject } from '@tesseract/shared';

import { View } from '@/tw';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { ObjectRow } from '@/components/ui/object-row';
import { EmptyState } from '@/components/ui/primitives';
import { RenameTitleDialog, renameTargetFor, type RenameTarget } from '@/components/ui/rename-title-dialog';
import { ScreenHeader } from '@/components/ui/screen-header';
import { useShrinkOnScroll } from '@/hooks/use-shrink-on-scroll';
import { isRenamable, openRouteFor } from '@/lib/object-display';

export type Empty = { icon: ComponentProps<typeof Ionicons>['name']; message: string; hint: string };

export function OpenedGroup({
  title,
  objects,
  empty,
  onBack,
}: {
  title: string;
  /** Undefined until they have been read. */
  objects: TesseractObject[] | undefined;
  empty: Empty;
  onBack: () => void;
}) {
  const router = useRouter();
  const top = useSectionTop();
  const shrink = useShrinkOnScroll();
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);

  // v0.31.17: Android's Back goes back to the folders, like the header's own button. Which folder is
  // open is the view's state, not a route, so Back would otherwise leave the Vault. Only while the view
  // is focused: it stays mounted under the others, and would swallow their Back too.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        onBack();
        return true;
      });
      return () => sub.remove();
    }, [onBack]),
  );

  return (
    <View className="flex-1 bg-background">
      <FlatList
        {...shrink}
        data={objects ?? []}
        keyExtractor={(o) => o.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }}
        ListHeaderComponent={
          <ScreenHeader top={top} title={title} titleEllipsize="middle" variant="hero" onBack={onBack} className="px-0 pb-4" />
        }
        renderItem={({ item }) => (
          <ObjectRow
            object={item}
            onPress={() => router.push(openRouteFor(item.type, item.id))}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
          />
        )}
        ListEmptyComponent={
          objects ? <EmptyState icon={empty.icon} message={empty.message} hint={empty.hint} className="py-16" /> : null
        }
      />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </View>
  );
}
