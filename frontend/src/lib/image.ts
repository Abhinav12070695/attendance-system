/**
 * Client-side image preparation. Phone cameras produce 3–12 MB photos; the backend accepts
 * at most MAX_UPLOAD_BYTES and downsizes to 1024 px anyway, so we resize before upload to
 * stay under the limit and keep uploads fast on mobile data.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const TARGET_MAX_SIDE = 1280;
export const JPEG_QUALITY = 0.85;
/** Files already this small and accepted by the backend are sent unchanged. */
const PASS_THROUGH_BYTES = 1.5 * 1024 * 1024;

export function scaledSize(width: number, height: number, maxSide = TARGET_MAX_SIDE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide || longest === 0) return { width, height };
  const ratio = maxSide / longest;
  return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
}

export function canvasToJpeg(canvas: HTMLCanvasElement, quality = JPEG_QUALITY): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode failed"))), "image/jpeg", quality);
  });
}

/** Draws any drawable (video frame, bitmap, image) into a JPEG no larger than TARGET_MAX_SIDE. */
export async function drawToJpeg(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const size = scaledSize(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.drawImage(source, 0, 0, size.width, size.height);
  return canvasToJpeg(canvas);
}

/**
 * Shrinks an uploaded photo if needed. Honors EXIF orientation (phone photos are often
 * stored sideways). Returns the original file when it is already small and a JPEG/PNG.
 */
export async function prepareUpload(file: File): Promise<Blob> {
  if (file.size <= PASS_THROUGH_BYTES) return file;
  if (typeof createImageBitmap !== "function") return file; // very old browser: let the server decide
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return await drawToJpeg(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}
