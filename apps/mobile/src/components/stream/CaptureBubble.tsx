import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import type { TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable, useCSSVariable } from '@/tw';
import { flattenTiptap } from '@/db/flatten';
import { useModels } from '@/hooks/useModels';
import { parseStage } from '@/ai/pipelineStage';

/** TesseractObject plus v0.12's mobile-local pipeline bolt-ons (queries.ts's
 * `listCaptureStream`) — CaptureBubble is the one consumer that reads them. */
export type StreamObject = TesseractObject & {
  pendingPipeline: string | null;
  draftTags: string[] | null;
};

function bubbleText(object: TesseractObject): string {
  if (object.title) return object.title;
  const flat = flattenTiptap(object.content);
  return flat || '(empty)';
}

/** "🎙️ Voice memo" header row, now an icon + label (matches the bubble's text color). */
function VoiceMemoLabel() {
  const color = useCSSVariable('--foreground');
  return (
    <View className="flex-row items-center gap-1.5">
      <Ionicons name="mic" size={16} color={color} />
      <Text className="text-foreground">Voice memo</Text>
    </View>
  );
}

/** Same idiom as VoiceMemoLabel above — a note bubble otherwise looks identical to
 * a plain chat message (default case just prints text), so it needs its own marker
 * too. Icon matches the Notes tab's own icon (_layout.tsx's 'document-text'). */
function NoteLabel() {
  const color = useCSSVariable('--foreground');
  return (
    <View className="flex-row items-center gap-1.5 mb-1">
      <Ionicons name="document-text" size={14} color={color} />
      <Text className="text-foreground text-xs font-medium">Note</Text>
    </View>
  );
}

// v0.12 D7: every state here is derived straight from the Object row — recording
// (local UI, before the row even exists) → transcribing (stage='transcribe') →
// drafted (stage='mold', then cleared + mobile_draft) → filed (post-sync,
// primaryCollectionId set — ReplyBubble below, unchanged since v0.11).
function VoiceMemoBubble({
  object,
  onRetryPipeline,
}: {
  object: StreamObject;
  onRetryPipeline?: (id: string) => void;
}) {
  const router = useRouter();
  const { models } = useModels();
  const whisperReady = models.find((m) => m.descriptor.key === 'whisperTurbo')?.downloaded ?? false;
  const qwenReady = models.find((m) => m.descriptor.key === 'qwen3')?.downloaded ?? false;

  const stage = object.pendingPipeline;
  if (stage) {
    const { step, failed } = parseStage(stage);
    const modelReady = step === 'transcribe' ? whisperReady : qwenReady;

    if (failed) {
      return (
        <Pressable onPress={() => onRetryPipeline?.(object.id)} accessibilityLabel="Retry">
          <VoiceMemoLabel />
          <Text className="text-destructive text-xs mt-1">
            {step === 'transcribe' ? 'Transcription' : 'Drafting'} failed — Tap to retry
          </Text>
        </Pressable>
      );
    }

    // D8: models not downloaded yet — offer setup rather than a perpetual spinner.
    if (!modelReady) {
      return (
        <Pressable onPress={() => router.push('/settings')} accessibilityLabel="Set up transcription">
          <VoiceMemoLabel />
          <Text className="text-muted-foreground text-xs mt-1">Tap to set up transcription</Text>
        </Pressable>
      );
    }

    return (
      <View>
        <VoiceMemoLabel />
        <Text className="text-muted-foreground text-xs mt-1">
          {step === 'transcribe' ? 'Transcribing…' : 'Drafting title & tags…'}
        </Text>
      </View>
    );
  }

  // No pipeline in flight: either done (mobile_draft/desktop) or never started.
  return (
    <View>
      <VoiceMemoLabel />
      <Text className="text-muted-foreground text-xs mt-1">
        {object.content ? flattenTiptap(object.content) : 'Transcription pending…'}
      </Text>
      {object.draftTags && object.draftTags.length > 0 && (
        <View className="flex-row flex-wrap gap-1 mt-1">
          {object.draftTags.map((tag) => (
            <View key={tag} className="flex-row items-center gap-1 bg-muted rounded-full px-2 py-0.5">
              {/* D7/§5.4: a subtle "draft" dot while ai_enriched_by is still mobile_draft
                  — legibility of the two-pass design, gone once desktop refines it. */}
              {object.aiEnrichedBy === 'mobile_draft' && <View className="w-1.5 h-1.5 rounded-full bg-accent" />}
              <Text className="text-[10px] text-muted-foreground">{tag}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// v0.11 D6 (ADR-0007): a bubble is a plain rendering of the Object's current state
// — there is no separate "message" model. Renderer chosen by `type`.
function BubbleContent({
  object,
  imageUri,
  onRetryPipeline,
}: {
  object: StreamObject;
  imageUri: string | null;
  onRetryPipeline?: (id: string) => void;
}) {
  switch (object.type) {
    case 'image':
      return imageUri ? (
        <Image source={{ uri: imageUri }} style={{ width: 200, height: 150, borderRadius: 8 }} contentFit="cover" />
      ) : (
        <View className="w-[200px] h-[150px] rounded-lg bg-muted items-center justify-center">
          <Text className="text-muted-foreground text-xs">Photo (uploading…)</Text>
        </View>
      );
    case 'voice_memo':
      return <VoiceMemoBubble object={object} onRetryPipeline={onRetryPipeline} />;
    case 'note':
      return (
        <View>
          <NoteLabel />
          <Text className="text-foreground">{bubbleText(object)}</Text>
        </View>
      );
    case 'bookmark':
    case 'website':
      return (
        <View>
          <Text className="text-foreground font-medium">{object.title ?? object.content}</Text>
          {object.title && object.content && (
            <Text className="text-muted-foreground text-xs mt-1" numberOfLines={1}>
              {object.content}
            </Text>
          )}
        </View>
      );
    default:
      return <Text className="text-foreground">{bubbleText(object)}</Text>;
  }
}

/** D6: the "AI reply" is just the same Object's state after a later sync pulled
 * desktop's Sync/enrichment results — not a stored reply. Rendered whenever either
 * signal is present; no animation infra this phase (flagged simplification). */
function ReplyBubble({ object }: { object: TesseractObject }) {
  if (!object.primaryCollectionId && !object.aiTitle) return null;
  return (
    <View className="self-start bg-accent/50 rounded-2xl rounded-tl-sm px-3 py-2 mt-1 max-w-[80%]">
      {object.aiTitle && <Text className="text-accent-foreground text-sm font-medium">{object.aiTitle}</Text>}
      {object.primaryCollectionId && (
        <Text className="text-accent-foreground/70 text-xs mt-0.5">Filed</Text>
      )}
    </View>
  );
}

export function CaptureBubble({
  object,
  imageUri,
  onRetryPipeline,
}: {
  object: StreamObject;
  imageUri: string | null;
  onRetryPipeline?: (id: string) => void;
}) {
  return (
    <View className="mb-2">
      <View className="self-end bg-primary rounded-2xl rounded-tr-sm px-3 py-2 max-w-[80%]">
        <BubbleContent object={object} imageUri={imageUri} onRetryPipeline={onRetryPipeline} />
      </View>
      <ReplyBubble object={object} />
    </View>
  );
}
