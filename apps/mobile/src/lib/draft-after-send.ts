/** What stays in the text box once `sent` is stored: only what was typed after it while it saved. Text
 *  changed anywhere else is kept whole, because losing words is worse than keeping them twice. */
export function draftAfterSend(now: string, sent: string): string {
  return now.startsWith(sent) ? now.slice(sent.length).trimStart() : now;
}
