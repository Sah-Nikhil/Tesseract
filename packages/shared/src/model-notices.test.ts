import { describe, expect, it } from 'bun:test';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MODEL_NOTICES, modelNoticeFor, SRAVAANI_15_NOTICE, SRAVAANI_NOTICE } from './model-notices';
import { CMUDICT_NOTICE, FREQUENCYWORDS_NOTICE, SCOWL_NOTICE } from './word-list-notices';
import { SPEECH_CANDIDATES, SRAVAANI_10_Q8_0_TC } from './speech-setup';

describe('v0_37 model notices', () => {
  it('v0_37 SraVaani carries the MIT text, the source credit and the requested citation', () => {
    expect(modelNoticeFor(SRAVAANI_10_Q8_0_TC.id)).toBe(SRAVAANI_NOTICE);
    expect(SRAVAANI_NOTICE.licenceName).toBe('MIT License');
    // MIT's one condition: the copyright notice and this permission notice travel with copies.
    expect(SRAVAANI_NOTICE.licenceText).toContain('Copyright (c) 2026 ARTPARK-IISc');
    expect(SRAVAANI_NOTICE.licenceText).toContain(
      'The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.',
    );
    expect(SRAVAANI_NOTICE.licenceText).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
    expect(SRAVAANI_NOTICE.credit).toContain('ARTPARK and the SPIRE Lab, Indian Institute of Science');
    expect(SRAVAANI_NOTICE.citation).toContain('@misc{pulikodan2026sravaani10scalinginclusive,');
    expect(SRAVAANI_NOTICE.citation).toContain('eprint={2608.08235}');
    expect(SRAVAANI_NOTICE.links.map((l) => l.url)).toContain('https://huggingface.co/ARTPARK-IISc/SraVaani-1.0');
  });

  it('v0_40 SraVaani 1.5 carries its own credit, the MIT text and the citation its card asks for', () => {
    const { credit, licenceName, licenceText, citation, links } = SRAVAANI_15_NOTICE;
    expect([licenceName, licenceText.startsWith('SraVaani 1.5 (')]).toEqual(['MIT License', true]);
    expect(licenceText).toContain('Copyright (c) 2026 ARTPARK-IISc\n\nPermission is hereby granted');
    expect(licenceText).toContain('shall be included in all\ncopies or substantial portions of the Software.');
    expect(licenceText).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
    expect(licenceText.endsWith('SOFTWARE.')).toBe(true);
    expect(credit).toContain('ARTPARK-IISc');
    expect(citation).toBe(SRAVAANI_NOTICE.citation);
    expect(links.map((l) => l.url)).toContain('https://huggingface.co/ARTPARK-IISc/SraVaani-1.5');
    expect(MODEL_NOTICES).toContain(SRAVAANI_15_NOTICE);
  });

  it('v0_37 every notice names real candidates, and each candidate has at most one notice', () => {
    const ids = MODEL_NOTICES.flatMap((n) => n.candidateIds);
    for (const id of ids) expect(SPEECH_CANDIDATES.some((c) => c.id === id)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(MODEL_NOTICES.map((n) => n.title)).size).toBe(MODEL_NOTICES.length);
  });

  it('v0_37_1 round 5: the romanizer’s word lists are shown with their pinned licence texts', () => {
    const pinned = (f: string) =>
      readFileSync(join(import.meta.dir, '../../../scripts/licences/upstream', f), 'utf8').replace(/\r\n/g, '\n').trimEnd();
    expect(CMUDICT_NOTICE.licenceText).toBe(pinned('cmudict-LICENSE.txt'));
    expect(SCOWL_NOTICE.licenceText).toBe(pinned('scowl-2020.12.07-Copyright.txt'));
    expect(MODEL_NOTICES).toContain(CMUDICT_NOTICE);
    expect(MODEL_NOTICES).toContain(SCOWL_NOTICE);
    // Round 7: the Hindi frequency list's CC BY-SA text.
    expect(FREQUENCYWORDS_NOTICE.licenceText).toBe(pinned('frequencywords-hi-CC-BY-SA-4.0.txt'));
    expect(MODEL_NOTICES).toContain(FREQUENCYWORDS_NOTICE);
  });
});
