/**
 * PDF reader tests (FR-4.7, FR-4.8, T-1, T-2).
 *
 * The fixtures are tagged PDFs with real structure trees and parent trees
 * (see fixtures/generate-pdf.mjs), so what is tested here is the machinery a
 * faculty member's exported PDF actually carries.
 */
import { join } from "node:path";
import { runAccessibilityChecks } from "@accessibility-docs/core";
import { describe, expect, it } from "vitest";
import { pdfToModel } from "../src/index.js";
import {
  checkPdfFixture,
  codes,
  FIXTURES,
  readPdf,
  readPdfFixture,
} from "./helpers.js";

const PASS = join(FIXTURES, "pdf", "pass", "tagged-handout.pdf");

describe("pdfToModel", () => {
  it("reads the title, the language and one section per page", async () => {
    const model = await readPdf(PASS);

    expect(model.source).toBe("pdf");
    expect(model.documentName).toBe("Photosynthesis handout");
    expect(model.flags).toEqual({
      tagged: true,
      hasText: true,
      language: "en-US",
    });

    const sections = model.nodes.filter((node) => node.type === "section");
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({
      role: "page",
      title: "Photosynthesis",
      location: { page: 1 },
    });
  });

  it("maps the structure tree to headings, paragraphs, figures and tables", async () => {
    const model = await readPdf(PASS);

    expect(model.nodes.map((node) => node.type)).toEqual([
      "title",
      "section",
      "heading",
      "paragraph",
      "figure",
      "table",
    ]);

    const heading = model.nodes.find((node) => node.type === "heading");
    expect(heading).toMatchObject({ level: 1, text: "Photosynthesis" });

    const paragraph = model.nodes.find((node) => node.type === "paragraph");
    expect(paragraph).toMatchObject({
      text: "Light reactions happen in the thylakoid membrane.",
    });
  });

  it("reads /Alt as the figure's alt description", async () => {
    const model = await readPdf(PASS);
    const figure = model.nodes.find((node) => node.type === "figure");

    expect(figure).toMatchObject({
      altDescription: "Bar chart of light absorption by wavelength.",
      location: { page: 1 },
    });
  });

  it("addresses a figure by its marked-content id, so the writer can find it", async () => {
    const model = await readPdf(PASS);
    const figure = model.nodes.find((node) => node.type === "figure");

    expect(figure?.sourceRef).toBe("pdf:figure#page=1&mcid=2");
    // The address is also the figure's source: a PDF figure is a region of a
    // page, not a separate file, so there is nothing else to point at.
    expect(figure?.type === "figure" && figure.src).toBe(
      "pdf:figure#page=1&mcid=2"
    );
  });

  it("reads TH cells as headers and TD cells as data", async () => {
    const model = await readPdf(PASS);
    const table = model.nodes.find((node) => node.type === "table");

    expect(table?.type === "table" && table.rows).toEqual([
      {
        cells: [
          { text: "Stage", header: true, colspan: 1, rowspan: 1 },
          { text: "Location", header: true, colspan: 1, rowspan: 1 },
        ],
      },
      {
        cells: [
          { text: "Light reactions", header: false, colspan: 1, rowspan: 1 },
          { text: "Thylakoid", header: false, colspan: 1, rowspan: 1 },
        ],
      },
    ]);
  });

  it("falls back to the file name when the PDF has no /Title", async () => {
    const model = await readPdfFixture("A001", "fail", "no-document-title");

    expect(model.documentName).toBe("no-document-title");
    expect(model.nodes.some((node) => node.type === "title")).toBe(false);
  });

  /**
   * FR-4.8 — an untagged file still has to rank alongside the rest of a
   * batch, so it produces a model. What it must not do is invent structure
   * that is not in the file.
   */
  it("reads an untagged PDF as pages with no structure", async () => {
    const model = await readPdfFixture("A016", "fail", "untagged");

    expect(model.flags).toMatchObject({ tagged: false, hasText: true });
    expect(model.nodes.map((node) => node.type)).toEqual(["title", "section"]);
  });

  it("reports a scan as having no extractable text", async () => {
    const model = await readPdfFixture("A017", "fail", "scanned-pages");

    expect(model.flags).toMatchObject({ tagged: true, hasText: false });
  });

  it("refuses a file that is not a PDF", async () => {
    await expect(
      pdfToModel(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]))
    ).rejects.toThrow(/not a PDF/);
  });
});

/** T-1 / T-2: the fail file reports exactly its rule, the pass file nothing. */
interface FixturePair {
  code: string;
  fail: string;
  pass?: string;
  /** Codes the fail file reports besides `code`, with why. */
  alsoReports?: string[];
}

const FIXTURE_PAIRS: FixturePair[] = [
  { code: "A001", fail: "no-document-title", pass: "document-title" },
  { code: "A004", fail: "figure-without-alt", pass: "figure-with-alt" },
  {
    code: "A011",
    fail: "table-without-header-row",
    pass: "table-with-header-row",
  },
  { code: "A015", fail: "no-language", pass: "language-set" },
  {
    code: "A016",
    fail: "untagged",
    // An untagged file has no tagged figures, headings or tables to check, so
    // A016 is the whole report: everything else is unknowable until it is
    // tagged. A009 does not fire because the file has no blocks to navigate.
  },
  {
    code: "A017",
    fail: "scanned-pages",
    // A scan's one tagged figure does carry alt text, so the only other
    // finding is the one that matters: none of the text can be read.
  },
];

describe.each(FIXTURE_PAIRS)("$code", ({ code, fail, pass, alsoReports }) => {
  it(`reports ${code} on ${fail}`, async () => {
    const report = await checkPdfFixture(code, "fail", fail);

    expect(codes(report)).toEqual([code, ...(alsoReports ?? [])].sort());
  });

  if (pass) {
    it(`reports nothing on ${pass}`, async () => {
      const report = await checkPdfFixture(code, "pass", pass);

      expect(report.issues).toEqual([]);
    });
  }
});

/**
 * A table laid out across pages (FR-4.7d, FR-4.7e).
 *
 * pdf.js answers per page, and a spanning table appears on each page in full,
 * with the other pages' rows present but empty. What the reader keeps, and
 * what it says about the fragment, is the difference between a false finding
 * and a true one.
 */
describe("tables split across pages", () => {
  it("keeps only the rows that are on this page", async () => {
    const model = await readPdfFixture("A011", "pass", "table-spanning-pages");
    const tables = model.nodes.filter((node) => node.type === "table");

    expect(tables).toHaveLength(2);
    expect(tables[0].type === "table" && tables[0].rows).toEqual([
      {
        cells: [
          { text: "Assessment", header: true, colspan: 1, rowspan: 1, id: "hdr-0" },
          { text: "Weight", header: true, colspan: 1, rowspan: 1, id: "hdr-1" },
        ],
      },
      {
        cells: [
          { text: "Quizzes", header: false, colspan: 1, rowspan: 1 },
          { text: "20%", header: false, colspan: 1, rowspan: 1 },
        ],
      },
    ]);
    // The blank rows that belong to page 2 are gone, rather than showing as
    // empty rows and making the table look ragged to A012.
    expect(tables[1].type === "table" && tables[1].rows).toHaveLength(2);
  });

  /**
   * One tagged table, laid out over two pages: the header row still governs
   * the rows on page 2, so there is nothing to report and nothing to fix.
   */
  it("reports nothing when the fragments are one tagged table", async () => {
    const report = await checkPdfFixture("A011", "pass", "table-spanning-pages");

    expect(report.issues).toEqual([]);

    const model = await readPdfFixture("A011", "pass", "table-spanning-pages");
    const second = model.nodes.filter((node) => node.type === "table")[1];
    expect(second.type === "table" && second.continuation).toEqual({
      startsOnPage: 1,
      sameTable: true,
    });
  });

  /**
   * A table per page is the common export, and then page 2 genuinely has no
   * headings: A011 fires, and says where the headings actually are.
   */
  it("reports A011 against a detached continuation and names the page", async () => {
    const model = await readPdfFixture(
      "A011",
      "fail",
      "table-continued-on-next-page"
    );
    const second = model.nodes.filter((node) => node.type === "table")[1];

    expect(second.type === "table" && second.continuation).toEqual({
      startsOnPage: 1,
      sameTable: false,
    });

    const report = runAccessibilityChecks(model);
    expect(codes(report)).toEqual(["A011"]);
    expect(report.issues[0].message).toContain("continues the table on page 1");
    expect(report.issues[0].location?.page).toBe(2);
  });

  it("reads a header cell's id and a data cell's header references", async () => {
    const model = await readPdfFixture("A011", "pass", "table-spanning-pages");
    const first = model.nodes.filter((node) => node.type === "table")[0];

    expect(
      first.type === "table" && first.rows[0].cells.map((cell) => cell.id)
    ).toEqual(["hdr-0", "hdr-1"]);
    expect(
      first.type === "table" && first.rows[1].cells[0].headers
    ).toBeUndefined();
  });
});
