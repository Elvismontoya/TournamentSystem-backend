// The YouTube link of a streamed table: kept as the video's id.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { youtubeVideoId } from '../src/domain/youtube.ts';

const ID = 'dQw4w9WgXcQ';

describe('Enlace de YouTube de una mesa', () => {
  it('lee el id de cada forma de enlace', () => {
    for (const link of [
      ID,
      `https://www.youtube.com/watch?v=${ID}`,
      `https://youtube.com/watch?v=${ID}&t=42s`,
      `youtube.com/watch?v=${ID}`,
      `https://m.youtube.com/watch?v=${ID}`,
      `https://youtu.be/${ID}?si=abc`,
      `https://www.youtube.com/live/${ID}?feature=share`,
      `https://www.youtube.com/embed/${ID}`,
      `https://www.youtube.com/shorts/${ID}`,
      `  https://youtu.be/${ID}  `,
    ]) {
      assert.equal(youtubeVideoId(link), ID, link);
    }
  });

  it('rechaza lo que no es un video de YouTube', () => {
    for (const link of [
      '',
      'hola',
      'https://www.youtube.com/@canal/live',
      'https://www.youtube.com/watch?v=corto',
      `https://vimeo.com/${ID}`,
      `https://youtube.com.evil.com/watch?v=${ID}`,
      'https://www.youtube.com/channel/UC1234567890',
    ]) {
      assert.equal(youtubeVideoId(link), null, link);
    }
  });
});
