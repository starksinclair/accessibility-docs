/**
 * "Suggest with AI" for one image's alt text (FR-10).
 *
 * One component for both places a description gets written: the fix panel in
 * the issue sidebar, and the alt-text editor on the slide or page itself. The
 * two used to differ — the sidebar could suggest and the canvas could not —
 * which meant improving a description that already existed was always manual.
 * Describing an image is the same job wherever the user starts it.
 *
 * It also works for both formats. A PPTX picture is sent straight from the
 * package; a PDF figure is cropped out of the rasterised page (pdfRegion),
 * because a PDF figure is a region of a content stream rather than a file.
 *
 * FR-9.9 — nothing is written by this component. It hands the draft back and
 * labels it as a suggestion for the user to review.
 */
import { useId, useState } from "react";
import type { NodeLocation } from "@accessibility-docs/core";
import { PdfRegionError, renderPdfRegion } from "./pdfRegion";
import { requestSuggestion, SuggestionError } from "./suggestClient";
import type { DocumentFormat } from "./types";
import type { PdfJsDocument } from "./usePdfDocument";

export interface AltTextSuggestProps {
  format: DocumentFormat;
  /** PPTX: the extracted picture. Absent means the media is not loaded yet. */
  imageUrl?: string;
  /** PDF: the open document the page is cropped from. */
  pdfDocument?: PdfJsDocument | null;
  /** PDF: which page the figure sits on, and where on it. */
  page?: number;
  bbox?: NodeLocation["bbox"];
  /** Context sent with the image so the description stays on topic. */
  slideTitle?: string;
  nearbyText?: string;
  /** Called with the suggested description for the caller to put in its field. */
  onSuggestion: (description: string) => void;
}

/** What the user is told when there is nothing to send. */
function blockedReason(
  props: AltTextSuggestProps
): string | undefined {
  if (props.format === "pdf") {
    return props.pdfDocument
      ? undefined
      : "The page preview is still loading. Once it appears, a suggestion can be drawn from it.";
  }

  return props.imageUrl
    ? undefined
    : "This image is still loading. Once the preview appears, it can be sent for a suggestion.";
}

export function AltTextSuggest(props: AltTextSuggestProps) {
  const { format, imageUrl, pdfDocument, page, bbox, onSuggestion } = props;
  const fieldId = useId();
  const [teachingGoal, setTeachingGoal] = useState("");
  const [assessmentMode, setAssessmentMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [rationale, setRationale] = useState<string | null>(null);
  const [wholePage, setWholePage] = useState(false);

  const where = format === "pdf" ? "page" : "slide";
  const blocked = blockedReason(props);

  const suggest = async () => {
    setBusy(true);
    setProblem(null);
    setRationale(null);
    setWholePage(false);

    try {
      let url: string;

      if (format === "pdf") {
        if (!pdfDocument || page === undefined) {
          throw new SuggestionError(
            "There is no page preview to take the figure from. Describe it yourself."
          );
        }
        const region = await renderPdfRegion(pdfDocument, page, bbox);
        url = region.dataUrl;
        // Say so rather than letting a description of the whole page look
        // like a description of the figure.
        setWholePage(!region.cropped);
      } else {
        if (!imageUrl) {
          throw new SuggestionError(
            "This image has not loaded yet, so there is nothing to send."
          );
        }
        url = imageUrl;
      }

      const result = await requestSuggestion({
        kind: "alt-text",
        imageUrl: url,
        ...(props.slideTitle ? { slideTitle: props.slideTitle } : {}),
        ...(props.nearbyText ? { nearbyText: props.nearbyText } : {}),
        ...(teachingGoal.trim() ? { teachingGoal: teachingGoal.trim() } : {}),
        assessmentMode,
      });

      if (result.kind !== "alt-text") {
        throw new SuggestionError("The suggestion came back in the wrong shape.");
      }

      onSuggestion(
        result.decorative
          ? "Decorative: this image carries no information."
          : result.altDescription
      );
      setRationale(result.rationale || null);
    } catch (error) {
      setProblem(
        error instanceof SuggestionError || error instanceof PdfRegionError
          ? error.message
          : "The suggestion could not be produced. Try again, or write it yourself."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="alt-suggest">
      <label className="fix-label" htmlFor={`${fieldId}-goal`}>
        What is this {where} teaching?{" "}
        <span className="fix-optional">Optional</span>
      </label>
      <input
        id={`${fieldId}-goal`}
        className="fix-input"
        type="text"
        value={teachingGoal}
        disabled={busy}
        onChange={(event) => setTeachingGoal(event.target.value)}
        placeholder="Sent with the suggestion request to keep it on topic"
      />

      <div className="fix-check">
        <input
          id={`${fieldId}-assess`}
          type="checkbox"
          checked={assessmentMode}
          disabled={busy}
          onChange={(event) => setAssessmentMode(event.target.checked)}
        />
        <label htmlFor={`${fieldId}-assess`}>
          This image is part of a quiz or exam
        </label>
      </div>
      <p className="fix-note">
        {assessmentMode
          ? "The description will name what the figure shows without giving away the answer."
          : "Tick this and the description will stop short of answering the question."}
      </p>

      {blocked ? <p className="fix-note">{blocked}</p> : null}

      {problem ? <p className="fix-problem">{problem}</p> : null}

      {wholePage ? (
        <p className="fix-note">
          This figure has no recorded position on the page, so the whole page
          was sent. Check the description is about the figure and not its
          neighbours.
        </p>
      ) : null}

      {rationale ? (
        <p className="fix-ai-notice">
          {/* FR-9.9 — never presented as a finished answer. */}
          <strong>AI suggestion, review before applying.</strong> {rationale}
        </p>
      ) : null}

      <div className="alt-suggest-actions">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy || blocked !== undefined}
          onClick={() => void suggest()}
        >
          {busy ? "Working…" : "Suggest with AI"}
        </button>
      </div>
    </div>
  );
}
