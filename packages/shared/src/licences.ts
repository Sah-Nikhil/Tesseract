/**
 * v0.36.1 (ADR-0056): `THIRD_PARTY_NOTICES.json`, the list behind Settings → About →
 * Third-party licences. `scripts/third-party-notices.ts` writes it beside
 * `THIRD_PARTY_NOTICES.txt` from the same components; the desktop's `notices.rs`
 * passes the file through to the webview without reading its shape. The desktop only;
 * the phone ships no licence list yet.
 */
export interface ThirdPartyLicences {
  /** Crates first, then C libraries, then npm, then fonts; each by name, then version. */
  components: LicenceComponent[];
  /** Deduplicated: several components point at one text by index. */
  texts: LicenceText[];
}

/**
 * `crate`: a Rust crate compiled into the desktop. `c`: C source a crate bundles and
 * compiles in (libopus inside `opusic-sys`), listed on its own so its notice is findable.
 * `npm`: a JavaScript package in the desktop's production bundle. `font`: a font file the
 * bundle carries (Geist, and Excalidraw's Assistant), under its own licence. `data` (v0.37.1
 * round 5): a word list compiled in (the Hindi romanizer's English words: CMU Pronouncing
 * Dictionary, SCOWL). `model` (v0.40): a speech model the app downloads (SraVaani).
 */
export type LicenceKind = 'crate' | 'c' | 'npm' | 'font' | 'data' | 'model';

export interface LicenceComponent {
  kind: LicenceKind;
  name: string;
  version: string;
  /** SPDX expression as the package declares it. `null`: none declared. */
  licence: string | null;
  /** The expression with SPDX names expanded, e.g. `MIT License (MIT)`. */
  licenceName: string | null;
  repository: string | null;
  /** Indices into `texts`. */
  texts: number[];
  /** True when the package ships no text and `texts` are the standard SPDX copies. */
  canonical: boolean;
}

export interface LicenceText {
  /** File name, e.g. `LICENSE-MIT`, or the SPDX id for a canonical text. */
  name: string;
  text: string;
}
