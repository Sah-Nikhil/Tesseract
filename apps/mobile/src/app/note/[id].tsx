import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KeyboardAvoidingView, Linking, type TextInput as RNTextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { usePreventRemove, type NavigationAction } from 'expo-router/react-navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CoreBridge, RichText, TenTapStartKit, Toolbar, useEditorBridge } from '@10play/tentap-editor';
import { UNTITLED_LABEL, type TesseractObject } from '@tesseract/shared';

import { View, Pressable, ScrollView, TextInput } from '@/tw';
import { getDb } from '@/db';
import {
  dismissPhoneCopyRescue,
  getObject,
  getPhoneCopyRescue,
  getPushRefusal,
  listPhoneCopies,
  ObjectGoneError,
  patchLocalObject,
  removePhoneCopyPart,
  setBookmarkComment,
} from '@/db/queries';
import { isSyncing, subscribeSyncActivity } from '@/api/sync';
import { flattenTiptap } from '@/db/flatten';
import { Bloom } from '@/components/ui/bloom';
import { IconButton } from '@/components/ui/primitives';
import { ScreenHeader } from '@/components/ui/screen-header';
import { shortDate } from '@/components/ui/object-row';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { TYPE_META, hasNoMobileViewer } from '@/lib/object-display';
import { editorCss } from '@/lib/editor-css';
import { editorTheme } from '@/lib/editor-theme';
import { textSelectionColors } from '@/lib/text-selection';
import { cn } from '@/lib/cn';
import { hasVersionHistory } from '@/lib/note-history';
import { noteWriteGate } from '@/lib/note-session';
import { noteDrafts } from '@/lib/note-drafts';
import { createNoteAutosave } from '@/lib/note-autosave';
import { showToast } from '@/lib/toast';
import {
  COMMENT_DISCARD,
  COMMENT_KEEP_EDITING,
  COMMENT_LEAVE_BODY,
  COMMENT_LEAVE_TITLE,
  COMMENT_SAVE,
  commentLeaveAction,
} from '@/lib/comment-leave';
import { Sheet } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { MissingNote } from '@/components/missing-note';
import { PhoneCopyStrip } from '@/components/phone-copy-strip';
import { PhoneCopyRescueStrip } from '@/components/phone-copy-rescue-strip';
import { PushRefusedStrip } from '@/components/push-refused-strip';
import { onRunEnd } from '@/lib/local-refresh';
import { phoneCopiesQueryKey, type PhoneCopyPart } from '@/lib/phone-copy';
import { phoneCopyRescueQueryKey } from '@/lib/phone-copy-rescue';
import { pushRefusalQueryKey, refusalStillShows } from '@/lib/push-refusal';
import { parseInitialContent, unsupportedContentReasons } from '@/lib/tiptap-mobile-compat';

const AUTOSAVE_DEBOUNCE_MS = 600; // matches desktop's autosave cadence (v0.2)

function ReadOnlyNote({
  content,
  reasons,
  bannerText,
}: {
  content: string | null;
  reasons: string[];
  bannerText?: string;
}) {
  return (
    <View className="flex-1">
      <View className="bg-muted px-4 py-2">
        <Text className="text-muted-foreground text-xs">
          {bannerText ??
            `This note has ${reasons.join(' and ')} — not yet editable on mobile (v0.11). Open it on desktop to edit; nothing here will be changed or lost.`}
        </Text>
      </View>
      <ScrollView className="flex-1 px-4 py-3">
        <Text className="text-foreground">{flattenTiptap(content)}</Text>
      </ScrollView>
    </View>
  );
}

/**
 * v0.18.1: a Bookmark's detail view. Its `content` is a URL, not a note body —
 * before this it fell through `unsupportedContentReasons`' "any non-JSON string is
 * plain text" branch and was handed to tentap as **editable prose**, so tapping a
 * link opened an editor inviting you to typo your own URL. Rare while links were
 * only ever created on the desktop; the default outcome now that a pasted link on
 * the phone becomes a Bookmark.
 *
 * v0.18.2: gained the comment box. The title field above it is the link's *name*
 * (empty until the desktop's preview fetch fills `ai_title`); the comment is your
 * remark about it. Two fields, deliberately — v0.18.1 briefly conflated them.
 */
function BookmarkDetail({
  id,
  url,
  comment,
}: {
  id: string;
  url: string | null;
  comment: string | null;
}) {
  const qc = useQueryClient();
  const tokens = useTokens();
  const navigation = useNavigation();
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? comment ?? '';
  // v0.37.1 (device run F4): the leave that is waiting for an answer to "Save this comment?".
  const [pendingLeave, setPendingLeave] = useState<LeaveAction | null>(null);
  // Read by the `beforeRemove` listener and the blur, which must see the latest values.
  const draftRef = useRef<string | null>(null);
  const commentRef = useRef(comment);
  /** What this screen saved last (undefined: nothing yet, so the stored comment counts). */
  const savedHere = useRef<string | null | undefined>(undefined);
  const [savedForRender, setSavedForRender] = useState<string | null | undefined>(undefined);
  /** True while the question is up, and once the answer lets the screen go: a blur then
   *  (tapping a button, the screen unmounting) must not save behind the user's answer. */
  const holdBlur = useRef(false);
  const allowLeave = useRef(false);
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => {
    commentRef.current = comment;
  }, [comment]);

  const open = () => {
    if (url) void Linking.openURL(url).catch(() => {});
  };

  const savedComment = () => (savedHere.current !== undefined ? savedHere.current : commentRef.current);

  const saveComment = async (text: string) => {
    const db = await getDb();
    await setBookmarkComment(db, id, text || null);
    savedHere.current = text.trim() || null;
    setSavedForRender(savedHere.current);
    void qc.invalidateQueries({ queryKey: ['note', id] });
    void qc.invalidateQueries({ queryKey: ['captureStream'] });
  };

  // v0.18.2: saved on blur, like the desktop Inspector's comment box — a remark is
  // written in one go, and each save bumps `modified_at` + `needs_push`, so
  // per-keystroke autosave would churn the sync cursor for nothing.
  const onCommentBlur = async () => {
    // After Discard the screen is going: the sheet's own dismiss calls `keepEditing`, so
    // `holdBlur` alone could let the unmount's blur save the discarded words.
    if (holdBlur.current || allowLeave.current || saving.current) return;
    const text = draftRef.current;
    if (text === null || commentLeaveAction(text, savedComment()) === 'leave') return;
    saving.current = true;
    setIsSaving(true);
    try {
      await saveComment(text);
    } catch (e) {
      showToast(`Comment not saved: ${String(e)}`);
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  // v0.37.1 (device run F4, the user's decision of 2026-12-16): Back (the header arrow, Android's
  // Back, a gesture) while the comment holds unsaved words asks first, instead of losing them.
  // An unchanged comment leaves at once.
  usePreventRemove(
    isSaving || commentLeaveAction(draft, savedForRender !== undefined ? savedForRender : comment) === 'ask',
    ({ data }) => {
      holdBlur.current = true;
      setPendingLeave(data.action);
    },
  );

  const leave = (action: LeaveAction) => {
    allowLeave.current = true;
    setPendingLeave(null);
    navigation.dispatch(action);
  };
  const keepEditing = () => {
    if (saving.current || allowLeave.current) return;
    holdBlur.current = false;
    setPendingLeave(null);
  };

  return (
    <ScrollView className="flex-1 px-4 py-3" keyboardShouldPersistTaps="handled">
      <Text className="text-muted-foreground text-xs mb-1">Link</Text>
      <Text className="text-foreground mb-4" selectable>
        {url ?? 'No URL on this bookmark.'}
      </Text>
      {url && (
        <Pressable
          onPress={open}
          className="flex-row items-center justify-center gap-2 bg-primary rounded-full px-4 py-3"
          accessibilityLabel="Open link in browser"
        >
          <Ionicons name="open-outline" size={18} color={tokens['primary-foreground']} />
          <Text className="text-primary-foreground font-medium">Open link</Text>
        </Pressable>
      )}

      <Text className="text-muted-foreground text-xs mt-6 mb-1">Comment</Text>
      <TextInput
        value={value}
        onChangeText={(text) => {
          draftRef.current = text;
          setDraft(text);
        }}
        onBlur={() => void onCommentBlur()}
        placeholder="Your notes on this link…"
        placeholderTextColor={tokens['muted-foreground']}
        {...textSelectionColors(tokens.primary)}
        multiline
        textAlignVertical="top"
        className="text-foreground bg-muted rounded-xl px-3 py-2 min-h-24"
      />
      {pendingLeave !== null && (
        <Sheet open onClose={keepEditing} dismissible={!isSaving} title={COMMENT_LEAVE_TITLE}>
          <Text variant="body">{COMMENT_LEAVE_BODY}</Text>
          <View className="mt-5 flex-row flex-wrap justify-end gap-2">
            <Button label={COMMENT_KEEP_EDITING} disabled={isSaving} variant="ghost" onPress={keepEditing} />
            <Button label={COMMENT_DISCARD} disabled={isSaving} variant="ghost" onPress={() => { if (!saving.current) leave(pendingLeave); }} />
            <Button
              label={COMMENT_SAVE}
              disabled={isSaving}
              onPress={() => {
                if (saving.current) return;
                saving.current = true;
                setIsSaving(true);
                const text = draftRef.current ?? '';
                void saveComment(text)
                  .then(() => leave(pendingLeave))
                  .catch((e: unknown) => {
                    showToast(`Comment not saved: ${String(e)}`);
                  })
                  .finally(() => { saving.current = false; setIsSaving(false); });
              }}
            />
          </View>
        </Sheet>
      )}
    </ScrollView>
  );
}

/** The navigation a `beforeRemove` stopped, to run once the user has answered. */
type LeaveAction = NavigationAction;

/** Round 11: how the note screen puts the phone's kept body into the open editor and saves
 *  it (`PhoneCopyStrip`). Resolves true once the body is on disk. */
type BodyApplier = (content: string | null) => Promise<boolean>;

function EditableNote({
  id,
  content,
  registerApplier,
}: {
  id: string;
  content: string | null;
  registerApplier: (apply: BodyApplier | null) => void;
}) {
  const tokens = useTokens();
  const qc = useQueryClient();
  // v0.35 (ADR-0055 amendment 2): text a failed save left behind is used when it was
  // typed over this same stored body. Round 7 (review N4): when the stored body changed
  // since (a sync brought a newer edit), the old text is set aside and offered below
  // instead of silently replacing the newer edit (`noteDrafts.openBody`).
  const [initial] = useState(() => noteDrafts.openBody(id, content));
  const [setAside, setSetAside] = useState(() => noteDrafts.setAsideBody(id));
  // One autosave controller for the whole mount (`lib/note-autosave.ts`). Never remade
  // when tentap hands back a new bridge object, which it does on every render (R5-2).
  const [autosave] = useState(() =>
    createNoteAutosave({
      noteId: id,
      drafts: noteDrafts,
      debounceMs: AUTOSAVE_DEBOUNCE_MS,
      write: async (body) => {
        await patchLocalObject(await getDb(), id, { content: body });
        // Round 7 (review N1): keep the note's cached row true, so a later remount of this
        // body (after a restore that changed nothing) never starts from an older body.
        qc.setQueryData<TesseractObject | null>(['note', id], (old) => (old ? { ...old, content: body } : old));
      },
      onSaveError: (e) => showToast(e instanceof ObjectGoneError ? e.message : `Couldn't save this note: ${String(e)}`),
    }),
  );

  const editor = useEditorBridge({
    // A configured CoreBridge appended after the kit overrides the kit's own —
    // this is tentap's documented way to restyle the WebView's contents.
    bridgeExtensions: [...TenTapStartKit, CoreBridge.configureCSS(editorCss(tokens))],
    initialContent: parseInitialContent(initial),
    theme: editorTheme(tokens),
    autofocus: false,
    // tentap fires this per-keystroke; the controller reads the body and debounces the
    // write to match desktop's autosave cadence (v0.2).
    onChange: () => autosave.changed(),
  });

  // Every render: the current bridge, without touching the pending save.
  useEffect(() => {
    autosave.setRead(async () => JSON.stringify(await editor.getJSON()));
  });

  // Round 11: the phone's kept body goes in through the editor like typing, then the close
  // handshake saves it while the WebView is there. The copy is removed only after that.
  useEffect(() => {
    registerApplier(async (body) => {
      editor.setContent(parseInitialContent(body));
      autosave.changed();
      return autosave.flushNow();
    });
    return () => registerApplier(null);
  });

  useEffect(() => {
    const unmount = noteDrafts.mount(id);
    // Round 8 (R6-2): the close handshake others call while this editor is still mounted
    // (leaving the screen, a restore about to close it).
    const unregister = noteDrafts.registerFlush(id, { isDirty: autosave.isDirty, flush: autosave.flushNow });
    autosave.saveSoon();
    return () => {
      unregister();
      // Last resort: saves what is held now instead of dropping the debounce, and counts
      // the save before this editor stops counting as mounted, so `whenClosed` waits.
      void autosave.dispose();
      unmount();
    };
  }, [autosave, id]);

  const applySetAside = () => {
    if (setAside === null) return;
    editor.setContent(parseInitialContent(setAside));
    noteDrafts.clearSetAside(id);
    setSetAside(null);
    autosave.changed();
  };
  const discardSetAside = () => {
    noteDrafts.clearSetAside(id);
    setSetAside(null);
  };

  return (
    <>
      {setAside !== null ? (
        // Both versions kept until the user picks: neither the newer stored body nor the
        // older unsaved text is lost without a tap.
        <View className="gap-2 bg-muted px-4 py-2">
          <Text variant="caption">
            Text you typed earlier wasn’t saved, and this note has changed since. Use that text instead of what’s
            here, or discard it?
          </Text>
          <View className="flex-row justify-end gap-2">
            <Button label="Discard" variant="ghost" size="sm" onPress={discardSetAside} />
            <Button label="Use earlier text" size="sm" onPress={applySetAside} />
          </View>
        </View>
      ) : null}
      <RichText editor={editor} />
      {/* tentap's Toolbar hides itself unless the keyboard is up AND the editor is
          focused, so it costs nothing when reading. It must sit outside RichText
          (which is a WebView) and ride the keyboard.
          v0.31.17: `padding` on Android too, with offset 0, as the Stream does
          ((tabs)/index.tsx has the arithmetic). Under edge-to-edge the window no longer
          resizes for the keyboard, so `behavior: undefined` left this box at the
          screen's bottom edge, under the keyboard: the Toolbar was showing, behind it.
          This box's bottom is the window's, so the padding is the keyboard's height
          and any offset is a gap. */}
      <KeyboardAvoidingView
        behavior="padding"
        keyboardVerticalOffset={0}
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}
      >
        <Toolbar editor={editor} />
      </KeyboardAvoidingView>
    </>
  );
}

export default function NoteDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  // v0.35 (ADR-0055 amendment 2): while a phone restore owns this note the body below is
  // not mounted, which closes the editor and saves its last text before the restore
  // goes on. When the restore ends the body mounts fresh from the restored row.
  const restoring = useSyncExternalStore(noteWriteGate.subscribe, () => noteWriteGate.restoreOwner(id) !== null);

  const { data: note } = useQuery({
    queryKey: ['note', id],
    queryFn: async () => {
      const db = await getDb();
      return getObject(db, id);
    },
  });

  // v0.35 round 13: `null` is a read that found no row (deleted on the desktop, or left
  // behind by a Vault switch), not a read still running: say so, and open what the phone
  // kept of it, instead of "Loading…" for ever.
  if (note === null) return <MissingNote id={id} />;
  if (!note) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Text className="text-muted-foreground">Loading…</Text>
      </View>
    );
  }

  if (restoring) {
    return (
      <View className="flex-1 bg-background">
        <Bloom height={0.3} />
        <ScreenHeader title="" eyebrow={TYPE_META[note.type].label} onBack={() => router.back()} />
        <View className="flex-1 items-center justify-center px-8">
          <Text variant="body" className="text-center">
            Restoring an earlier version of this note…
          </Text>
        </View>
      </View>
    );
  }

  return <NoteBody note={note} />;
}

function NoteBody({ note }: { note: TesseractObject }) {
  const id = note.id;
  const router = useRouter();
  const navigation = useNavigation();
  const qc = useQueryClient();
  const tokens = useTokens();
  // v0.35: a title typed but not saved yet, also kept in `noteDrafts` so a failed save
  // survives leaving. Mounted fresh after a restore, so an older draft never masks the
  // restored title (final review F5).
  const [titleDraft, setTitleDraft] = useState<string | null>(() => noteDrafts.unsavedTitle(id)?.value ?? null);
  const titleRef = useRef<RNTextInput>(null);
  // v0.31.34: the title shows as at most two lines ending in "…" until it is tapped;
  // the field exists only while editing. A long press shows the whole title.
  const [editingTitle, setEditingTitle] = useState(false);
  const [showFullTitle, setShowFullTitle] = useState(false);
  const [thisYear] = useState(() => new Date().getFullYear());
  // Round 11: the phone's own version kept after "Take the desktop's version", from the
  // database (it survives a restart), offered whether or not this screen can edit the note.
  const { data: phoneCopies } = useQuery({
    queryKey: [...phoneCopiesQueryKey(id)],
    queryFn: async () => listPhoneCopies(await getDb(), id),
    enabled: hasVersionHistory(note.type),
  });
  // Round 12: the desktop refused this note's pending push (a background sync or History
  // found its row newer). Read again with every change to the note (the key carries its
  // `modifiedAt`: an edit newer than the desktop's row ends it) and after every sync run.
  const { data: pushRefusal } = useQuery({
    queryKey: [...pushRefusalQueryKey(id), note.modifiedAt],
    queryFn: async () => getPushRefusal(await getDb(), id),
    enabled: hasVersionHistory(note.type),
  });
  useEffect(
    () =>
      subscribeSyncActivity(
        onRunEnd(isSyncing, () => void qc.invalidateQueries({ queryKey: [...pushRefusalQueryKey(id)] })),
      ),
    [qc, id],
  );
  // Round 13: this note is a phone copy that became a note of its own; the strip says so.
  const { data: rescue } = useQuery({
    queryKey: [...phoneCopyRescueQueryKey(id)],
    queryFn: async () => getPhoneCopyRescue(await getDb(), id),
    enabled: hasVersionHistory(note.type),
  });
  const bodyApplier = useRef<BodyApplier | null>(null);
  const registerApplier = useCallback((apply: BodyApplier | null) => {
    bodyApplier.current = apply;
  }, []);
  // The stored title the next title save compares with.
  useEffect(() => {
    noteDrafts.openTitle(id, note.title);
  });

  /** Save the newest title draft. Round 8 (R6-4): title saves run one at a time per note
   *  and each takes the newest draft when its turn comes (`noteDrafts.saveTitle`), so an
   *  older title never lands last. A failure keeps the draft for the next try. */
  const writeTitle = useCallback(
    (noteId: string) =>
      noteDrafts.saveTitle(noteId, async (title) => {
        await patchLocalObject(await getDb(), noteId, { title });
        void qc.invalidateQueries({ queryKey: ['note', noteId] });
        void qc.invalidateQueries({ queryKey: ['notes'] });
      }),
    [qc],
  );
  const saveTitle = useCallback(
    (noteId: string) => {
      void writeTitle(noteId).then((ok) => {
        if (!ok) showToast("Couldn't save the title. It is kept and saved on the next try.");
      });
    },
    [writeTitle],
  );

  /** Round 11: the phone copy's title, written like a typed title (one at a time, newest
   *  draft wins, `noteDrafts.saveTitle`). */
  const applyCopyTitle = async (value: string | null): Promise<boolean> => {
    setTitleDraft(value ?? '');
    noteDrafts.setTitle(id, value ?? '');
    return writeTitle(id);
  };
  const applyCopyBody = async (content: string | null): Promise<boolean> => {
    const apply = bodyApplier.current;
    return apply ? apply(content) : false;
  };
  const removeCopyPart = async (key: string, part: PhoneCopyPart | null): Promise<boolean> => {
    const removed = await removePhoneCopyPart(await getDb(), id, key, part);
    await qc.invalidateQueries({ queryKey: [...phoneCopiesQueryKey(id)] });
    return removed;
  };
  const dismissRescue = async (): Promise<void> => {
    await dismissPhoneCopyRescue(await getDb(), id);
    await qc.invalidateQueries({ queryKey: [...phoneCopyRescueQueryKey(id)] });
  };

  // Round 8 (R6-2): leaving the screen (Back, a gesture, a navigation that removes it)
  // waits for the open editor to read and save its latest text while its WebView still
  // exists, then goes on. Only when something is unsaved, and only once per leave.
  useEffect(() => {
    let leaving = false;
    return navigation.addListener('beforeRemove', (e) => {
      if (leaving || !noteDrafts.hasOpenWork(id)) return;
      leaving = true;
      e.preventDefault();
      void noteDrafts.flushOpen(id).finally(() => navigation.dispatch(e.data.action));
    });
  }, [navigation, id]);

  // Counts as an open note for `whenClosed`; on unmount, a title still unsaved is saved.
  // Round 10: the title is part of the close handshake too, so opening History (which
  // pushes a screen without removing this one) saves a typed title before it checks
  // what to send (`noteDrafts.flushOpen`).
  useEffect(() => {
    const unmount = noteDrafts.mount(id);
    const unregister = noteDrafts.registerFlush(id, {
      isDirty: () => noteDrafts.unsavedTitle(id) !== null,
      flush: () => writeTitle(id),
    });
    return () => {
      unregister();
      saveTitle(id);
      unmount();
    };
  }, [id, saveTitle, writeTitle]);

  // v0.13, ADR-0016: a markdown-format note's `content` is raw markdown, not
  // Tiptap JSON — `unsupportedContentReasons` would wrongly read it as "nothing
  // tentap-specific to worry about" (it treats any non-JSON string as plain text,
  // the voice-memo/bookmark case) and hand the raw string to tentap as editable
  // content, corrupting it. Gate on contentFormat first; no markdown editing on
  // mobile this phase (D-user-3 scope cut) — desktop owns the codec.
  // v0.17, ADR-0020: a `custom_canvas` Object syncs to the phone like any other, but
  // there is no canvas UI on mobile (plan §10 item 3 — explicitly out of scope). Gate
  // it FIRST: its `content` is not a note body at all, so neither the markdown branch
  // nor `unsupportedContentReasons` says anything meaningful about it. Same read-only
  // fallback the markdown path already uses — the children of the canvas are ordinary
  // Objects and remain reachable in Timeline / Search / Folders.
  // v0.18.1: gate bookmarks alongside canvases, and for the same reason — `content`
  // is a URL, so neither the markdown branch nor `unsupportedContentReasons` says
  // anything meaningful about it (the latter would call it "plain text" and hand it
  // to the editor).
  // v0.20.8: this screen is now reachable for EVERY type except image and voice_memo
  // (which have surfaces of their own — `openRouteFor`). A PDF, a video or a drawing
  // is a binary file the phone can't render, and its `content` is not prose, so it is
  // gated first for exactly the reason the canvas branch below is: neither the
  // markdown branch nor `unsupportedContentReasons` says anything meaningful about it,
  // and the latter would call it "plain text" and hand it to the editor.
  const isLink = note.type === 'bookmark' || note.type === 'website';
  const isCanvas = note.type === 'custom_canvas';
  const isFileOnly = hasNoMobileViewer(note.type);
  const isMarkdown = note.contentFormat === 'markdown';
  const reasons = isFileOnly
    ? [`a ${TYPE_META[note.type].label.toLowerCase()}`]
    : isCanvas
      ? ['a canvas']
      : isMarkdown
        ? ['markdown formatting']
        : unsupportedContentReasons(note.content);
  const title = titleDraft ?? note.title ?? note.aiTitle ?? '';

  return (
    <View className="flex-1 bg-background">
      <Bloom height={0.3} />
      {/* v0.24: the fourth hand-rolled `insets.top + 12` header, now the shared
          ScreenHeader. The title is NOT passed to it — this screen's title is an
          editable field, so the header carries only the back affordance and the
          type, and the field below stays the thing you tap. */}
      <ScreenHeader title="" className="pb-0" eyebrow={TYPE_META[note.type].label} onBack={() => router.back()} />
      {/* v0.35 (ADR-0055): History sits beside the title rather than in the header's
          `right` slot. This header passes `title=""`, and a `right` would bring back
          the empty title row between the eyebrow and the name that v0.30.4 removed. */}
      <View className="flex-row items-start gap-2 px-4 pb-2">
        <View className="flex-1">
          {/* A Custom Canvas's name lives in TWO places on the desktop (`objects.title`
              and `canvases.name`, written together by `rename_custom_canvas`). Mobile
              can only push the first, so an edit here would silently diverge the card
              title from the breadcrumb — render it read-only instead. */}
          {isCanvas ? (
            <Text variant="title">{title || UNTITLED_LABEL[note.type]}</Text>
          ) : (
            <View>
              {editingTitle ? (
                <TextInput
                  ref={titleRef}
                  value={title}
                  autoFocus
                  // Wraps while editing; still one line of text: Enter closes the
                  // keyboard and a pasted line break becomes a space.
                  onChangeText={(text) => {
                    const value = text.replace(/\s*\n\s*/g, ' ');
                    setTitleDraft(value);
                    noteDrafts.setTitle(id, value);
                  }}
                  multiline
                  scrollEnabled={false}
                  submitBehavior="blurAndSubmit"
                  returnKeyType="done"
                  onBlur={() => {
                    setEditingTitle(false);
                    saveTitle(id);
                  }}
                  placeholder="Untitled"
                  placeholderTextColor={tokens['muted-foreground']}
                  {...textSelectionColors(tokens.primary)}
                  className="p-0 text-[22px] font-semibold leading-[27px] text-foreground"
                  style={{ includeFontPadding: false }}
                />
              ) : (
                <Pressable
                  onPress={() => {
                    setShowFullTitle(false);
                    setEditingTitle(true);
                  }}
                  onLongPress={() => setShowFullTitle((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={title ? `Title: ${title}. Tap to edit` : 'Untitled. Tap to add a title'}
                >
                  <Text
                    numberOfLines={2}
                    ellipsizeMode="tail"
                    className={cn(
                      'text-[22px] font-semibold leading-[27px]',
                      title ? 'text-foreground' : 'text-muted-foreground',
                    )}
                    style={{ includeFontPadding: false }}
                  >
                    {title || 'Untitled'}
                  </Text>
                </Pressable>
              )}
              {showFullTitle && !editingTitle && title ? (
                <Pressable
                  onPress={() => setShowFullTitle(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Hide full title"
                  className="mt-2 rounded-lg bg-muted px-3 py-2"
                >
                  <Text variant="caption" className="text-foreground">
                    {title}
                  </Text>
                </Pressable>
              ) : null}
              <Text variant="caption" className="mt-1">
                Edited {shortDate(note.modifiedAt, thisYear)}
              </Text>
            </View>
          )}
        </View>
        {/* Only Notes have versions, so links, canvases and files get no button. */}
        {hasVersionHistory(note.type) ? (
          <IconButton
            icon="time-outline"
            size={20}
            accessibilityLabel="History"
            onPress={() => router.push(`/history/${note.id}`)}
          />
        ) : null}
      </View>
      {pushRefusal && refusalStillShows(pushRefusal.refusal, pushRefusal.rowModifiedAt) ? (
        <PushRefusedStrip onOpenHistory={() => router.push(`/history/${note.id}`)} />
      ) : null}
      {rescue ? <PhoneCopyRescueStrip rescue={rescue} dismiss={dismissRescue} /> : null}
      {phoneCopies && phoneCopies.length > 0 ? (
        <PhoneCopyStrip
          copies={phoneCopies}
          editable={!isLink && reasons.length === 0}
          applyTitle={applyCopyTitle}
          applyBody={applyCopyBody}
          remove={removeCopyPart}
        />
      ) : null}
      {isLink ? (
        <BookmarkDetail
          id={note.id}
          url={note.content}
          comment={note.extBookmark?.comment ?? null}
        />
      ) : reasons.length > 0 ? (
        <ReadOnlyNote
          content={isCanvas || isFileOnly ? null : note.content}
          reasons={reasons}
          bannerText={
            isFileOnly
              ? `${TYPE_META[note.type].label} — the phone can't display this file yet. Open it on desktop; it stays searchable and filable here.`
              : isCanvas
                ? 'Canvas — open it on desktop. Everything on it syncs here as ordinary Objects, so its contents still show up in Timeline, Search and Folders.'
                : isMarkdown
                  ? 'Markdown note — edit on desktop.'
                  : undefined
          }
        />
      ) : (
        <EditableNote id={note.id} content={note.content} registerApplier={registerApplier} />
      )}
    </View>
  );
}
