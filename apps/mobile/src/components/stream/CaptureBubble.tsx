import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { View as NativeView } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { partialAcceptHint, type ObjectType, type TesseractObject } from '@tesseract/shared';

import { View, Text, Pressable, useCSSVariable } from '@/tw';
import { AudioPlayer } from '@/components/ui/audio-player';
import { flattenTiptap } from '@/db/flatten';
import { useModelReadiness, useSetupLanguages } from '@/hooks/useModels';
import { ADD_LANGUAGES_PARAM, coverageIncludes, uncoveredMemoPrompt } from '@/ai/setup/memoCoverage';
import { missingModelLabel, needsWhisper, parseStage, stageLabel } from '@/ai/pipelineStage';
import {
  desktopFailureText,
  desktopRetryHint,
  draftSupersededByDesktop,
  isIncompleteTranscriptMark,
  isWrongScriptMark,
  memoBubbleView,
  streamPreview,
  WAITING_FOR_DESKTOP_LABEL,
  type MemoStatus,
} from '@/lib/memo-bubble';
import { cn } from '@/lib/cn';
import { openRouteFor, TYPE_META } from '@/lib/object-display';
import { usePartialAcceptAfter } from '@/lib/partial-accept-store';
import { deriveSyncState, type SyncState } from '@/lib/sync-state';
import { Attachment } from '@/components/ui/attachment';
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble';
import { useIconMuted } from '@/components/ui/primitives';
import { Text as UIText } from '@/components/ui/text';
import { hitSlopFor } from '@/components/ui/pressable-surface';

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
  /** v0.37 (ADR-0060): the memo's capture languages (`speech_languages`; NULL reads as English). */
  speechLanguages: string[];
};

function bubbleText(object: TesseractObject): string {
  if (object.title) return object.title;
  const flat = flattenTiptap(object.content);
  return flat || '(empty)';
}

/** v0.40 (the user's request of 2026-12-23): a name takes one line, and a long one is shortened in
 *  the middle, so its end stays readable, like a folder's name on its own screen. */
function BubbleTitle({ children, className }: { children: string; className?: string }) {
  return (
    <Text className={cn('text-foreground', className)} numberOfLines={1} ellipsizeMode="middle">
      {children}
    </Text>
  );
}

/** A note bubble otherwise looks identical to a plain chat message (default case just
 * prints text), so it needs its own marker too. Icon matches the Notes tab's own icon
 * (_layout.tsx's 'document-text'). */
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

/**
 * v0.37 (ADR-0058, 2026-12-08): an Incomplete memo's two actions — the user's decision. The
 * reason (what stopped the run, or a re-run's own error) on top; "Transcribe again" runs the
 * ordinary retry on the kept WAV; "Keep this text" clears the mark, so the desktop titles it.
 * The hint says when the Vault keeps it automatically (the desktop runs that clock). Each
 * action is its own target (48 dp), not the whole line.
 */
function IncompleteActions({
  error,
  hint,
  onRetry,
  onKeep,
}: {
  error: string | null;
  hint: string | null;
  onRetry: () => void;
  onKeep: () => void;
}) {
  return (
    <View className="mt-1">
      <Text className="text-muted-foreground text-xs">{error ?? 'The transcription stopped early.'}</Text>
      <View className="flex-row gap-4 mt-1">
        <Pressable onPress={onRetry} hitSlop={hitSlopFor(20)} accessibilityRole="button" accessibilityLabel="Transcribe again">
          <Text className="text-accent-text text-xs">Transcribe again</Text>
        </Pressable>
        <Pressable onPress={onKeep} hitSlop={hitSlopFor(20)} accessibilityRole="button" accessibilityLabel="Keep this text">
          <Text className="text-accent-text text-xs">Keep this text</Text>
        </Pressable>
      </View>
      {hint ? <Text className="text-muted-foreground text-xs mt-0.5">{hint}</Text> : null}
    </View>
  );
}

/**
 * v0.40: the first lines of a memo's transcript or of a note with no title. "Read more", or a double
 * tap on the words, opens its own screen, which has all of them.
 */
function TextPreview({
  full,
  className,
  readMoreLabel,
  onOpen,
}: {
  full: string;
  className: string;
  readMoreLabel: string;
  onOpen: () => void;
}) {
  const { text, cut } = streamPreview(full);
  const doubleTap = Gesture.Tap().numberOfTaps(2).runOnJS(true).onEnd((_e, success) => {
    if (success) onOpen();
  });
  return (
    <>
      <GestureDetector gesture={doubleTap}>
        <NativeView collapsable={false}>
          <Text className={className}>{text}</Text>
        </NativeView>
      </GestureDetector>
      {cut ? (
        <Pressable
          onPress={onOpen}
          hitSlop={hitSlopFor(20)}
          accessibilityRole="button"
          accessibilityLabel={readMoreLabel}
          className="mt-0.5 self-start"
        >
          <Text className="text-accent-text text-xs font-medium">Read more</Text>
        </Pressable>
      ) : null}
    </>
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
  // v0.37.1: the transcript stayed in a script none of the memo's languages use, so nothing was
  // kept. Not a red failure: what happened in plain words, and the retry the user can choose.
  if (status.kind === 'wrongScript') {
    return (
      <View className="mt-1">
        <Text className="text-muted-foreground text-xs">{error ?? 'Couldn\'t transcribe this memo.'}</Text>
        <Pressable onPress={onRetry} hitSlop={hitSlopFor(20)} accessibilityRole="button" accessibilityLabel="Transcribe again" className="mt-1">
          <Text className="text-accent-text text-xs">Transcribe again</Text>
        </Pressable>
      </View>
    );
  }
  if (status.kind === 'failed') {
    return (
      <Pressable onPress={onRetry} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry" className="mt-1">
        <Text className="text-danger-text text-xs">{stageLabel(status.step)} failed — Tap to retry</Text>
        {/* v0.26 (ADR-0030 applied to mobile): the reason is the whole difference
            between a message a person can act on and one they can only be annoyed
            by — and the fallback says "not recorded", never "no reason", because a
            row that failed before migration 10 genuinely has none stored. */}
        <Text className="text-muted-foreground text-xs mt-0.5">{error ?? 'Reason not recorded.'}</Text>
      </Pressable>
    );
  }
  // D8: models not downloaded yet — offer setup rather than a perpetual spinner.
  // v0.37.2 fix round (review S2): a memo no installed model covers says why on one line and
  // offers the fix as its own tappable line ("Add Hindi in AI setup"), which opens AI setup with
  // that language picked. Nothing else moves it: Phone mode has no hand-off (plan D3).
  if (status.kind === 'needsModel' && status.reason && status.action) {
    return (
      <View className="mt-1">
        <Text className="text-muted-foreground text-xs">{status.reason}</Text>
        <Pressable
          onPress={onSetup}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={status.action}
          className="mt-0.5 self-start"
        >
          <Text className="text-accent-text text-xs font-medium">{status.action}</Text>
        </Pressable>
      </View>
    );
  }
  if (status.kind === 'needsModel') {
    return (
      <Pressable
        onPress={onSetup}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={needsWhisper(status.step) ? 'Set up transcription' : 'Download the drafting model'}
        className="mt-1"
      >
        <Text className="text-muted-foreground text-xs">
          {status.reason ? `${status.reason} Tap to open AI setup.` : missingModelLabel(status.step)}
        </Text>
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
  onKeepTranscript,
}: {
  object: StreamObject;
  audioUri: string | null;
  onRetryPipeline?: (id: string) => void;
  onKeepTranscript?: (id: string) => void;
}) {
  const router = useRouter();
  // v0.37: the Vault's "keep incomplete transcripts after", for the Incomplete hint.
  const { value: acceptAfter } = usePartialAcceptAfter();
  // One-tap AI setup: the same resolver the queue loads from, so the bubble never offers setup
  // for a model the queue would use, nor claims one the queue cannot find.
  const readiness = useModelReadiness();
  // v0.37: ready only when a model the queue could use covers this memo's capture languages,
  // the same rule the queue applies (`memoCoverage.ts`).
  const whisperReady = coverageIncludes(readiness.speechCoverage, object.speechLanguages);
  // v0.37.2 fix round (review S2): why it waits, and the one tap that fixes it.
  const setupLanguages = useSetupLanguages();
  const speechWait =
    !whisperReady && readiness.speechId !== null ? uncoveredMemoPrompt(object.speechLanguages, setupLanguages) : null;
  const qwenReady = readiness.titles;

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
    speechWaitReason: speechWait?.reason ?? null,
    speechWaitAction: speechWait?.actionLabel ?? null,
    pipelineError: object.pipelineError,
    desktopTranscribeError: object.desktopTranscribeError ?? null,
  });

  return (
    <BubbleContent>
      {/* The same label as every other type. The length is the player's, right below. */}
      <TypeLabel type="voice_memo" />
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
      {/* v0.37: a Phone-mode transcript the engine cut short is saved with this mark (the
          status line under it offers a re-run), never shown as if it were complete. */}
      {view.incompleteTranscript && (
        <UIText
          variant="overline"
          className="text-accent-text mt-1.5"
          accessibilityLabel="Incomplete transcript. The transcription stopped early."
        >
          Incomplete
        </UIText>
      )}
      {/* v0.31.11 (ADR-0050): a memo captured in `desktop` mode says who it is waiting
          on. It has no stage, so there is no status line and nothing to tap. */}
      {view.body === 'transcript' ? (
        // A transcript is for reading, so it's a step stronger than the status lines.
        <TextPreview
          full={transcript}
          className="mt-1 text-[13px] leading-[18px] text-secondary-foreground"
          readMoreLabel="Read more. Opens the memo."
          onOpen={() => router.push(openRouteFor('voice_memo', object.id))}
        />
      ) : view.body !== 'hidden' ? (
        <Text className="mt-1 text-xs text-muted-foreground">
          {view.body === 'waitingForDesktop'
            ? WAITING_FOR_DESKTOP_LABEL
            : view.body === 'desktopFailed'
              ? desktopFailureText(object.desktopTranscribeError ?? '')
              : 'No transcript'}
        </Text>
      ) : null}
      {/* v0.37.2: the desktop gave up on this memo. Nothing on the phone can ask it to run the
          memo again, so the hint says where on the desktop to do it; no tap here. */}
      {view.body === 'desktopFailed' && (
        <Text className="text-xs text-muted-foreground mt-0.5">
          {desktopRetryHint(object.desktopTranscribeError ?? '')}
        </Text>
      )}
      {view.tags.length > 0 && (
        <View className="flex-row flex-wrap gap-1 mt-1">
          {view.tags.map((tag) => (
            <View key={tag} className="flex-row items-center gap-1 bg-background rounded-full px-2 py-0.5">
              {/* D7/§5.4: a subtle "draft" dot while ai_enriched_by is still mobile_draft
                  — legibility of the two-pass design, gone once desktop refines it.
                  bg-primary (not bg-accent — accent ≈ muted, invisible on this chip). */}
              {view.draftTags && <View className="w-1.5 h-1.5 rounded-full bg-primary" />}
              <Text className="text-[11px] text-muted-foreground">{tag}</Text>
            </View>
          ))}
        </View>
      )}
      {view.incompleteActions ? (
        <IncompleteActions
          error={object.pipelineError}
          hint={partialAcceptHint(acceptAfter)}
          onRetry={() => onRetryPipeline?.(object.id)}
          onKeep={() => onKeepTranscript?.(object.id)}
        />
      ) : view.status && (
        <MemoStatusLine
          status={view.status}
          error={object.pipelineError}
          onRetry={() => onRetryPipeline?.(object.id)}
          onSetup={() =>
            speechWait && speechWait.addLanguages.length > 0
              ? router.push({ pathname: '/ai-setup', params: { [ADD_LANGUAGES_PARAM]: speechWait.addLanguages.join(',') } })
              : router.push('/ai-setup')
          }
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
  onKeepTranscript,
}: {
  object: StreamObject;
  // v0.16.1: was `imageUri` — the same lazily-downloaded primary-attachment path
  // now also feeds the voice memo's audio player, so the name is type-neutral.
  attachmentUri: string | null;
  syncState: SyncState;
  onRetryPipeline?: (id: string) => void;
  onKeepTranscript?: (id: string) => void;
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
      return (
        <VoiceMemoBubble
          object={object}
          audioUri={attachmentUri}
          onRetryPipeline={onRetryPipeline}
          onKeepTranscript={onKeepTranscript}
        />
      );
    case 'note':
      return (
        <BubbleContent>
          <NoteLabel />
          {object.title ? (
            <BubbleTitle>{object.title}</BubbleTitle>
          ) : (
            <TextPreview
              full={bubbleText(object)}
              className="text-foreground"
              readMoreLabel="Read more. Opens the note."
              onOpen={() => router.push(openRouteFor('note', object.id))}
            />
          )}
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
          <BubbleTitle className="font-medium">{heading ?? ''}</BubbleTitle>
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
          <BubbleTitle>{bubbleText(object)}</BubbleTitle>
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
  // Filing alone isn't a turn in the conversation: `CaptureBubble` says it inside the card.
  if (!object.aiTitle) return null;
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
  onKeepTranscript,
}: {
  object: StreamObject;
  attachmentUri: string | null;
  onRetryPipeline?: (id: string) => void;
  onKeepTranscript?: (id: string) => void;
}) {
  const syncState = deriveSyncState(object.needsPush, object.attachmentPending);
  // v0.30.6: a failed drafting step the desktop has since titled is not a failure any
  // more, so it must not paint the bubble red (`lib/memo-bubble.ts`).
  // v0.37: nor does a saved-but-incomplete transcript (it has its own mark and line).
  const failed =
    object.pendingPipeline !== null &&
    parseStage(object.pendingPipeline).failed &&
    !draftSupersededByDesktop(object.pendingPipeline, object.aiEnrichedBy) &&
    !isIncompleteTranscriptMark(object.pendingPipeline, object.pipelineError) &&
    !isWrongScriptMark(object.pendingPipeline, object.pipelineError);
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
            onKeepTranscript={onKeepTranscript}
          />
          {object.primaryCollectionId && !object.aiTitle ? (
            <UIText variant="caption" className="mt-1 self-end">
              Filed
            </UIText>
          ) : null}
        </Bubble>
      </View>
      <ReplyBubble object={object} />
    </BubbleGroup>
  );
}
