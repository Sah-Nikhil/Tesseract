// One-tap AI setup: "a model became usable" as a generation counter plus listeners.
//
// Pure (no native imports), so jest covers the pipeline-facing contract. The pipeline reads the
// generation at the top of every pass: a drain that skipped rows because their model was missing
// sees a newer generation and tries them again, even when the event fired mid-drain while every
// other trigger was a no-op (`running` was true). Listeners start a drain when none is running.

let generation = 0;
const listeners = new Set<() => void>();

export function modelsGeneration(): number {
  return generation;
}

/** A model was installed, verified, promoted, or a trial fell back. */
export function notifyModelsChanged(): void {
  generation += 1;
  listeners.forEach((listener) => {
    listener();
  });
}

export function onModelsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
