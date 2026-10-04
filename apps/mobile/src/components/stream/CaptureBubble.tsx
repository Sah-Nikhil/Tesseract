import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useWindowDimensions } from 'react-native';
import { formatDuration, type ObjectType, type TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable, useCSSVariable } from '@/tw';
import { AudioPlayer } from '@/components/ui/audio-player';
import { flattenTiptap } from '@/db/flatten';
import { useModels } from '@/hooks/useModels';
import { missingModelLabel, needsWhisper, parseStage, stageLabel } from '@/ai/pipelineStage';
import {
  draftSupersededByDesktop,
  memoBubbleView,
  WAITING_FOR_DESKTOP_LABEL,
  type MemoStatus,
} from '@/lib/memo-bubble';
import { TYPE_META } from '@/lib/object-display';
import { deriveSyncState, type SyncState } from '@/lib/sync-state';
import { digitRunMinWidth } from '@/lib/digit-width';
import { Attachment } from '@/components/ui/attachment';
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble';
import { useIconMuted } from '@/components/ui/primitives';
import { Text as UIText } from '@/components/ui/text';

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
  /** v0.30.6: the Vault's tag names, as last pulled (`SYNCED_TAG_NAMES_COL`). */
  syncedTags: string[];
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
  return <TypeLabel type="note" />;
}

/** v0.31: the icon-and-word header a Note has, for any type. A PDF or a video shared
 *  from another app is the first of its kind the phone itself creates, and without
 *  this its bubble was a bare file name with nothing to say what it was. */
function TypeLabel({ type }: { type: ObjectType }) {
  const color = useCSSVariable('--foreground');
  const meta = TYPE_META[type];
  return (
    <View className="flex-row items-center gap-1.5 mb-1">
      <Ionicons name={meta.icon} size={14} color={color} />
      <Text className="text-foreground text-xs font-medium">{meta.label}</Text>
    </View>
  );
}

/** The one line under a memo saying what this phone still owes it. A failure and a
 *  missing model are tappable — the line, not the whole bubble, so a tap on the player
 *  or the transcript never retries anything by accident. */
function MemoStatusLine({
  status,
  error,
  onRetry,
  onSetup,
}: {
  status: MemoStatus;
  error: string | null;
  onRetry: () => void;
  onSetup: () => void;
}) {
  if (status.kind === 'failed') {
    return (
      <Pressable onPress={onRetry} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry" className="mt-1">
        <Text className="text-destructive text-xs">{stageLabel(status.step)} failed — Tap to retry</Text>
        {/* v0.26 (ADR-0030 applied to mobile): the reason is the whole difference
            between a message a person can act on and one they can only be annoyed
            by — and the fallback says "not recorded", never "no reason", because a
            row that failed before migration 10 genuinely has none stored. */}
        <Text className="text-muted-foreground text-xs mt-0.5">{error ?? 'Reason not recorded.'}</Text>
      </Pressable>
    );
  }
  // D8: models not downloaded yet — offer setup rather than a perpetual spinner.
  if (status.kind === 'needsModel') {
    return (
      <Pressable
        onPress={onSetup}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={needsWhisper(status.step) ? 'Set up transcription' : 'Download the drafting model'}
        className="mt-1"
      >
        <Text className="text-muted-foreground text-xs">{missingModelLabel(status.step)}</Text>
      </Pressable>
    );
  }
  return (
    <Text className="text-muted-foreground text-xs mt-1">
      {needsWhisper(status.step) ? 'Transcribing…' : 'Drafting title & tags…'}
    </Text>
  );
}

// v0.12 D7: every state here is derived straight from the Object row — recording
// (local UI, before the row even exists) → transcribing (stage='transcribe') →
// drafted (stage='mold', then cleared + mobile_draft) → filed (post-sync,
// primaryCollectionId set — ReplyBubble below, unchanged since v0.11).
//
// v0.30.6: the stage is a line UNDER the memo, not a replacement for it. The bubble
// used to swap the player and the transcript out for "Drafting title & tags…" for the
// whole 30–60 s Qwen3 takes, although the transcript was already written; and it kept
// saying "Drafting" after the desktop's title had arrived. `lib/memo-bubble.ts` decides
// both, and is tested.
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

  const transcript = object.content ? flattenTiptap(object.content) : '';
  const view = memoBubbleView({
    stage: object.pendingPipeline,
    aiEnrichedBy: object.aiEnrichedBy,
    whisperReady,
    qwenReady,
    hasTranscript: transcript.length > 0,
    draftTags: object.draftTags,
    syncedTags: object.syncedTags,
    transcriptBy: object.transcriptBy ?? null,
  });

  return (
    <BubbleContent>
      <VoiceMemoLabel durationMs={object.durationMs} />
      <AudioPlayer memoId={object.id} uri={audioUri} durationMs={object.durationMs} />
      {/* v0.28 (ADR-0043): "No transcript", not 'Transcription pending…', when no
          stage is queued — nothing on this phone is going to transcribe it. That is
          the normal state of a memo restored by sync: `upsertFromServerInTx` excludes
          the mobile-local pipeline columns on purpose, so a pulled row arrives with
          neither a stage nor a `wav_path`. The desktop is what transcribes it (v0.28).
          While the phone IS transcribing, the status line says so and this is empty. */}
      {/* v0.31.10 (ADR-0049): a short memo's phone transcript is a draft the desktop
          replaces with its own; the label says so, and goes when that one arrives. */}
      {view.draftTranscript && (
        <UIText
          variant="overline"
          className="text-accent-text mt-1.5"
          accessibilityLabel="Draft transcript. The desktop will replace it."
        >
          Draft
        </UIText>
      )}
      {/* v0.31.11 (ADR-0050): a memo captured in `desktop` mode says who it is waiting
          on. It has no stage, so there is no status line and nothing to tap. */}
      {view.body !== 'hidden' && (
        <Text className="text-muted-foreground text-xs mt-1">
          {view.body === 'transcript'
            ? transcript
            : view.body === 'waitingForDesktop'
              ? WAITING_FOR_DESKTOP_LABEL
              : 'No transcript'}
        </Text>
      )}
      {view.tags.length > 0 && (
        <View className="flex-row flex-wrap gap-1 mt-1">
          {view.tags.map((tag) => (
            <View key={tag} className="flex-row items-center gap-1 bg-muted rounded-full px-2 py-0.5">
              {/* D7/§5.4: a subtle "draft" dot while ai_enriched_by is still mobile_draft
                  — legibility of the two-pass design, gone once desktop refines it.
                  bg-primary (not bg-accent — accent ≈ muted, invisible on this chip). */}
              {view.draftTags && <View className="w-1.5 h-1.5 rounded-full bg-primary" />}
              <Text className="text-[11px] text-muted-foreground">{tag}</Text>
            </View>
          ))}
        </View>
      )}
      {view.status && (
        <MemoStatusLine
          status={view.status}
          error={object.pipelineError}
          onRetry={() => onRetryPipeline?.(object.id)}
          onSetup={() => router.push('/settings')}
        />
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
    case 'pdf':
    case 'video':
      return (
        <BubbleContent>
          <TypeLabel type={object.type} />
          <Text className="text-foreground">{bubbleText(object)}</Text>
        </BubbleContent>
      );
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
  // v0.30.6: a failed drafting step the desktop has since titled is not a failure any
  // more, so it must not paint the bubble red (`lib/memo-bubble.ts`).
  const failed =
    object.pendingPipeline !== null &&
    parseStage(object.pendingPipeline).failed &&
    !draftSupersededByDesktop(object.pendingPipeline, object.aiEnrichedBy);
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
