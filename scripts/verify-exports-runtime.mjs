/**
 * Repeatable runtime verification script executed inside the built production image.
 * Proves that the MEC crest image, PDFKit + Helvetica fonts, and ExcelJS + its full
 * dependency tree work end-to-end in the production container.
 * Exits 0 on success; any error exits non-zero and stops a deploy.
 */
import fs from "node:fs";
import path from "node:path";

async function main() {
  const crestPath = path.join(process.cwd(), "public", "brand", "mec-logo-256.png");
  if (!fs.existsSync(crestPath)) {
    throw new Error(`Missing MEC crest image at ${crestPath}`);
  }

  // 1. Prove PDFKit loads fonts and embeds the school crest cleanly
  const { default: PDFDocument } = await import("pdfkit");
  const pdfBuffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 44, bufferPages: true });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.image(crestPath, 44, 44, { width: 42 });
    doc.font("Helvetica-Bold").fontSize(14).text("MEC ONE — Runtime Export Check", 96, 48);
    doc.font("Helvetica").fontSize(10).text("PDF fonts and crest verified.", 96, 68);
    doc.end();
  });

  if (pdfBuffer.subarray(0, 5).toString("utf8") !== "%PDF-" || pdfBuffer.length < 1000) {
    throw new Error(`Generated PDF failed sanity check (bytes=${pdfBuffer.length})`);
  }

  // 2. Prove ExcelJS + full dependency tree builds and re-reads a workbook cleanly
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Summary");
  sheet.columns = [
    { header: "Metric", key: "metric", width: 24 },
    { header: "Value", key: "value", width: 16 },
  ];
  sheet.addRow(["Enquiries", 12]);
  const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

  const wbCheck = new ExcelJS.Workbook();
  await wbCheck.xlsx.load(xlsxBuf);
  const checkSheet = wbCheck.getWorksheet("Summary");
  if (!checkSheet || checkSheet.getRow(2).getCell(2).value !== 12) {
    throw new Error("Generated Excel workbook failed read-back verification");
  }

  console.log(
    JSON.stringify({
      ok: true,
      crestPath,
      pdfBytes: pdfBuffer.length,
      xlsxBytes: xlsxBuf.length,
    })
  );
}

main().catch((err) => {
  console.error("Runtime export verification FAILED:", err);
  process.exit(1);
});
