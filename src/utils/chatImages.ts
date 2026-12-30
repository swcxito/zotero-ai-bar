// SPDX-License-Identifier: AGPL-3.0-only
/** Keep the caption on the attachment, even when identical pixels occur twice. */
export interface ChatImage {
  readonly src: string;
  readonly caption?: string;
}

export function asChatImage(image: string | ChatImage): ChatImage {
  return typeof image === 'string' ? { src: image } : image;
}

/** Number the final sequence, including page captures, and put each caption
 * immediately before its image. Existing plain screenshot turns stay unchanged. */
export function imageMessageParts(images: (string | ChatImage)[]) {
  const attachments = images.map(asChatImage);
  const numbered = attachments.some((image) => image.caption);
  const parts: ({ type: 'file'; data: string; mediaType: string } | { type: 'text'; text: string })[] = [];
  for (const [index, { src, caption }] of attachments.entries()) {
    if (numbered) {
      const label = caption ? ' PDF caption (quoted source): ' + JSON.stringify(caption) : '';
      parts.push({ type: 'text', text: '\n[Image ' + (index + 1) + ']' + label + '\n' });
    }
    const mediaType = /^data:([^;,]+);base64,/i.exec(src)?.[1].toLowerCase() ?? 'image/png';
    parts.push({ type: 'file', data: src, mediaType });
  }
  return parts;
}
