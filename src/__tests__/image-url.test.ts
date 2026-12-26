import { expect, it } from 'vitest';
import { getImageUrl } from '../utils/image-url.ts';

const extensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico', 'PNG'];

it.each([
  ...extensions.map(extension => `https://example.com/photo.${extension}`),
  'http://example.com/photo.jpg',
  'https://example.com/photo.jpg?v=123&size=large',
])('recognizes %s, with or without surrounding space', (url) => {
  expect(getImageUrl(url)).toBe(url);
  expect(getImageUrl(`  ${url}\n`)).toBe(url);
});

it.each([
  '',
  'just some text',
  'https://example.com/page.html',
  'ftp://example.com/photo.jpg',
  'see https://example.com/photo.jpg here',
  'https://example.com/photo.jpg\nextra line',
])('does not treat %j as an image', (body) => {
  expect(getImageUrl(body)).toBeNull();
});
