import { z } from "zod";

// Widefleet keeps its own copy of each organization's logo. The version changes with it.
export const organizationLogo = z
  .string()
  .regex(/^\/organizations\/[^/?#]+\/logo\?v=[0-9a-f]{16}$/);

// Pages scale a chosen logo to a small square, which stays far below this size.
export const maxOrganizationLogoBytes = 100 * 1024;

export const organizationLogoPath = (organizationId: string, version: string) =>
  organizationLogo.parse(`/organizations/${encodeURIComponent(organizationId)}/logo?v=${version}`);

// Logos show at most 36 px wide, so 128 px stays sharp on 3x screens. A PNG this size stays
// below the upload limit whatever the image, so no browser needs another encoder.
const size = 128;

/**
 * Draws any image the browser can show, SVG included, into a small square PNG. A wide or tall logo keeps its proportions with transparent margins.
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

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/png");
    });

    return blob && new File([blob], "logo.png", { type: "image/png" });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};
