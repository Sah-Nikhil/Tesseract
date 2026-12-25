// Notices the app must show for the model files setup can download (v0.37), and (v0.37.1 round 5)
// for the word lists the Hindi romanizer's loanword matcher ships (`word-list-notices.ts`).
//
// A model whose licence asks for its notice, credit or a citation to travel with copies gets an
// entry here, keyed by the speech candidate ids it covers. The phone lists every entry under
// Settings → About → Licences (`apps/mobile/src/app/model-notices.tsx`), whether or not the
// file is downloaded yet. `model-notices.test.ts` pins SraVaani's entry (MIT condition, credit,
// citation) and that every id names a real candidate.
//
// SraVaani 1.0 (MIT): tmp/research/indic-model-licences.md, "What Tesseract must do" item 2 —
// the MIT text, the source credit and the authors' requested paper citation. The licence text is
// the hosted repo's `LICENSE` (V3SPER/sravaani-1.0-gguf), including its preamble saying the
// copyright line names the publisher because upstream ships none.

import { WORD_LIST_NOTICES } from './word-list-notices';

export interface ModelNotice {
  /** Speech candidate ids this notice covers. */
  candidateIds: readonly string[];
  /** The model's name as shown. */
  title: string;
  /** Who made it and what the app's file is. */
  credit: string;
  /** Licence name, e.g. "MIT License". */
  licenceName: string;
  /** The full licence text, exactly as the hosted model repo ships it. */
  licenceText: string;
  /** A citation the authors ask for, verbatim (BibTeX). */
  citation: string | null;
  /** Where the original model and our converted file live. */
  links: readonly { label: string; url: string }[];
}

/** The MIT text both SraVaani releases are under (their model cards say `license: mit`). */
const ARTPARK_MIT = `MIT License

Copyright (c) 2026 ARTPARK-IISc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** The citation both model cards ask for; SraVaani 1.5's names the 1.0 paper too. */
const SRAVAANI_CITATION = `@misc{pulikodan2026sravaani10scalinginclusive,
      title={SraVaani 1.0: Scaling Inclusive Speech Recognition for Indic Languages},
      author={Sujith Pulikodan and Agneedh Basu and Pavan Kumar J and Pranav D Bhat and Suryansh Shukla and Nihar Desai and Prasanta Kumar Ghosh},
      year={2026},
      eprint={2608.08235},
      archivePrefix={arXiv},
      primaryClass={eess.AS},
      url={https://arxiv.org/abs/2608.08235},
}`;

export const SRAVAANI_NOTICE: ModelNotice = {
  candidateIds: ['tc-sravaani-1.0-q8_0'],
  title: 'SraVaani 1.0',
  credit:
    'SraVaani 1.0 was created by ARTPARK and the SPIRE Lab, Indian Institute of Science. ' +
    'Tesseract downloads an unofficial transcribe.cpp GGUF conversion of it (Q8_0), with the ' +
    'weights unchanged apart from the format conversion and quantization.',
  licenceName: 'MIT License',
  licenceText: `SraVaani 1.0 (https://huggingface.co/ARTPARK-IISc/SraVaani-1.0, revision
a7254684e699e464fb70d10ad301e28fa0330cad) is released by ARTPARK-IISc under the
MIT License, as declared on its model card ("license: mit"). The source
repository ships no LICENSE file and no copyright line of its own; the
copyright line below names the model's publisher. The GGUF files in this
repository are a format conversion and quantization of that model and are
distributed under the same licence.

${ARTPARK_MIT}`,
  citation: SRAVAANI_CITATION,
  links: [
    { label: 'Original model', url: 'https://huggingface.co/ARTPARK-IISc/SraVaani-1.0' },
    { label: 'Paper', url: 'https://arxiv.org/abs/2608.08235' },
    { label: 'GGUF conversion', url: 'https://huggingface.co/V3SPER/sravaani-1.0-gguf' },
  ],
};

/** v0.40: the Hindi speech model (`ai-setup/sravaani-1.5.json`). */
export const SRAVAANI_15_NOTICE: ModelNotice = {
  candidateIds: [],
  title: 'SraVaani 1.5',
  credit:
    'SraVaani 1.5 was released by ARTPARK-IISc, a fine-tune of SraVaani 1.0 (ARTPARK and the SPIRE Lab, ' +
    'Indian Institute of Science). Tesseract downloads an unofficial transcribe.cpp GGUF conversion of ' +
    'it (Q8_0), with the weights unchanged apart from the format conversion and quantization.',
  licenceName: 'MIT License',
  licenceText: `SraVaani 1.5 (https://huggingface.co/ARTPARK-IISc/SraVaani-1.5) is released by
ARTPARK-IISc under the MIT License, as declared on its model card
("license: mit"). The copyright line below names the model's publisher.

${ARTPARK_MIT}`,
  citation: SRAVAANI_CITATION,
  links: [
    { label: 'Original model', url: 'https://huggingface.co/ARTPARK-IISc/SraVaani-1.5' },
    { label: 'Paper', url: 'https://arxiv.org/abs/2608.08235' },
  ],
};

/** Every notice the app shows, in display order. */
export const MODEL_NOTICES: readonly ModelNotice[] = [SRAVAANI_15_NOTICE, SRAVAANI_NOTICE, ...WORD_LIST_NOTICES];

/** The notice covering a speech candidate, or null. */
export function modelNoticeFor(candidateId: string): ModelNotice | null {
  return MODEL_NOTICES.find((n) => n.candidateIds.includes(candidateId)) ?? null;
}
