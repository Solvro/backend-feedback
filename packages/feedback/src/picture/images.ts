import { later } from "./pace.ts";

const TIME = 2500;

const within = <T>(task: Promise<T>): Promise<T | undefined> =>
  Promise.race([task.catch(() => undefined), later(TIME).then(() => undefined)]);

export const readAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("Empty picture"))), "image/png"),
  );

/** The file behind an address, if the browser lets this page read it. */
export async function fetchAsDataUrl(url: string): Promise<string | undefined> {
  if (url.startsWith("data:")) return url;
  return within(
    (async () => {
      const response = await fetch(url, {
        credentials: "same-origin",
        signal: AbortSignal.timeout(TIME),
      });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      return readAsDataUrl(await response.blob());
    })(),
  );
}

/** The picture an element shows now, no larger than it is on the screen. */
export async function readImage(
  image: HTMLImageElement,
  width: number,
  height: number,
  scale: number,
): Promise<string | undefined> {
  if (!image.complete || !image.naturalWidth) return undefined;
  const drawn = await within(
    (async () => {
      const fit = Math.min(
        1,
        Math.max(width / image.naturalWidth, height / image.naturalHeight) * scale,
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * fit));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * fit));
      canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
      // Throws for a picture from another website that does not allow reading.
      return readAsDataUrl(await toBlob(canvas));
    })(),
  );
  return drawn ?? fetchAsDataUrl(image.currentSrc || image.src);
}
