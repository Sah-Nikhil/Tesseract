// `adb shell` hands its command to a shell on the phone, so a word to type is shell input.
// JSON quoting doesn't protect it: `$(...)` still runs inside double quotes. Android's
// `input text` can't type anything else reliably anyway, so anything else is refused.

/** The phone shell command that types `text` into the focused field. A literal space would
 *  end the argument, so `input text` spells it `%s`. */
export function inputTextCommand(text: string): string {
  if (!/^[A-Za-z0-9 ._-]+$/.test(text)) {
    throw new Error(`Can't type ${JSON.stringify(text)}: use only letters, digits, spaces, dots, dashes and underscores.`);
  }
  return `input text "${text.replace(/ /g, "%s")}"`;
}
