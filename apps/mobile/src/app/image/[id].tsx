import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ensureAttachmentDownloaded } from '@/api/attachments';
import { EmptyState } from '@/components/ui/primitives';
import { useTokens } from '@/hooks/use-tokens';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { getObject } from '@/db/queries';
import { DOUBLE_TAP_SCALE, MIN_SCALE, clampOffset, clampScale, fitContain } from '@/lib/image-zoom';
import { View } from '@/tw';
import { Image } from '@/tw/image';

/**
 * v0.20.7 — the full-screen photo preview, opened by tapping an image bubble in the
 * Capture Stream.
 *
 * Until this screen existed, tapping a photo did **nothing at all**: `CaptureBubble`
 * rendered `<Attachment imageUri={...} />` with no `onPress`, and `Attachment` only
 * wraps its body in a `Pressable` when it is given one — so a 200×150 thumbnail was
 * the entire mobile experience of an image Object. The desktop has had
 * `components/ImageLightbox.tsx` since v0.15.
 *
 * Routed by **Object id, not by file URI**, matching `/note/[id]`: the local path is
 * a `file://` URI that would have to be percent-encoded through the router, and the
 * attachment may not have been downloaded yet when the tap happens. Resolving it here
 * through `ensureAttachmentDownloaded` means the same lazy-download path the Stream
 * uses also serves the viewer, and re-opening a photo whose download failed retries it.
 *
 * Deliberately **not** carrying desktop's "Copy image": that needs a share/clipboard
 * dependency this app doesn't have, and the phone's own share sheet is the native
 * gesture for it. Noted in docs/records/KNOWN_ISSUES.md § v0.20.7.
 */
export default function ImageViewerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const tokens = useTokens();

  // Same lazy-download call the Stream makes (api/attachments.ts). It returns null
  // while the bytes aren't on this device — the placeholder below, retried on refetch.
  const { data: uri = null } = useQuery({
    queryKey: ['attachmentFile', id],
    queryFn: async () => {
      const db = await getDb();
      return ensureAttachmentDownloaded(db, id);
    },
    refetchInterval: (query) => (query.state.data ? false : 4000),
  });

  const { data: object } = useQuery({
    queryKey: ['note', id], // same key the note screen uses — one cached row, not two
    queryFn: async () => {
      const db = await getDb();
      return getObject(db, id);
    },
  });

  const scale = useSharedValue(MIN_SCALE);
  const savedScale = useSharedValue(MIN_SCALE);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  // Container box (onLayout) and the photo's intrinsic size (expo-image's onLoad).
  // They land in either order, and `fitContain` returns a zero box until both have —
  // which makes every pan bound zero, i.e. the image simply doesn't move yet.
  const container = useSharedValue({ w: 0, h: 0 });
  const natural = useSharedValue({ w: 0, h: 0 });

  /** Pull both offsets back inside the bounds implied by the current scale. Called
   *  on gesture end, which is what makes a pinch-out release snap back to centre. */
  const settle = () => {
    'worklet';
    const fit = fitContain(natural.value.w, natural.value.h, container.value.w, container.value.h);
    const nextX = clampOffset(tx.value, fit.width, container.value.w, scale.value);
    const nextY = clampOffset(ty.value, fit.height, container.value.h, scale.value);
    tx.value = withTiming(nextX);
    ty.value = withTiming(nextY);
    savedTx.value = nextX;
    savedTy.value = nextY;
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = clampScale(savedScale.value * e.scale);
    })
    .onEnd(() => {
      savedScale.value = scale.value;
      settle();
    });

  // No `enabled` guard on the pan: at 1× the clamp's bounds are zero on both axes
  // (maxOffset returns 0 while the scaled content still fits), so dragging an
  // unzoomed photo is already a no-op. One less piece of state to keep in step.
  const pan = Gesture.Pan()
    .onUpdate((e) => {
      const fit = fitContain(natural.value.w, natural.value.h, container.value.w, container.value.h);
      tx.value = clampOffset(savedTx.value + e.translationX, fit.width, container.value.w, scale.value);
      ty.value = clampOffset(savedTy.value + e.translationY, fit.height, container.value.h, scale.value);
    })
    .onEnd(() => {
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      const zoomed = scale.value > MIN_SCALE;
      const next = zoomed ? MIN_SCALE : DOUBLE_TAP_SCALE;
      scale.value = withTiming(next);
      savedScale.value = next;
      if (zoomed) {
        // Zooming back out re-centres; zooming in keeps whatever centre we had.
        tx.value = withTiming(0);
        ty.value = withTiming(0);
        savedTx.value = 0;
        savedTy.value = 0;
      }
    });

  // `.runOnJS(true)` rather than a `runOnJS(...)` wrapper: this callback only calls
  // the router, so there is nothing for it to do on the UI thread.
  const singleTap = Gesture.Tap()
    .numberOfTaps(1)
    .runOnJS(true)
    .onEnd(() => {
      router.back();
    });

  const gesture = Gesture.Race(
    Gesture.Simultaneous(pinch, pan),
    // Exclusive, so a double-tap-to-zoom doesn't also fire the tap-to-dismiss.
    Gesture.Exclusive(doubleTap, singleTap),
  );

  const animatedStyle = useAnimatedStyle(() => ({
    // Translate first, then scale: the translation stays in the parent's (unscaled)
    // coordinate space, so a pan delta is screen pixels — which is the unit
    // `clampOffset` bounds it in.
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  const title = object?.title ?? object?.aiTitle ?? null;

  return (
    <View className="flex-1 bg-background">
      {/* Root Stack is headerShown:false, so this screen owns its top inset.
          v0.24: chrome only — the gesture composition below and `lib/image-zoom`'s
          worklets are deliberately untouched, since none of that has ever run on a
          device (KNOWN_ISSUES § v0.20.7) and a restyle is no place to disturb it.
          No `Bloom` here either: this screen's subject is a photograph, and warm
          light cast over it would shift the colours of the thing being viewed. */}
      <View
        className="flex-row items-center gap-3 px-4 pb-3"
        style={{ paddingTop: insets.top + 12 }}
      >
        <PressableSurface
          onPress={() => router.back()}
          accessibilityLabel="Back"
          scaleTo={0.9}
          hitSlop={hitSlopFor(36)}
          className="h-[36px] w-[36px] items-center justify-center rounded-full bg-surface-raised"
        >
          <Ionicons name="chevron-back" size={20} color={tokens.foreground} />
        </PressableSurface>
        {title ? (
          <Text variant="label" className="flex-1" numberOfLines={1}>
            {title}
          </Text>
        ) : null}
      </View>

      <View
        className="flex-1 overflow-hidden"
        onLayout={(e) => {
          container.value = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
        }}
      >
        {uri ? (
          <GestureDetector gesture={gesture}>
            <Animated.View style={[{ flex: 1 }, animatedStyle]}>
              <Image
                source={{ uri }}
                style={{ width: '100%', height: '100%' }}
                contentFit="contain"
                onLoad={(e) => {
                  natural.value = { w: e.source.width, h: e.source.height };
                }}
                accessibilityLabel="Photo"
              />
            </Animated.View>
          </GestureDetector>
        ) : (
          <EmptyState
            icon="image-outline"
            message="Photo not on this device yet"
            hint="It downloads the next time the desktop is reachable."
            className="flex-1 justify-center"
          />
        )}
      </View>

      <View className="items-center" style={{ paddingBottom: insets.bottom + 12, paddingTop: 8 }}>
        {/* The hint sits in a chip rather than as loose text: over a photograph
            that can be any colour, bare muted text is unreadable about half the
            time. */}
        <View className="rounded-full bg-surface-raised px-3 py-1.5">
          <Text variant="caption">
            {uri ? 'Pinch or double-tap to zoom · tap to close' : 'Waiting for the desktop'}
          </Text>
        </View>
      </View>
    </View>
  );
}
