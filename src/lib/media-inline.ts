// W8: the only file types shown inline (thread <img>, media route). Everything else is served as a download.
// Client-safe: imported by the thread and the media route.
const INLINE_IMAGES = new Set(["image/jpeg", "image/png", "image/webp"]);

export const isInlineImage = (mimeType: string) => INLINE_IMAGES.has(mimeType.split(";")[0].trim().toLowerCase());
