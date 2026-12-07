// Evidence images are normalised before upload: at most 1280 px wide (a phone photo stays sharp for the AI),
// and at most 2560 px tall, so a long scrolling screenshot can't exceed the server's size limit (413).
export const MAX_WIDTH = 1280;
export const MAX_HEIGHT = 2560;

/** The resize to apply (one dimension, aspect kept), or null when the image already fits. */
export function evidenceResize(width: number, height: number): { width: number } | { height: number } | null {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  if (scale >= 1) return null;
  return MAX_WIDTH / width <= MAX_HEIGHT / height ? { width: MAX_WIDTH } : { height: MAX_HEIGHT };
}
