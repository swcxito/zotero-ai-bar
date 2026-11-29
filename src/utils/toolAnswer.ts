export const TOOL_FINAL_ANSWER_MARKER = '<!-- zaibar:final -->';

/** The model may emit the marker across several text deltas. */
export function readToolAnswer(text: string): { text: string; isFinal: boolean } {
  const start = text.trimStart();
  if (start.startsWith(TOOL_FINAL_ANSWER_MARKER)) {
    return { text: start.slice(TOOL_FINAL_ANSWER_MARKER.length).trimStart(), isFinal: true };
  }
  return { text: TOOL_FINAL_ANSWER_MARKER.startsWith(start) ? '' : text, isFinal: false };
}

export function stripToolAnswerMarker(text: string): string {
  return text.replace(/^[\t ]*<!-- zaibar:final -->[\t ]*\r?\n?/gm, '');
}
