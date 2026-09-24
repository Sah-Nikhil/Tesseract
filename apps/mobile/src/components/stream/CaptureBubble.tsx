import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useWindowDimensions } from 'react-native';
import { formatDuration, type TesseractObject } from '@tesseract/shared';

import { View, Text, useCSSVariable } from '@/tw';
import { AudioPlayer } from '@/components/ui/audio-player';
import { flattenTiptap } from '@/db/flatten';
import { useModels } from '@/hooks/useModels';
import { missingModelLabel, parseStage, stageLabel } from '@/ai/pipelineStage';
import { deriveSyncState, type SyncState } from '@/lib/sync-state';
import { digitRunMinWidth } from '@/lib/digit-width';
import { Attachment } from '@/components/ui/attachment';
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble';
import { useIconMuted } from '@/components/ui/primitives';

/** TesseractObject plus the mobile-local bolt-ons `listCaptureStream` selects:
 * v0.12's pipeline state and the two sync-stage flags (queries.ts). */
export type StreamObject = TesseractObject & {
  needsPush: boolean;
  pendingPipeline: string | null;
  /** v0.26 (ADR-0041/ADR-0030): why the last attempt failed. NULL on a row that
   *  failed before migration 10 existed, which is a different claim from "there was
   *  no reason" and is rendered as such. */
  pipelineError: string | null;
  draftTags: string[] | null;
  attachmentPending: boolean;
};

function bubbleText(object: TesseractObject): string {
  if (object.title) return object.title;
  const flat = flattenTiptap(object.content);
  return flat || '(empty)';
}

/** "🎙️ Voice memo" header row, now an icon + label (matches the bubble's text color).
 *  v0.16.1: carries the recorded length — this is the "duration + pending-transcript
 *  state" the v0.11 D6 bubble spec asked for, which until now only existed as a
 *  string baked into the Object's title. */
function VoiceMemoLabel({ durationMs }: { durationMs?: number | null }) {
  const color = useCSSVariable('--foreground');
  const { fontScale } = useWindowDimensions();
  const duration = formatDuration(durationMs);
  return (
    <View className="flex-row items-center gap-1.5">
      <Ionicons name="mic" size={16} color={color} />
      <Text className="text-foreground">Voice memo</Text>
      {/* v0.30.3: 3-second memos drew "0:0" here. The box came back 54 px where the
          text needs 55.01, and Android wrapped the last digit out of sight. A floor on
          the width, from the font's own metrics, is what stops it (lib/digit-width.ts).
          12 is `text-xs`. */}
      {duration && (
        <Text
          className="text-muted-foreground text-xs shrink-0"
          style={{ minWidth: digitRunMinWidth(duration, 12, fontScale) }}
        >
          {duration}
        </Text>
      )}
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
  audioUri,
  onRetryPipeline,
}: {
  object: StreamObject;
  audioUri: string | null;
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
        <BubbleContent onPress={() => onRetryPipeline?.(object.id)} accessibilityLabel="Retry">
          <VoiceMemoLabel durationMs={object.durationMs} />
          <Text className="text-destructive text-xs mt-1">
            {stageLabel(step)} failed — Tap to retry
          </Text>
          {/* v0.26 (ADR-0030 applied to mobile): the bubble used to say only that
              something failed. The reason is the whole difference between a message
              a person can act on and one they can only be annoyed by — and the
              fallback says "not recorded", never "no reason", because a row that
              failed before migration 10 genuinely has none stored. */}
          <Text className="text-muted-foreground text-xs mt-0.5">
            {object.pipelineError ?? 'Reason not recorded.'}
          </Text>
        </BubbleContent>
      );
    }

    // D8: models not downloaded yet — offer setup rather than a perpetual spinner.
    if (!modelReady) {
      return (
        <BubbleContent
          onPress={() => router.push('/settings')}
          accessibilityLabel={step === 'transcribe' ? 'Set up transcription' : 'Download the drafting model'}
        >
          <VoiceMemoLabel durationMs={object.durationMs} />
          <Text className="text-muted-foreground text-xs mt-1">{missingModelLabel(step)}</Text>
        </BubbleContent>
      );
    }

    return (
      <BubbleContent>
        <VoiceMemoLabel durationMs={object.durationMs} />
        <Text className="text-muted-foreground text-xs mt-1">
          {step === 'transcribe' ? 'Transcribing…' : 'Drafting title & tags…'}
        </Text>
      </BubbleContent>
    );
  }

  // No pipeline in flight: either done (mobile_draft/desktop) or never started.
  return (
    <BubbleContent>
      <VoiceMemoLabel durationMs={object.durationMs} />
      <AudioPlayer uri={audioUri} durationMs={object.durationMs} />
      {/* v0.28 (ADR-0043): this used to read 'Transcription pending…' for every
          memo with no content, which is a promise nothing had been asked to keep.
          Reaching here means `pending_pipeline` is NULL — no stage, so no queue
          entry, so nothing on this phone is going to transcribe it. That is the
          normal state of a memo restored by sync: `upsertFromServerInTx` excludes
          the mobile-local pipeline columns on purpose, so a pulled row arrives
          with neither a stage nor a `wav_path` and the queue screen correctly
          shows nothing. The old string is what made that look like a lost job.
          Says "No transcript" until v0.29 gives this row an action worth
          offering; the desktop is what actually transcribes it (v0.28). */}
      <Text className="text-muted-foreground text-xs mt-1">
        {object.content ? flattenTiptap(object.content) : 'No transcript'}
      </Text>
      {object.draftTags && object.draftTags.length > 0 && (
        <View className="flex-row flex-wrap gap-1 mt-1">
          {object.draftTags.map((tag) => (
            <View key={tag} className="flex-row items-center gap-1 bg-muted rounded-full px-2 py-0.5">
              {/* D7/§5.4: a subtle "draft" dot while ai_enriched_by is still mobile_draft
                  — legibility of the two-pass design, gone once desktop refines it.
                  bg-primary (not bg-accent — accent ≈ muted, invisible on this chip). */}
              {object.aiEnrichedBy === 'mobile_draft' && <View className="w-1.5 h-1.5 rounded-full bg-primary" />}
              <Text className="text-[11px] text-muted-foreground">{tag}</Text>
            </View>
          ))}
        </View>
      )}
    </BubbleContent>
  );
}

// v0.11 D6 (ADR-0007): a bubble is a plain rendering of the Object's current state
// — there is no separate "message" model. Renderer chosen by `type`.
function CaptureBody({
  object,
  attachmentUri,
  syncState,
  onRetryPipeline,
}: {
  object: StreamObject;
  // v0.16.1: was `imageUri` — the same lazily-downloaded primary-attachment path
  // now also feeds the voice memo's audio player, so the name is type-neutral.
  attachmentUri: string | null;
  syncState: SyncState;
  onRetryPipeline?: (id: string) => void;
}) {
  const router = useRouter();
  switch (object.type) {
    case 'image':
      // The Attachment's veil is where an image's mobile→desktop progress shows.
      // v0.20.7: and tapping it opens the full-screen viewer (`/image/[id]`). Guarded
      // on the URI because `Attachment` renders a "downloading…" placeholder without
      // one, and a viewer for bytes this device hasn't got has nothing to show.
      return (
        <Attachment
          imageUri={attachmentUri}
          syncState={syncState}
          onPress={attachmentUri ? () => router.push(`/image/${object.id}`) : undefined}
          accessibilityLabel="Open photo"
        />
      );
    case 'voice_memo':
      return <VoiceMemoBubble object={object} audioUri={attachmentUri} onRetryPipeline={onRetryPipeline} />;
    case 'note':
      return (
        <BubbleContent>
          <NoteLabel />
          <Text className="text-foreground">{bubbleText(object)}</Text>
        </BubbleContent>
      );
    case 'bookmark':
    case 'website': {
      // v0.18.2: the comment is a real field (`object_ext_bookmark`), rendered
      // *alongside* the link rather than in place of its name. Title chain stays
      // `title ?? aiTitle ?? url` — the desktop's fetched og:title lands in aiTitle.
      const heading = object.title ?? object.aiTitle ?? object.content;
      const comment = object.extBookmark?.comment ?? null;
      return (
        <BubbleContent>
          <Text className="text-foreground font-medium">{heading}</Text>
          {heading !== object.content && object.content && (
            <Text className="text-muted-foreground text-xs mt-1" numberOfLines={1}>
              {object.content}
            </Text>
          )}
          {comment && (
            <Text className="text-foreground text-sm mt-2 border-l-2 border-accent-text pl-2">
              {comment}
            </Text>
          )}
        </BubbleContent>
      );
    }
    default:
      return (
        <BubbleContent>
          <Text className="text-foreground">{bubbleText(object)}</Text>
        </BubbleContent>
      );
  }
}

/** Non-image captures get a small trailing-edge glyph while unpushed (images
 * carry the Attachment veil instead — no double indicator). */
function SyncGlyph({ state }: { state: SyncState }) {
  const iconMuted = useIconMuted();
  if (state === 'synced') return null;
  return (
    <Ionicons
      name={state === 'pending' ? 'time-outline' : 'cloud-upload-outline'}
      size={12}
      color={iconMuted}
      accessibilityLabel={state === 'pending' ? 'Waiting to sync' : 'Uploading'}
    />
  );
}

/** D6: the "AI reply" is just the same Object's state after a later sync pulled
 * desktop's Sync/enrichment results — not a stored reply. Rendered whenever either
 * signal is present; no animation infra this phase (flagged simplification). */
function ReplyBubble({ object }: { object: TesseractObject }) {
  if (!object.primaryCollectionId && !object.aiTitle) return null;
  return (
    <Bubble align="start" variant="tinted">
      {/* Labelled, because an unlabelled bubble on the other side is only
          identifiable by its alignment — and the two voices used to render in
          the identical fill (see bubble.tsx's `tinted` note). */}
      <Text className="text-accent-text text-[10px] font-semibold uppercase tracking-[1.2px]">
        Tesseract AI
      </Text>
      {object.aiTitle && (
        <Text className="text-foreground text-sm font-medium mt-0.5">{object.aiTitle}</Text>
      )}
      {object.primaryCollectionId && (
        <Text className="text-muted-foreground text-xs mt-0.5">Filed</Text>
      )}
    </Bubble>
  );
}

export function CaptureBubble({
  object,
  attachmentUri,
  onRetryPipeline,
}: {
  object: StreamObject;
  attachmentUri: string | null;
  onRetryPipeline?: (id: string) => void;
}) {
  const syncState = deriveSyncState(object.needsPush, object.attachmentPending);
  const failed = object.pendingPipeline ? parseStage(object.pendingPipeline).failed : false;
  // The capture and its AI reply are consecutive turns about one Object — the
  // natural BubbleGroup in this domain (the group owns the inter-item margin).
  return (
    <BubbleGroup>
      <View className="flex-row items-end justify-end gap-1.5">
        {object.type !== 'image' && <SyncGlyph state={syncState} />}
        <Bubble align="end" variant={failed ? 'destructive' : 'secondary'}>
          <CaptureBody
            object={object}
            attachmentUri={attachmentUri}
            syncState={syncState}
            onRetryPipeline={onRetryPipeline}
          />
        </Bubble>
      </View>
      <ReplyBubble object={object} />
    </BubbleGroup>
  );
}
