const FACES = [
  '400 12px Inter',
  '500 12px Inter',
  '600 12px Inter',
  '700 12px Inter',
  '400 12px "JetBrains Mono"',
  '500 12px "JetBrains Mono"',
  '600 12px "JetBrains Mono"',
];

/** Asks the browser to fetch every weight up front so `document.fonts.check` is true on any page. */
export async function loadThemeFonts(): Promise<void> {
  if (!('fonts' in document)) return;
  await Promise.allSettled(FACES.map((face) => document.fonts.load(face)));
}
