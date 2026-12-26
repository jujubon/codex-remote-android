// These two optional flags live inside the encrypted note, never in a
// separate per-note index. Backup metadata may not point at an arbitrary URL.
export const notePapers = ['plain', 'honey', 'rose', 'sage', 'sky'] as const;
export const noteCovers = ['lake', 'forest', 'night'] as const;
export type NotePaper = typeof notePapers[number];
export type NoteCover = typeof noteCovers[number];

export function validNotePaper(value: unknown): value is NotePaper {
  return notePapers.some(item => item === value);
}

export function validNoteCover(value: unknown): value is NoteCover {
  return noteCovers.some(item => item === value);
}

export function noteCoverImage(value: unknown) {
  return validNoteCover(value) ? 'url("/themes/' + value + '.webp")' : undefined;
}
