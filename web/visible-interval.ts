// Stop the timer itself while a preview is hidden. Returning early in every
// callback still wakes the renderer and allocates work between collections.
export function visibleInterval(run: () => void, ms: number): () => void {
  let timer: number | undefined;
  const stop = () => {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
  };
  const sync = () => {
    if (document.hidden) stop();
    else timer ??= window.setInterval(run, ms);
  };
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    stop();
  };
}
