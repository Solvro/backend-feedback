import type { FeedbackLimits } from "../types.ts";

export const MAX_FILE_SIDE = 2560;

const save = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob?.size ? resolve(blob) : reject(Error("Empty picture"))),
      type,
      quality,
    ),
  );

/** Open a file as the browser shows it: upright, first frame only. */
async function open(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** The size of a file follows the number of pixels, so its root says how far to go down. */
const MARGIN = 0.95;
const MAX_ROUNDS = 5;
export const nextScale = (scale: number, bytes: number, allowed: number): number =>
  scale * Math.sqrt(allowed / bytes) * MARGIN;

/**
 * Save the pixels of a chosen file as a new one. The position, the camera and everything else
 * a photo says about its author stay behind, and most phone photos fit the limits.
 */
export async function prepareFile(file: File, limits: FeedbackLimits): Promise<Blob> {
  const image = await open(file);
  const width = "naturalWidth" in image ? image.naturalWidth : image.width;
  const height = "naturalHeight" in image ? image.naturalHeight : image.height;
  if (!width || !height) throw Error("Empty picture");
  let scale = Math.min(
    1,
    Math.min(MAX_FILE_SIDE, limits.picture_side) / Math.max(width, height),
    Math.sqrt(limits.picture_pixels / (width * height)),
  );
  const photo = file.type !== "image/png";
  for (let round = 1; ; round++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const context = canvas.getContext("2d", { alpha: !photo });
    if (!context) throw Error("No canvas");
    if (photo) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await save(canvas, photo ? "image/jpeg" : "image/png", 0.88);
    // Still too large after the last round: the form says so next to the picture.
    if (blob.size <= limits.picture_bytes || round === MAX_ROUNDS) {
      if ("close" in image) image.close();
      return blob;
    }
    scale = nextScale(scale, blob.size, limits.picture_bytes);
  }
}

export interface Cover {
  /** Fractions of the picture's sides, from 0 to 1. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Paint the covers into the pixels. What was underneath is not in the new file. */
export async function burnCovers(
  blob: Blob,
  covers: readonly Cover[],
  color: string,
): Promise<Blob> {
  const image = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("No canvas");
  context.drawImage(image, 0, 0);
  image.close();
  context.fillStyle = color;
  for (const { x, y, width, height } of covers) {
    const left = Math.floor(x * canvas.width);
    const top = Math.floor(y * canvas.height);
    context.fillRect(
      left,
      top,
      Math.ceil((x + width) * canvas.width) - left,
      Math.ceil((y + height) * canvas.height) - top,
    );
  }
  return save(canvas, blob.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.92);
}
