// A table's YouTube broadcast: the link as the broadcaster pastes it, kept as the video's id
// (what an embedded player needs). A live stream is a video too: its link carries the id.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com']);

/** Paths that end in the video's id: /live/ID, /embed/ID, /shorts/ID, /v/ID. */
const ID_PATHS = new Set(['live', 'embed', 'shorts', 'v']);

/**
 * The video's id in a YouTube link (youtube.com/watch?v=…, youtu.be/…, youtube.com/live/…,
 * /embed/…, /shorts/…), or the id itself; null if it isn't one.
 */
export function youtubeVideoId(text: string): string | null {
  const value = text.trim();
  if (VIDEO_ID.test(value)) return value;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined = null;
  if (host === 'youtu.be') {
    id = parts[0];
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (parts[0] && ID_PATHS.has(parts[0])) id = parts[1];
  }
  return id && VIDEO_ID.test(id) ? id : null;
}
