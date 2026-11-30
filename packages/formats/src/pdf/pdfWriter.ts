/**
 * PDF writer (FR-5.6 to FR-5.10): the original file plus a list of approved
 * fixes, out as a new file.
 *
 * The two rules the PPTX writer holds to hold here as well. **The upload is
 * never modified** — pdf-lib parses the bytes and serializes a new document.
 * And a fix that cannot be applied is reported rather than guessed at, which
 * matters more for PDFs than for decks: a PDF that was never tagged has
 * nowhere to put alt text, and saying so is the honest answer (FR-5.10).
 */
import type { PDFDict, PDFObject, PDFPage, PDFRef } from "pdf-lib";
import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
} from "pdf-lib";
import { FormatReadError } from "../errors.js";
import type { FileLike } from "../zip.js";
import { toBytes } from "../zip.js";
import { assertPdfSignature } from "./pdfjs.js";
import { parseFigureRef, parseTableRef } from "./structTree.js";

export type PdfFix =
  /** FR-5.6 — the document title, plus "show it in the title bar". */
  | { kind: "document-title"; title: string }
  /** FR-5.7 — the catalog's `/Lang`, as a BCP 47 tag. */
  | { kind: "document-language"; language: string }
  /**
   * FR-5.8 — `/Alt` on a figure's structure element. `sourceRef` is the
   * address the reader gave the figure (`pdf:figure#page=1&mcid=2`).
   */
  | { kind: "alt-text"; sourceRef: string; description: string }
  /**
   * FR-5.9 — turn the first row's `/TD` cells into `/TH`. `sourceRef` is the
   * address the reader gave the table (`pdf:table#page=1&mcid=3`).
   */
  | { kind: "table-header"; sourceRef: string }
  /**
   * FR-5.12 — a table continued from an earlier page: associate this
   * fragment's cells with the header row of the table on `fromPage`, rather
   * than inventing a header row out of its data.
   */
  | { kind: "table-headers-from"; sourceRef: string; fromPage: number };

export interface SkippedPdfFix {
  fix: PdfFix;
  reason: string;
}

export interface PdfWriteResult {
  /** A new file. The one that was passed in is untouched. */
  bytes: Uint8Array;
  applied: PdfFix[];
  skipped: SkippedPdfFix[];
  /** Things the user should know about what was written. */
  notes: string[];
}

/** FR-5.10 — what a PDF with no structure tree needs instead of this tool. */
const NEEDS_TAGGING =
  "This PDF needs full tagging (or OCR). Re-export it from the source file with accessibility tags on, or use Adobe Acrobat's Autotag.";

export async function applyPdfFixes(
  file: FileLike,
  fixes: readonly PdfFix[]
): Promise<PdfWriteResult> {
  const bytes = await toBytes(file);
  assertPdfSignature(bytes);

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, {
      // Writing a fix should not quietly rewrite when the file was produced or
      // last changed; those dates describe the original document.
      updateMetadata: false,
    });
  } catch {
    throw new FormatReadError(
      "corrupt",
      "This PDF could not be opened for editing. It may be damaged; try re-exporting it from the original file."
    );
  }

  const applied: PdfFix[] = [];
  const skipped: SkippedPdfFix[] = [];
  const notes: string[] = [];

  for (const fix of fixes) {
    try {
      const outcome = applyOne(doc, fix);
      if (outcome.ok) {
        applied.push(fix);
        if (outcome.note) {
          notes.push(outcome.note);
        }
      } else {
        skipped.push({ fix, reason: outcome.reason });
      }
    } catch {
      skipped.push({
        fix,
        reason:
          "This fix could not be written into the file. The PDF may have been produced by an unusual tool.",
      });
    }
  }

  const out = await doc.save({ useObjectStreams: false });

  return { bytes: out, applied, skipped, notes };
}

type FixOutcome = { ok: true; note?: string } | { ok: false; reason: string };

function applyOne(doc: PDFDocument, fix: PdfFix): FixOutcome {
  switch (fix.kind) {
    case "document-title":
      return setDocumentTitle(doc, fix.title);
    case "document-language":
      return setLanguage(doc, fix.language);
    case "alt-text":
      return setAltText(doc, fix.sourceRef, fix.description);
    case "table-header":
      return setTableHeader(doc, fix.sourceRef);
    case "table-headers-from":
      return setTableHeadersFrom(doc, fix.sourceRef, fix.fromPage);
    default:
      return { ok: false, reason: "This kind of fix is not supported yet." };
  }
}

/**
 * FR-5.6 — `/Title` on its own is not enough: a reader announces the file
 * name unless `/ViewerPreferences /DisplayDocTitle` says to use the title, so
 * both are written together.
 */
function setDocumentTitle(doc: PDFDocument, title: string): FixOutcome {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "A document title cannot be empty." };
  }

  doc.setTitle(trimmed, { showInWindowTitleBar: true });
  return { ok: true };
}

/** FR-5.7 — `/Lang` on the catalog, which is the one assistive tech reads. */
function setLanguage(doc: PDFDocument, language: string): FixOutcome {
  const trimmed = language.trim();
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(trimmed)) {
    return {
      ok: false,
      reason: `"${language}" is not a language tag. Use a tag like "en-US".`,
    };
  }

  doc.setLanguage(trimmed);
  return { ok: true };
}

/**
 * FR-5.8 — `/Alt` on the figure's structure element.
 *
 * The element is found the way the format itself defines the link: the page's
 * `/StructParents` is a key into the structure tree's parent tree, and the
 * figure's marked-content id is the index into that key's array. Where a
 * figure has no marked content of its own, the reader fell back to counting
 * figures on the page, and so does this.
 */
function setAltText(
  doc: PDFDocument,
  sourceRef: string,
  description: string
): FixOutcome {
  const trimmed = description.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason:
        "An alt description cannot be empty. Describe the image, or mark it decorative in the source file.",
    };
  }

  const target = parseFigureRef(sourceRef);
  if (!target) {
    return { ok: false, reason: "This image's location could not be read." };
  }

  const structTreeRoot = lookupDict(
    doc,
    doc.catalog.get(PDFName.of("StructTreeRoot"))
  );
  if (!structTreeRoot) {
    // FR-5.10 — there is no structure tree, so there is no element to carry
    // the description. Writing it anywhere else would look like a fix and
    // change nothing a screen reader reads.
    return { ok: false, reason: NEEDS_TAGGING };
  }

  let page: PDFPage;
  try {
    page = doc.getPage(target.page - 1);
  } catch {
    return { ok: false, reason: "That page is not in this PDF any more." };
  }

  const element =
    target.mcid === undefined
      ? figureByOrdinal(doc, structTreeRoot, page, target.ordinal ?? 1)
      : figureByMcid(doc, structTreeRoot, page, target.mcid);

  if (!element) {
    return {
      ok: false,
      reason:
        "This image could not be found in the PDF's structure tree. Re-read the file and try again.",
    };
  }

  const role = element.get(PDFName.of("S"));
  if (role instanceof PDFName && role.asString() !== "/Figure") {
    return {
      ok: false,
      reason:
        "The element at this position is not tagged as a figure, so alt text does not belong on it.",
    };
  }

  // A hex string carries any character a description might use; a literal
  // string would have to escape them and cannot hold UTF-16 at all.
  element.set(PDFName.of("Alt"), PDFHexString.fromText(trimmed));
  return { ok: true };
}

/**
 * FR-5.9 — the first row's cells become `/TH` so assistive technology can
 * announce the column each data cell belongs to.
 */
function setTableHeader(doc: PDFDocument, sourceRef: string): FixOutcome {
  const target = parseTableRef(sourceRef);
  if (!target) {
    return { ok: false, reason: "This table's location could not be read." };
  }

  const structTreeRoot = lookupDict(
    doc,
    doc.catalog.get(PDFName.of("StructTreeRoot"))
  );
  if (!structTreeRoot) {
    return { ok: false, reason: NEEDS_TAGGING };
  }

  let page: PDFPage;
  try {
    page = doc.getPage(target.page - 1);
  } catch {
    return { ok: false, reason: "That page is not in this PDF any more." };
  }

  const table =
    target.mcid === undefined
      ? elementByOrdinal(doc, structTreeRoot, page, "Table", target.ordinal ?? 1)
      : tableFromMcid(doc, structTreeRoot, page, target.mcid);

  if (!table) {
    return {
      ok: false,
      reason:
        "This table could not be found in the PDF's structure tree. Re-read the file and try again.",
    };
  }

  const firstRow = firstTableRow(doc, table);
  if (!firstRow) {
    return { ok: false, reason: "This table has no rows to mark as headers." };
  }

  let changed = 0;
  for (const kid of asList(doc, firstRow.get(PDFName.of("K")))) {
    const cell = lookupDict(doc, kid);
    if (!cell) {
      continue;
    }
    const role = cell.get(PDFName.of("S"));
    if (!(role instanceof PDFName)) {
      continue;
    }
    if (role.asString() === "/TD") {
      cell.set(PDFName.of("S"), PDFName.of("TH"));
      changed += 1;
    }
  }

  if (changed === 0) {
    return {
      ok: false,
      reason:
        "The first row has no data cells to promote. It may already be marked as a header.",
    };
  }

  return { ok: true };
}

/** The structure element that owns a marked-content id on a page. */
/**
 * FR-5.12 — give a continued table its headings back.
 *
 * A long table laid out across pages is often exported as a separate table
 * per page, and only the first one gets the header row. Promoting the
 * continuation's first row (FR-5.9) would be wrong twice over: it loses a row
 * of data and it announces every value below it under the wrong heading. The
 * association PDF defines for exactly this is `/Headers` on a data cell,
 * naming the `/ID`s of the header cells it belongs to — and those header
 * cells may sit on another page.
 *
 * So this walks the fragment's rows and, column by column, points each cell
 * at the header cell above it in the table that starts on `fromPage`. Header
 * cells without an `/ID` get one, because nothing can be pointed at
 * otherwise.
 */
function setTableHeadersFrom(
  doc: PDFDocument,
  sourceRef: string,
  fromPage: number
): FixOutcome {
  const target = parseTableRef(sourceRef);
  if (!target) {
    return { ok: false, reason: "This table's location could not be read." };
  }

  const structTreeRoot = lookupDict(
    doc,
    doc.catalog.get(PDFName.of("StructTreeRoot"))
  );
  if (!structTreeRoot) {
    return { ok: false, reason: NEEDS_TAGGING };
  }

  let page: PDFPage;
  let headerPage: PDFPage;
  try {
    page = doc.getPage(target.page - 1);
    headerPage = doc.getPage(fromPage - 1);
  } catch {
    return { ok: false, reason: "That page is not in this PDF any more." };
  }

  const table =
    target.mcid === undefined
      ? elementByOrdinal(doc, structTreeRoot, page, "Table", target.ordinal ?? 1)
      : tableFromMcid(doc, structTreeRoot, page, target.mcid);

  if (!table) {
    return {
      ok: false,
      reason:
        "This table could not be found in the PDF's structure tree. Re-read the file and try again.",
    };
  }

  const headerCells = headerRowCells(doc, structTreeRoot, headerPage);
  if (headerCells.length === 0) {
    return {
      ok: false,
      reason: `No header row was found on page ${fromPage}, so there is nothing to point these cells at.`,
    };
  }

  const rows = tableRows(doc, table);
  if (rows.length === 0) {
    return { ok: false, reason: "This table has no rows to associate." };
  }

  // Matching by column position only holds while every cell is one column
  // wide. A merged cell has to be judged by a person, not guessed at here.
  for (const row of rows) {
    for (const cell of cellsOf(doc, row)) {
      if (spanOf(cell, "ColSpan") > 1 || spanOf(cell, "RowSpan") > 1) {
        return {
          ok: false,
          reason:
            "This table has merged cells, so which heading each one belongs to cannot be worked out automatically. Set the headings in the source file and export again.",
        };
      }
    }
  }

  const ids = headerCells.map((cell, column) =>
    headerIdFor(doc, structTreeRoot, cell, fromPage, column)
  );

  let associated = 0;
  let widest = 0;

  for (const row of rows) {
    const cells = cellsOf(doc, row);
    widest = Math.max(widest, cells.length);

    for (const [column, cell] of cells.entries()) {
      const id = ids[column];
      if (id === undefined) {
        continue;
      }
      setCellHeaders(doc, cell, [id]);
      associated += 1;
    }
  }

  if (associated === 0) {
    return {
      ok: false,
      reason: "None of this table's cells could be associated with a heading.",
    };
  }

  const note =
    widest > headerCells.length
      ? `Page ${target.page}'s table has more columns than the header row on page ${fromPage}, so the extra columns were left without a heading. Check them.`
      : `The cells on page ${target.page} now point at the header row on page ${fromPage}. The rows themselves were not changed.`;

  return { ok: true, note };
}

/** The cells of the first row that carries `TH` cells on this page. */
function headerRowCells(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage
): PDFDict[] {
  let found: PDFDict[] = [];

  walkStructTree(doc, structTreeRoot, (element) => {
    if (found.length > 0) {
      return;
    }
    const role = element.get(PDFName.of("S"));
    if (!(role instanceof PDFName) || role.asString() !== "/TR") {
      return;
    }

    const cells = cellsOf(doc, element);
    const headers = cells.filter((cell) => {
      const cellRole = cell.get(PDFName.of("S"));
      return cellRole instanceof PDFName && cellRole.asString() === "/TH";
    });

    if (headers.length === 0 || headers.length !== cells.length) {
      return;
    }

    // The row has to belong to the page the headings were seen on: a long
    // document can hold several tables with the same shape.
    const owner = pageOfElement(doc, element);
    if (owner && !isRefTo(owner, page.ref)) {
      return;
    }

    found = headers;
  });

  return found;
}

/** Every `TR` under a table, in order. */
function tableRows(doc: PDFDocument, table: PDFDict): PDFDict[] {
  const rows: PDFDict[] = [];

  const visit = (node: PDFDict, depth: number): void => {
    if (depth > 16) {
      return;
    }
    for (const kid of asList(doc, node.get(PDFName.of("K")))) {
      const child = lookupDict(doc, kid);
      if (!child) {
        continue;
      }
      const role = child.get(PDFName.of("S"));
      if (role instanceof PDFName && role.asString() === "/TR") {
        rows.push(child);
        continue;
      }
      // THead, TBody and TFoot group rows rather than being rows.
      visit(child, depth + 1);
    }
  };

  visit(table, 0);
  return rows;
}

/** The `TH` and `TD` cells of a row, in order. */
function cellsOf(doc: PDFDocument, row: PDFDict): PDFDict[] {
  const cells: PDFDict[] = [];

  for (const kid of asList(doc, row.get(PDFName.of("K")))) {
    const cell = lookupDict(doc, kid);
    if (!cell) {
      continue;
    }
    const role = cell.get(PDFName.of("S"));
    if (
      role instanceof PDFName &&
      (role.asString() === "/TH" || role.asString() === "/TD")
    ) {
      cells.push(cell);
    }
  }

  return cells;
}

/** A cell's `/ColSpan` or `/RowSpan`, from wherever its attributes sit. */
function spanOf(cell: PDFDict, key: "ColSpan" | "RowSpan"): number {
  for (const attributes of attributeDicts(cell)) {
    const value = attributes.get(PDFName.of(key));
    if (value instanceof PDFNumber) {
      return value.asNumber();
    }
  }
  return 1;
}

/** `/A` is one attribute dictionary or an array of them. */
function attributeDicts(cell: PDFDict): PDFDict[] {
  const attributes = cell.get(PDFName.of("A"));

  if (attributes instanceof PDFArray) {
    return attributes
      .asArray()
      .filter((entry): entry is PDFDict => isDict(entry));
  }

  return isDict(attributes) ? [attributes] : [];
}

/**
 * The header cell's `/ID`, minting one when it has none.
 *
 * `/Headers` can only name an id, so a header cell without one cannot be
 * pointed at. The id is also registered in the structure tree's `/IDTree`,
 * which is how a reader looks an id up.
 */
function headerIdFor(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  cell: PDFDict,
  fromPage: number,
  column: number
): string {
  const existing = cell.get(PDFName.of("ID"));
  if (existing instanceof PDFString || existing instanceof PDFHexString) {
    return existing.decodeText();
  }

  const id = `a11y-hdr-p${fromPage}-c${column + 1}`;
  cell.set(PDFName.of("ID"), PDFString.of(id));
  registerId(doc, structTreeRoot, id, cell);
  return id;
}

/**
 * Adds an id to the structure tree's `/IDTree`.
 *
 * A name tree's `/Names` array has to stay sorted by key, so entries are
 * merged and re-sorted. A tree that has already been split into `/Kids`
 * ranges is left alone: inserting into one correctly means rebalancing it,
 * and the association itself still holds without the index.
 */
function registerId(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  id: string,
  cell: PDFDict
): void {
  const ref = doc.context.getObjectRef(cell);
  if (!ref) {
    return;
  }

  const idTree = lookupDict(doc, structTreeRoot.get(PDFName.of("IDTree")));

  if (!idTree) {
    structTreeRoot.set(
      PDFName.of("IDTree"),
      doc.context.obj({ Names: [PDFString.of(id), ref] })
    );
    return;
  }

  const names = resolve(doc, idTree.get(PDFName.of("Names")));
  if (!(names instanceof PDFArray)) {
    return;
  }

  const entries: { key: string; value: PDFObject }[] = [];
  for (let index = 0; index + 1 < names.size(); index += 2) {
    const key = resolve(doc, names.get(index));
    const value = names.get(index + 1);
    if (
      value !== undefined &&
      (key instanceof PDFString || key instanceof PDFHexString)
    ) {
      entries.push({ key: key.decodeText(), value });
    }
  }
  entries.push({ key: id, value: ref });
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  idTree.set(
    PDFName.of("Names"),
    doc.context.obj(
      entries.flatMap((entry) => [PDFString.of(entry.key), entry.value])
    )
  );
}

/**
 * Writes `/Headers` on a data cell, keeping whatever else its table
 * attributes already say.
 */
function setCellHeaders(
  doc: PDFDocument,
  cell: PDFDict,
  ids: string[]
): void {
  const headers = doc.context.obj(ids.map((id) => PDFString.of(id)));

  for (const attributes of attributeDicts(cell)) {
    const owner = attributes.get(PDFName.of("O"));
    if (owner instanceof PDFName && owner.asString() === "/Table") {
      attributes.set(PDFName.of("Headers"), headers);
      return;
    }
  }

  const added = doc.context.obj({
    O: PDFName.of("Table"),
    Headers: headers,
  });

  const existing = cell.get(PDFName.of("A"));
  if (existing instanceof PDFArray) {
    existing.push(added);
    return;
  }
  if (isDict(existing)) {
    cell.set(PDFName.of("A"), doc.context.obj([existing, added]));
    return;
  }

  cell.set(PDFName.of("A"), added);
}

function elementByMcid(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage,
  mcid: number
): PDFDict | undefined {
  const structParents = page.node.get(PDFName.of("StructParents"));
  if (!(structParents instanceof PDFNumber)) {
    return undefined;
  }

  const parentTree = lookupDict(
    doc,
    structTreeRoot.get(PDFName.of("ParentTree"))
  );
  if (!parentTree) {
    return undefined;
  }

  const entry = numberTreeLookup(doc, parentTree, structParents.asNumber());
  if (!(entry instanceof PDFArray)) {
    // A page with a single tagged element may point straight at it rather
    // than at an array of elements, in which case mcid 0 is that element.
    return mcid === 0 ? lookupDict(doc, entry) : undefined;
  }

  return lookupDict(doc, entry.get(mcid));
}

function figureByMcid(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage,
  mcid: number
): PDFDict | undefined {
  return elementByMcid(doc, structTreeRoot, page, mcid);
}

/**
 * A table's MCIDs usually sit on its cells, not on the `Table` element. Walk
 * up from the addressed cell (or row) until a `Table` is found.
 */
function tableFromMcid(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage,
  mcid: number
): PDFDict | undefined {
  let current = elementByMcid(doc, structTreeRoot, page, mcid);
  let depth = 0;

  while (current && depth < 32) {
    const role = current.get(PDFName.of("S"));
    if (role instanceof PDFName && role.asString() === "/Table") {
      return current;
    }
    current = lookupDict(doc, current.get(PDFName.of("P")));
    depth += 1;
  }

  return undefined;
}

/** The nth element of a given role on a page, in structure-tree order. */
function elementByOrdinal(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage,
  roleName: string,
  ordinal: number
): PDFDict | undefined {
  const pageRef = page.ref;
  const expected = `/${roleName}`;
  let seen = 0;
  let found: PDFDict | undefined;

  walkStructTree(doc, structTreeRoot, (element) => {
    if (found) {
      return;
    }
    const role = element.get(PDFName.of("S"));
    if (!(role instanceof PDFName) || role.asString() !== expected) {
      return;
    }
    // Tables (and some other parents) often omit `/Pg`; the page is on a
    // descendant cell instead. Figures usually declare it on themselves.
    const owner =
      element.get(PDFName.of("Pg")) ?? pageOfElement(doc, element);
    if (!isRefTo(owner, pageRef)) {
      return;
    }
    seen += 1;
    if (seen === ordinal) {
      found = element;
    }
  });

  return found;
}

/** First `/Pg` found on this element or under it. */
function pageOfElement(
  doc: PDFDocument,
  element: PDFDict,
  depth = 0
): PDFObject | undefined {
  if (depth > 16) {
    return undefined;
  }
  const own = element.get(PDFName.of("Pg"));
  if (own) {
    return own;
  }
  for (const kid of asList(doc, element.get(PDFName.of("K")))) {
    const child = lookupDict(doc, kid);
    if (!child) {
      continue;
    }
    const found = pageOfElement(doc, child, depth + 1);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** The nth `Figure` on a page, in structure-tree order. */
function figureByOrdinal(
  doc: PDFDocument,
  structTreeRoot: PDFDict,
  page: PDFPage,
  ordinal: number
): PDFDict | undefined {
  return elementByOrdinal(doc, structTreeRoot, page, "Figure", ordinal);
}

/** First `TR` under a table, walking through `THead` / `TBody` if needed. */
function firstTableRow(doc: PDFDocument, table: PDFDict): PDFDict | undefined {
  const visit = (node: PDFDict, depth: number): PDFDict | undefined => {
    if (depth > 16) {
      return undefined;
    }
    for (const kid of asList(doc, node.get(PDFName.of("K")))) {
      const child = lookupDict(doc, kid);
      if (!child) {
        continue;
      }
      const role = child.get(PDFName.of("S"));
      if (role instanceof PDFName && role.asString() === "/TR") {
        return child;
      }
      const nested = visit(child, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return undefined;
  };

  return visit(table, 0);
}

function walkStructTree(
  doc: PDFDocument,
  node: PDFDict,
  visit: (element: PDFDict) => void,
  depth = 0
): void {
  // Structure trees are shallow in practice; the limit is only here so a file
  // with a cycle cannot hang the browser.
  if (depth > 64) {
    return;
  }

  const kids = node.get(PDFName.of("K"));

  for (const kid of asList(doc, kids)) {
    const element = lookupDict(doc, kid);
    if (!element) {
      continue;
    }
    visit(element);
    walkStructTree(doc, element, visit, depth + 1);
  }
}

/** `/K` is one object, an array of them, or a marked-content id. */
function asList(doc: PDFDocument, value: PDFObject | undefined): PDFObject[] {
  const resolved = resolve(doc, value);
  if (resolved instanceof PDFArray) {
    return resolved.asArray().slice();
  }
  return resolved ? [resolved] : [];
}

/**
 * A number tree (PDF 1.7, 7.9.7): `/Nums` holds key and value side by side,
 * and `/Kids` splits a large tree into ranges.
 */
function numberTreeLookup(
  doc: PDFDocument,
  node: PDFDict,
  key: number,
  depth = 0
): PDFObject | undefined {
  if (depth > 32) {
    return undefined;
  }

  const nums = resolve(doc, node.get(PDFName.of("Nums")));
  if (nums instanceof PDFArray) {
    for (let index = 0; index + 1 < nums.size(); index += 2) {
      const candidate = resolve(doc, nums.get(index));
      if (candidate instanceof PDFNumber && candidate.asNumber() === key) {
        return resolve(doc, nums.get(index + 1));
      }
    }
  }

  const kids = resolve(doc, node.get(PDFName.of("Kids")));
  if (!(kids instanceof PDFArray)) {
    return undefined;
  }

  for (const kid of kids.asArray()) {
    const child = lookupDict(doc, kid);
    if (!child) {
      continue;
    }

    const limits = resolve(doc, child.get(PDFName.of("Limits")));
    if (limits instanceof PDFArray) {
      const low = resolve(doc, limits.get(0));
      const high = resolve(doc, limits.get(1));
      if (
        low instanceof PDFNumber &&
        high instanceof PDFNumber &&
        (key < low.asNumber() || key > high.asNumber())
      ) {
        continue;
      }
    }

    const found = numberTreeLookup(doc, child, key, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function resolve(
  doc: PDFDocument,
  value: PDFObject | undefined
): PDFObject | undefined {
  if (value === undefined) {
    return undefined;
  }
  return doc.context.lookup(value) ?? value;
}

function lookupDict(
  doc: PDFDocument,
  value: PDFObject | undefined
): PDFDict | undefined {
  const resolved = resolve(doc, value);
  return isDict(resolved) ? resolved : undefined;
}

function isDict(value: PDFObject | undefined): value is PDFDict {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PDFDict).get === "function" &&
    typeof (value as PDFDict).set === "function"
  );
}

function isRefTo(value: PDFObject | undefined, ref: PDFRef): boolean {
  const candidate = value as PDFRef | undefined;
  return (
    candidate?.objectNumber === ref.objectNumber &&
    candidate?.generationNumber === ref.generationNumber
  );
}
