// The UniFFI binding generator, pinned to the same UniFFI version as the library so the
// Kotlin it writes matches the scaffolding compiled into `libtesseract_iroh.so`.
// `build-rust.sh` runs it in library mode against a host build of this crate.
fn main() {
    uniffi::uniffi_bindgen_main()
}
