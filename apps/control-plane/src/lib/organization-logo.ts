import { maxOrganizationLogoBytes } from "@platform/contracts";

const size = 256;

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });

/**
 * Draws any image the browser can show, SVG included, into a square PNG or WebP small enough
 * to store. A wide or tall logo keeps its proportions with transparent margins.
 */
export const squareLogo = async (file: File) => {
  const url = URL.createObjectURL(file);

  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // An SVG without its own size fills the square.
    const width = image.naturalWidth || size;
    const height = image.naturalHeight || size;
    const scale = Math.min(size / width, size / height);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");

    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      image,
      (size - width * scale) / 2,
      (size - height * scale) / 2,
      width * scale,
      height * scale,
    );

    for (const [type, quality] of [
      ["image/png", undefined],
      ["image/webp", 0.9],
    ] as const) {
      const blob = await encode(canvas, type, quality);

      if (blob && blob.type === type && blob.size <= maxOrganizationLogoBytes)
        return new File([blob], "logo", { type });
    }

    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};
