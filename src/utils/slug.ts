/** "Café Mug, 2 Pack" becomes "cafe-mug-2-pack". Empty when nothing in the name is usable. */
export function slugify(text: string): string {
  return text
    .normalize('NFKD') // splits "é" into "e" and an accent mark
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
