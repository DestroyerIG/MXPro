import { describe, expect, it } from 'vitest';
import { slugify } from './slug.js';

describe('slugify', () => {
  it.each([
    ['MX1', 'mx1'],
    ['Master 35+', 'master-35'],
    ['Força Livre', 'forca-livre'],
    ['  65cc / Mirim ', '65cc-mirim'],
    ['Nacional – Pró', 'nacional-pro'],
  ])('%s → %s', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});
