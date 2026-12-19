// Serialize the actual diagram at its natural size, independent of the
// viewport, theme and zoom. Keep app styles and event handlers out of it.
export function workflowImage(svg: SVGSVGElement) {
  const copy = svg.cloneNode(true);

  if (!(copy instanceof SVGSVGElement)) throw new Error("Missing diagram");
  const { width, height } = svg.viewBox.baseVal;
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  copy.setAttribute("style", "background:white;color:#18181b");

  for (const node of copy.querySelectorAll('[role="button"]')) node.remove();

  const palette = new Map([
    ["var(--background)", "white"],
    ["var(--foreground)", "#18181b"],
    ["var(--muted-foreground)", "#52525b"],
    ["var(--border)", "#d4d4d8"],
  ]);

  for (const node of [copy, ...copy.querySelectorAll("[fill], [stroke], [color]")]) {
    for (const attr of ["fill", "stroke", "color"]) {
      const color = palette.get(node.getAttribute(attr) ?? "");

      if (color) node.setAttribute(attr, color);
    }
  }

  return new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" });
}

export function downloadWorkflow(svg: SVGSVGElement) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(workflowImage(svg));
  link.download = "workflow.svg";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function png(svg: SVGSVGElement) {
  const image = new Image();
  image.src = URL.createObjectURL(workflowImage(svg));

  try {
    await image.decode();
    const canvas = document.createElement("canvas");

    const scale = Math.min(
      2,
      8192 / Math.max(image.width, image.height),
      Math.sqrt(16_000_000 / (image.width * image.height)),
    );

    canvas.width = Math.ceil(image.width * scale);
    canvas.height = Math.ceil(image.height * scale);
    const ctx = canvas.getContext("2d");

    if (!ctx) throw new Error("Missing canvas");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Missing image")))),
    );
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export function copyWorkflow(svg: SVGSVGElement) {
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png(svg) })]);
}
