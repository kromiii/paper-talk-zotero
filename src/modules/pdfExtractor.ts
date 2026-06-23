/**
 * Extracts the full text content from a PDF open in Zotero's PDF reader.
 *
 * Handles Gecko XrayWrapper unwrapping required for cross-context access
 * to the PDF.js `PDFViewerApplication` and its document objects.
 *
 * @param reader - An active Zotero PDF reader instance
 * @returns The full text of the PDF, formatted as "[Page N]\n<text>\n\n"
 * @throws If the reader is not a PDF, or if the PDF is not fully loaded
 */
export async function extractPdfText(
  reader: _ZoteroTypes.ReaderInstance,
): Promise<string> {
  if (reader.type !== "pdf") {
    throw new Error("Only PDF documents are supported for text extraction");
  }

  const pdfView = reader._primaryView as _ZoteroTypes.Reader.PDFView;
  const iframeWindow = pdfView._iframeWindow;
  let PDFViewerApplication = (iframeWindow as any)?.PDFViewerApplication;
  if (!PDFViewerApplication) {
    throw new Error("PDF reader is not fully loaded yet");
  }

  // Unwrap from Gecko XrayWrapper for cross-context property access
  PDFViewerApplication =
    PDFViewerApplication.wrappedJSObject || PDFViewerApplication;

  let pdfDocument = PDFViewerApplication.pdfDocument;
  if (!pdfDocument) {
    throw new Error("PDF document is not loaded");
  }
  pdfDocument = pdfDocument.wrappedJSObject || pdfDocument;

  const { numPages } = pdfDocument;
  let fullText = "";

  for (let i = 1; i <= numPages; i++) {
    let page = await pdfDocument.getPage(i);
    page = page.wrappedJSObject || page;

    let textContent = await page.getTextContent();
    textContent = textContent.wrappedJSObject || textContent;

    const pageText = (textContent.items as any[])
      .map((item: any) => {
        const rawItem = item.wrappedJSObject || item;
        return rawItem.str;
      })
      .join(" ");

    fullText += `[Page ${i}]\n${pageText}\n\n`;
  }

  return fullText;
}
