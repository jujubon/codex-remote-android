// Include room for a full input, a line of context and the card's insets.
export function canPinAnswer(viewport: number, footer: number, focused: boolean) {
  return !focused && footer > 0 && viewport >= footer + 112;
}

export function answerScrollDelta(top: number, bottom: number, visibleTop: number, visibleBottom: number) {
  if (bottom > visibleBottom) return bottom - visibleBottom;
  if (top < visibleTop) return top - visibleTop;
  return 0;
}
