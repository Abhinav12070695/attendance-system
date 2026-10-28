import type { FaceBox } from "./types";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where an image drawn with object-fit: contain lands inside its container. */
export function containRect(containerWidth: number, containerHeight: number, imageWidth: number, imageHeight: number): Rect {
  if (containerWidth <= 0 || containerHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.min(containerWidth / imageWidth, containerHeight / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return { x: (containerWidth - width) / 2, y: (containerHeight - height) / 2, width, height };
}

/**
 * A face box from the server (pixels of the processed image, never mirrored) placed on the
 * displayed picture. `mirrored` flips it horizontally for a picture shown mirrored (selfie view).
 */
export function placeBox(box: FaceBox, imageWidth: number, imageHeight: number, frame: Rect, mirrored = false): Rect {
  const sx = frame.width / imageWidth;
  const sy = frame.height / imageHeight;
  const left = mirrored ? imageWidth - box.x - box.width : box.x;
  return { x: frame.x + left * sx, y: frame.y + box.y * sy, width: box.width * sx, height: box.height * sy };
}
