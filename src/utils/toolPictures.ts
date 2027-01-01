// SPDX-License-Identifier: AGPL-3.0-only
/** Split images from model-visible metadata for all tool transports. */
export function splitToolPictures(output: any) {
  const { dataUrl, images, ...rest } = output;
  const urls: unknown[] = [];
  if (dataUrl != null) urls.push(dataUrl);
  if (Array.isArray(images)) {
    rest.images = images.map(({ dataUrl, ...meta }: any) => {
      urls.push(dataUrl);
      return meta;
    });
  } else if (images !== undefined) rest.images = images;
  const pictures = [];
  for (const url of urls) {
    const match = typeof url === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(url);
    if (!match) {
      rest.error = 'Invalid PDF capture image.';
      continue;
    }
    pictures.push({ url, mimeType: match[1].toLowerCase(), data: match[2].replace(/[\r\n]/g, '') });
  }
  return { rest, pictures };
}
