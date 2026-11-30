/**
 * Cuts a figure out of a rasterised PDF page so it can be sent for a
 * suggestion (FR-10.2).
 *
 * A PPTX picture is a file inside the package, so it can be lifted out whole.
 * A PDF figure is a marked region of a page's content stream, with no file
 * behind it — but the viewer already draws the page (FR-8.2a), and the
 * structure tree gives the figure's bbox (FR-8.6). Rendering that page and
 * cropping the bbox produces the same thing the endpoint wants: the picture
 * the user is describing, and nothing else on the page.
 *
 * Without a bbox the whole page is sent instead. That is honest — it is what
 * the figure is part of — and the prompt is told which it got.
 */
import type { NodeLocation } from "@accessibility-docs/core";
import type { PdfJsDocument } from "./usePdfDocument";

/**
 * Longest edge of the crop handed to the model, in pixels. Big enough to read
 * axis labels on a chart, small enough to stay well inside the endpoint's
 * 5 MB limit.
 */
const MAX_EDGE = 1400;

/** Never rasterise a whole page at more than this, whatever the crop needs. */
const MAX_PAGE_SCALE = 4;

export interface PdfRegionImage {
  /** A PNG data URL, which `requestSuggestion` can fetch and encode. */
  dataUrl: string;
  /** False when no bbox was known and the whole page was captured. */
  cropped: boolean;
}

export class PdfRegionError extends Error {}

/**
 * Renders `pageNumber` and returns `bbox` as a PNG.
 *
 * `bbox` is PDF user space — [x, y, width, height] in points from the
 * bottom-left of the page — so it is flipped onto the canvas's top-left
 * origin here, the same conversion BboxHighlight makes for the overlay.
 */
export async function renderPdfRegion(
  document: PdfJsDocument,
  pageNumber: number,
  bbox?: NodeLocation["bbox"]
): Promise<PdfRegionImage> {
  const page = await document.getPage(pageNumber);
  const unscaled = page.getViewport({ scale: 1 });

  // Scale so the *crop* lands near MAX_EDGE, not the page: a small figure on
  // a big page would otherwise come out too coarse to describe.
  const targetWidth = bbox ? bbox[2] : unscaled.width;
  const targetHeight = bbox ? bbox[3] : unscaled.height;
  const longest = Math.max(targetWidth, targetHeight);
  const scale =
    longest > 0 ? Math.min(MAX_EDGE / longest, MAX_PAGE_SCALE) : 1;

  const viewport = page.getViewport({ scale });
  const canvas = window.document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    throw new PdfRegionError(
      "This page could not be drawn, so there is no picture to send. Describe the figure yourself."
    );
  }

  // Figures are often transparent over the page; without this they would be
  // sent as black on black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);

  try {
    await page.render({ canvas, canvasContext: context, viewport }).promise;
  } catch {
    throw new PdfRegionError(
      "This page could not be drawn, so there is no picture to send. Describe the figure yourself."
    );
  }

  if (!bbox) {
    return { dataUrl: canvas.toDataURL("image/png"), cropped: false };
  }

  const [x, y, width, height] = bbox;
  // PDF y counts up from the bottom; the canvas counts down from the top.
  const left = Math.round(x * scale);
  const top = Math.round((unscaled.height - (y + height)) * scale);
  const cropWidth = Math.round(width * scale);
  const cropHeight = Math.round(height * scale);

  // A bbox that falls outside the page (or has no area) means the structure
  // tree disagrees with the page; send the page rather than a blank crop.
  const clipped = clip(
    { left, top, width: cropWidth, height: cropHeight },
    canvas.width,
    canvas.height
  );
  if (!clipped) {
    return { dataUrl: canvas.toDataURL("image/png"), cropped: false };
  }

  const crop = window.document.createElement("canvas");
  crop.width = clipped.width;
  crop.height = clipped.height;
  const cropContext = crop.getContext("2d", { alpha: false });
  if (!cropContext) {
    return { dataUrl: canvas.toDataURL("image/png"), cropped: false };
  }

  cropContext.fillStyle = "#ffffff";
  cropContext.fillRect(0, 0, crop.width, crop.height);
  cropContext.drawImage(
    canvas,
    clipped.left,
    clipped.top,
    clipped.width,
    clipped.height,
    0,
    0,
    clipped.width,
    clipped.height
  );

  return { dataUrl: crop.toDataURL("image/png"), cropped: true };
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The part of `rect` that is actually on the canvas, or undefined. */
function clip(rect: Rect, canvasWidth: number, canvasHeight: number): Rect | undefined {
  const left = Math.max(0, Math.min(rect.left, canvasWidth));
  const top = Math.max(0, Math.min(rect.top, canvasHeight));
  const right = Math.max(0, Math.min(rect.left + rect.width, canvasWidth));
  const bottom = Math.max(0, Math.min(rect.top + rect.height, canvasHeight));

  const width = right - left;
  const height = bottom - top;

  // A sliver is not a figure: fall back to the page.
  if (width < 8 || height < 8) {
    return undefined;
  }

  return { left, top, width, height };
}
