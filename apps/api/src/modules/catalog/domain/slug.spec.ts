import { PRODUCT_SLUG_MAX, PRODUCT_SLUG_PATTERN, slugFromTitle } from './slug.js';

describe('slugFromTitle', () => {
  it.each([
    ['Blue Mug', 'blue-mug'],
    ['  Blue   Mug (Large)! ', 'blue-mug-large'],
    ['Café crème', 'cafe-creme'],
    ['T-Shirt -- XL', 't-shirt-xl'],
    ['100% Cotton', '100-cotton'],
  ])('%j → %j', (title, slug) => {
    expect(slugFromTitle(title)).toBe(slug);
  });

  it('nothing usable left → null, so the merchant chooses one', () => {
    expect(slugFromTitle('!!!')).toBeNull();
    expect(slugFromTitle('茶杯')).toBeNull();
  });

  it('always matches the database rule, even for a very long title', () => {
    const slug = slugFromTitle(`${'a'.repeat(199)} b ${'c'.repeat(300)}`);
    expect(slug).toMatch(PRODUCT_SLUG_PATTERN);
    expect(slug?.length).toBeLessThanOrEqual(PRODUCT_SLUG_MAX);
  });
});
