// v0.45.1: what an Object's card says, in every list. Pure, so jest can pin it.

import { formatDuration, type TesseractObject } from '@tesseract/shared';

import { parseStage } from '../ai/pipelineStage';
import { flattenTiptap } from '../db/flatten';
import { excerptAround, highlightSegments } from './highlight';
import { desktopFailureFor, isWaitingForDesktop } from './memo-bubble';
import { rowLabel, TYPE_META } from './object-display';

export interface CardText {
  title: string;
  detail: string | null;
  /** Words with no title of their own, typed with the pencil: drawn plain, without an icon. */
  plain: boolean;
}

/** `createCapture`'s cut: the title a typed note gets is its first line, this long at most. */
const AUTO_TITLE_MAX = 80;

type CardObject = Pick<
  TesseractObject,
  'type' | 'title' | 'aiTitle' | 'aiSummary' | 'content' | 'durationMs' | 'transcriptBy' | 'desktopTranscribeError'
> & { pendingPipeline?: string | null };

/** An address without its scheme, `www.` and path. */
export function hostOf(url: string): string | null {
  return /^[a-z][a-z\d+.-]*:\/\/(?:[^/?#@]*@)?(?:www\.)?([^/?#:]+)/i.exec(url.trim())?.[1] ?? null;
}

/** The AI's summary if there is one, else the body. A search shows where it matched in this. */
export function snippetOf(o: Pick<TesseractObject, 'aiSummary' | 'content'>): string | null {
  return o.aiSummary?.trim() || flattenTiptap(o.content).trim() || null;
}

function memoDetail(o: CardObject): string {
  const hasTranscript = !!o.content?.trim();
  const stage = o.pendingPipeline ? parseStage(o.pendingPipeline) : null;
  // The desktop tried and gave up, so nothing is on its way: the rule of the memo's own page.
  const gaveUp =
    desktopFailureFor({
      transcriptBy: o.transcriptBy,
      hasTranscript,
      stage: o.pendingPipeline,
      desktopTranscribeError: o.desktopTranscribeError,
    }) !== null;
  const state =
    gaveUp
      ? 'couldn’t be transcribed'
      : !hasTranscript && isWaitingForDesktop(o.transcriptBy, hasTranscript)
        ? 'waiting for the desktop'
        : !hasTranscript && stage
          ? stage.failed
            ? 'couldn’t be transcribed'
            : 'not transcribed yet'
          : 'voice memo';
  const duration = formatDuration(o.durationMs);
  return duration ? `${duration}, ${state}` : (state[0]?.toUpperCase() ?? '') + state.slice(1);
}

export function cardText(o: CardObject): CardText {
  const title = rowLabel(o);
  if (o.type === 'voice_memo') return { title, detail: memoDetail(o), plain: false };
  if (o.type === 'bookmark' || o.type === 'website') {
    return { title, detail: (o.content && hostOf(o.content)) || TYPE_META[o.type].label, plain: false };
  }
  if (o.type === 'note') {
    const text = flattenTiptap(o.content).trim();
    const own = o.title?.trim();
    // Its title is only its own first words: showing both would say everything twice.
    if (text && (own ? text === own || (o.title?.length === AUTO_TITLE_MAX && text.startsWith(own)) : !o.aiTitle)) {
      return { title: text, detail: null, plain: true };
    }
    const summary = o.aiSummary?.trim();
    const rest = own && text.startsWith(own) ? text.slice(own.length).trim() : text;
    return { title, detail: summary || rest || TYPE_META.note.label, plain: false };
  }
  // A file's body is not prose (a drawing's is its scene), so only a summary may stand in for its kind.
  return { title, detail: o.aiSummary?.trim() || TYPE_META[o.type].label, plain: false };
}

/** A search result's second line: the card's own if the words are in it or in the title, else the
 *  place in the body where they are, which for a memo or a link the card doesn't show. */
export function matchedDetail(o: CardObject, card: CardText, query: string): string | null {
  const has = (text: string | null) => !!text && highlightSegments(text, query).some((s) => s.match);
  if (card.detail && has(card.detail)) return excerptAround(card.detail, query);
  const body = has(card.title) ? null : snippetOf(o);
  return body && has(body) ? excerptAround(body, query) : card.detail;
}
