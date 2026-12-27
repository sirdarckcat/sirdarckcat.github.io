// What a letter loses at the edge of its box, for the tests of every part that cuts a text which is longer than its place.

/**
 * The texts that lose something by being cut: each element is pictured as it is and once more with nothing cut. An accent over a
 * capital is lost that way where the box is no higher than the capital. For texts that are not too long: of one that is, the end is
 * lost as well.
 * @param {import('playwright').Page} page
 * @param {string} selector  of elements that cut what is in them; all of those that are shown are looked at
 * @returns {Promise<{ whole: string[], cut: string[] }>} their texts
 */
export async function cutAway(page, selector) {
  const seen = { whole: [], cut: [] };
  for (const element of await page.locator(selector).all()) {
    const box = await element.boundingBox();
    if (!box) continue;
    const { text, size, cuts } = await element.evaluate((el) => {
      const { fontSize, overflowX } = getComputedStyle(el);
      return { text: el.textContent, size: parseFloat(fontSize), cuts: overflowX !== 'visible' };
    });
    if (!cuts) throw new Error(`nothing is cut at the edge of "${text}"`);
    const top = Math.max(0, box.y - size);
    const clip = { x: box.x, y: top, width: box.width, height: box.y + box.height + size - top };
    const before = await page.screenshot({ clip });
    await element.evaluate((el) => el.style.setProperty('overflow', 'visible', 'important'));
    const uncut = await page.screenshot({ clip });
    await element.evaluate((el) => el.style.removeProperty('overflow'));
    seen[before.equals(uncut) ? 'whole' : 'cut'].push(text);
  }
  return seen;
}

/** A name as a file may have it: with dots and a ring over its capitals, one accent over another, and a tail. */
export const ACCENTED = 'Ü É Å Ấ Ç';
