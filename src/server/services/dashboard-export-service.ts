import fs from "node:fs";
import path from "node:path";
import type ExcelJS from "exceljs";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { getDashboardData, type DashboardData } from "./dashboard-service";
import { ForbiddenError } from "./family-service";
import { getNairobiParts } from "./working-time";

const PRIVACY_NOTE =
  "Top figures, weekly bars, stage totals and places left are exact. In Sources, Campaigns and Lost reasons, counts under 5 are shown as < 5 (with a second row marked Hidden where needed, and hidden rows listed last) so individual families cannot be worked out by subtraction.";

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel DDE & formula execution)
 * by prefixing any string starting with =, +, -, @, tab, or carriage return with a single quote.
 */
export function sanitizeSpreadsheetCell(
  value: string | number | Date | null | undefined
): string | number | Date {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || value instanceof Date) return value;
  const s = String(value);
  if (/^[=+\-@\t\r]/.test(s) || /^[=+\-@]/.test(s.trimStart())) {
    return `'${s}`;
  }
  return s;
}

function safeRow(
  values: Array<string | number | Date | null | undefined>
): Array<string | number | Date> {
  return values.map((v) => sanitizeSpreadsheetCell(v));
}

function formatDaysSoFar(days: number): string {
  return days === 1 ? "1 day so far" : `${days} days so far`;
}

export async function generateDashboardExcel(data: DashboardData): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "PREMIUM EDUCATIONAL INSTITUTION CRM Admissions CRM";
  wb.created = new Date();

  const styleHeader = (sheet: ExcelJS.Worksheet) => {
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
    headerRow.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF163A85" },
    };
    sheet.columns.forEach((col) => {
      if (!col.width) col.width = 24;
    });
  };

  // 1. Summary sheet
  const summarySheet = wb.addWorksheet("Summary");
  summarySheet.columns = [
    { header: "Metric", key: "metric", width: 34 },
    { header: "Value", key: "value", width: 22 },
    { header: "Notes", key: "notes", width: 52 },
  ];
  summarySheet.addRow(safeRow(["Report", "PREMIUM EDUCATIONAL INSTITUTION CRM — Admissions Dashboard", data.baselineSubtitle]));
  summarySheet.addRow(safeRow(["Intake", data.selectedIntakeName, ""]));
  summarySheet.addRow(safeRow(["Section", data.selectedSectionName, ""]));
  summarySheet.addRow(
    safeRow(["Role scope", data.isAggregateOnly ? "Aggregate only" : "Detailed", ""])
  );
  summarySheet.addRow(
    safeRow(["Enquiries", data.summary.enquiries, `${data.summary.enquiriesThisWeek} this week`])
  );
  if (data.summary.stillOpen !== null) {
    summarySheet.addRow(safeRow(["Applications still open", data.summary.stillOpen, ""]));
  }
  summarySheet.addRow(safeRow(["Enrolled", data.summary.enrolled, data.summary.enrolledNote]));
  if (data.summary.enrolledPct !== null) {
    const r = summarySheet.addRow(safeRow(["Enrolment rate", data.summary.enrolledPct / 100, ""]));
    r.getCell(2).numFmt = "0%";
  }
  if (!data.isMarketingOnly) {
    const ansRow = summarySheet.addRow(
      safeRow([
        "Answered within target",
        data.summary.answeredWithinTargetPct !== null
          ? data.summary.answeredWithinTargetPct / 100
          : "—",
        data.summary.answeredWithinTargetNote,
      ])
    );
    if (data.summary.answeredWithinTargetPct !== null) {
      ansRow.getCell(2).numFmt = "0%";
    }
    summarySheet.addRow(
      safeRow(["Median first reply (working time)", data.summary.medianFirstReplyLabel, ""])
    );
    summarySheet.addRow(safeRow(["Follow-ups overdue", data.summary.overdueFollowUps ?? 0, ""]));
  }
  if (data.hasSuppressedCells) {
    summarySheet.addRow(safeRow(["Privacy note", "< 5 / Hidden", PRIVACY_NOTE]));
  }
  styleHeader(summarySheet);

  // 2. Weekly enquiries (real Excel dates!)
  const weekSheet = wb.addWorksheet("Weekly enquiries");
  weekSheet.columns = [
    { header: "Week starting (Monday)", key: "week", width: 24 },
    { header: "Enquiries", key: "count", width: 16 },
    { header: "Status", key: "status", width: 22 },
  ];
  for (const w of data.weeklyEnquiries.weeks) {
    const dt = new Date(`${w.weekStart}T00:00:00Z`);
    const row = weekSheet.addRow(
      safeRow([
        dt,
        w.count,
        w.isCurrentWeek && w.daysSoFar ? formatDaysSoFar(w.daysSoFar) : "Full week",
      ])
    );
    row.getCell(1).numFmt = "yyyy-mm-dd";
  }
  styleHeader(weekSheet);

  // 3. Conversion funnel (real percentages!)
  if (data.funnel) {
    const funnelSheet = wb.addWorksheet("How far families get");
    funnelSheet.columns = [
      { header: "Stage", key: "stage", width: 28 },
      { header: "Families reached", key: "count", width: 20 },
      { header: "% of enquiries", key: "pct", width: 18 },
    ];
    for (const r of data.funnel.rows) {
      const row = funnelSheet.addRow(
        safeRow([r.label, r.count, r.pctOfEnquiries !== null ? r.pctOfEnquiries / 100 : "—"])
      );
      if (r.pctOfEnquiries !== null) row.getCell(3).numFmt = "0%";
    }
    styleHeader(funnelSheet);
  }

  // 4. Sources ("Where they come from", real percentages!)
  const srcSheet = wb.addWorksheet("Where they come from");
  srcSheet.columns = [
    { header: "First source", key: "source", width: 28 },
    { header: "Enquiries", key: "enquiries", width: 16 },
    { header: "Enrolled", key: "enrolled", width: 16 },
    { header: "Conversion", key: "conv", width: 16 },
  ];
  for (const s of data.sources) {
    const row = srcSheet.addRow(
      safeRow([
        s.label,
        s.enquiries !== null ? s.enquiries : s.displayEnquiries,
        s.enrolled !== null ? s.enrolled : s.displayEnrolled,
        s.conversionPct !== null ? s.conversionPct / 100 : "—",
      ])
    );
    if (s.conversionPct !== null) row.getCell(4).numFmt = "0%";
  }
  styleHeader(srcSheet);

  // 4b. Campaigns & source labels (if permitted)
  if (data.campaigns && data.campaigns.length > 0) {
    const campSheet = wb.addWorksheet("Campaigns & labels");
    campSheet.columns = [
      { header: "First source", key: "source", width: 22 },
      { header: "Source / Campaign label", key: "label", width: 34 },
      { header: "Enquiries", key: "enquiries", width: 14 },
      { header: "Enrolled", key: "enrolled", width: 14 },
      { header: "Conversion", key: "conv", width: 14 },
    ];
    for (const c of data.campaigns) {
      const row = campSheet.addRow(
        safeRow([
          c.sourceLabel,
          c.label,
          c.enquiries !== null ? c.enquiries : c.displayEnquiries,
          c.enrolled !== null ? c.enrolled : c.displayEnrolled,
          c.conversionPct !== null ? c.conversionPct / 100 : "—",
        ])
      );
      if (c.conversionPct !== null) row.getCell(5).numFmt = "0%";
    }
    styleHeader(campSheet);
  }

  // 5. Places left (real integers for Taken, Held, Left, Total places!)
  if (data.placesLeft) {
    const placesSheet = wb.addWorksheet("Places left");
    placesSheet.columns = [
      { header: data.placesLeft.level === "grade" ? "Grade" : "Section", key: "name", width: 24 },
      { header: "Taken", key: "taken", width: 14 },
      { header: "Held", key: "held", width: 14 },
      { header: "Left", key: "left", width: 14 },
      { header: "Total places", key: "places", width: 16 },
      { header: "Notes", key: "notes", width: 38 },
    ];
    for (const p of data.placesLeft.rows) {
      placesSheet.addRow(
        safeRow([
          p.name,
          p.taken,
          p.held,
          p.left !== null ? p.left : "Not set",
          p.places > 0 ? p.places : "Not set",
          p.untrackedNote ?? "",
        ])
      );
    }
    styleHeader(placesSheet);
  }

  // 6. Lost reasons (respects suppressedTotal for Leadership)
  if (data.lostReasons) {
    const lostSheet = wb.addWorksheet("Why families were lost");
    lostSheet.columns = [
      { header: "Lost reason", key: "reason", width: 32 },
      { header: "Closed applications", key: "count", width: 24 },
    ];
    if (data.lostReasons.suppressedTotal) {
      lostSheet.addRow(safeRow(["Summary", data.lostReasons.displayTotal]));
    } else {
      for (const l of data.lostReasons.rows) {
        lostSheet.addRow(safeRow([l.label, l.count !== null ? l.count : l.displayCount]));
      }
    }
    styleHeader(lostSheet);
  }

  // 7. First reply by channel (RPT-05, Super Admin & Head of Admissions ONLY)
  if (data.firstReplyByChannel && !data.isAggregateOnly) {
    const chSheet = wb.addWorksheet("First reply by channel");
    chSheet.columns = [
      { header: "Channel", key: "channel", width: 24 },
      { header: "Median first reply", key: "median", width: 22 },
      { header: "Replies due", key: "due", width: 16 },
      { header: "Targets missed", key: "missed", width: 16 },
    ];
    for (const ch of data.firstReplyByChannel) {
      chSheet.addRow(
        safeRow([ch.label, ch.medianFirstReplyLabel, ch.repliesDue, ch.targetsMissed])
      );
    }
    styleHeader(chSheet);
  }

  // 8. Officers (ONLY for non-aggregate roles — never Leadership or Marketing)
  if (data.officers && !data.isAggregateOnly) {
    const offSheet = wb.addWorksheet("Officers");
    offSheet.columns = [
      { header: "Officer", key: "name", width: 28 },
      { header: "Open applications", key: "open", width: 20 },
      { header: "Median first reply", key: "median", width: 22 },
      { header: "Targets missed", key: "missed", width: 18 },
      { header: "Overdue follow-ups", key: "overdue", width: 20 },
    ];
    for (const o of data.officers) {
      offSheet.addRow(
        safeRow([o.name, o.openCount, o.medianFirstReplyLabel, o.targetsMissed, o.overdueCount])
      );
    }
    styleHeader(offSheet);
  }

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

export async function generateDashboardPdf(data: DashboardData): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 44,
      bufferPages: true,
      info: {
        Title: "PREMIUM EDUCATIONAL INSTITUTION CRM — Admissions Dashboard",
        Author: "Moi Educational Centre",
      },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Header with MEC crest if present
    const crestPath = path.join(process.cwd(), "public", "brand", "mec-logo-256.png");
    const headerStartY = doc.y;
    if (fs.existsSync(crestPath)) {
      try {
        doc.image(crestPath, 44, headerStartY, { width: 42 });
      } catch {
        // ignore logo draw error
      }
    }

    doc
      .fillColor("#2457C5")
      .font("Helvetica-Bold")
      .fontSize(13)
      .text("PREMIUM EDUCATIONAL INSTITUTION CRM — Admissions Dashboard", 96, headerStartY);
    doc
      .fillColor("#777777")
      .font("Helvetica")
      .fontSize(9.5)
      .text(data.baselineSubtitle, 96, doc.y + 2);
    const generatedEat = new Date().toLocaleString("en-KE", {
      timeZone: "Africa/Nairobi",
      dateStyle: "medium",
      timeStyle: "short",
    });
    doc
      .fontSize(8.5)
      .text(
        `Generated ${generatedEat} (EAT) · Scope: ${data.isAggregateOnly ? "Aggregate only" : "Detailed"}`,
        96,
        doc.y + 2
      );

    doc.moveDown(1.0);
    doc
      .strokeColor("#E8E8ED")
      .lineWidth(1)
      .moveTo(44, doc.y)
      .lineTo(551, doc.y)
      .stroke();
    doc.moveDown(0.7);

    // Keep any table of 12 rows or fewer completely together on one page (Part A #5);
    // for larger tables, keep heading + table header + at least 4 rows together.
    const ensureSectionSpace = (rowCount = 3, hasSubtitle = true) => {
      const rowsToKeep = rowCount <= 12 ? rowCount : 4;
      const needed = (hasSubtitle ? 56 : 42) + rowsToKeep * 16 + 10;
      if (doc.y + needed > 755) {
        doc.addPage();
      }
    };

    const drawSectionTitle = (title: string, subtitle?: string, rowCount = 3) => {
      ensureSectionSpace(rowCount, Boolean(subtitle));
      doc.fillColor("#1D1D1F").font("Helvetica-Bold").fontSize(12).text(title, 44);
      if (subtitle) {
        doc.fillColor("#777777").font("Helvetica").fontSize(8.8).text(subtitle, 44);
      }
      doc.moveDown(0.3);
    };

    const drawSimpleTable = (headers: string[], rows: string[][], colWidths: number[]) => {
      const startX = 44;
      const drawHeaderRow = () => {
        const y = doc.y;
        doc.rect(startX, y, 507, 18).fill("#EDF2FC");
        doc.fillColor("#102D6B").font("Helvetica-Bold").fontSize(8.5);
        let x = startX + 4;
        headers.forEach((h, i) => {
          doc.text(h, x, y + 4, {
            width: colWidths[i] - 8,
            align: i === 0 ? "left" : "right",
            lineBreak: false,
          });
          x += colWidths[i];
        });
        doc.y = y + 20;
      };

      drawHeaderRow();
      doc.font("Helvetica").fontSize(8.5).fillColor("#1D1D1F");
      for (const row of rows) {
        if (doc.y > 755) {
          doc.addPage();
          drawHeaderRow();
          doc.font("Helvetica").fontSize(8.5).fillColor("#1D1D1F");
        }
        const y = doc.y;
        let x = startX + 4;
        row.forEach((cell, i) => {
          doc.text(cell, x, y + 2, {
            width: colWidths[i] - 8,
            align: i === 0 ? "left" : "right",
            ellipsis: true,
            lineBreak: false,
          });
          x += colWidths[i];
        });
        doc.y = y + 16;
        doc
          .strokeColor("#EDF2FC")
          .lineWidth(0.5)
          .moveTo(startX, doc.y)
          .lineTo(startX + 507, doc.y)
          .stroke();
      }
      doc.moveDown(0.75);
    };

    // Summary KPIs
    const kpiRows: string[][] = [
      ["Enquiries", String(data.summary.enquiries), `${data.summary.enquiriesThisWeek} this week`],
    ];
    if (data.summary.stillOpen !== null) {
      kpiRows.push(["Applications still open", String(data.summary.stillOpen), ""]);
    }
    kpiRows.push(["Enrolled", String(data.summary.enrolled), data.summary.enrolledNote]);
    if (!data.isMarketingOnly) {
      kpiRows.push([
        "Answered within target",
        data.summary.answeredWithinTargetLabel,
        data.summary.answeredWithinTargetNote,
      ]);
      kpiRows.push(["Median first reply", data.summary.medianFirstReplyLabel, "Working time"]);
      kpiRows.push(["Follow-ups overdue", String(data.summary.overdueFollowUps ?? 0), ""]);
    }
    drawSectionTitle("Summary", undefined, kpiRows.length);
    drawSimpleTable(["Metric", "Figure", "Detail"], kpiRows, [175, 85, 247]);

    // Weekly enquiries
    drawSectionTitle(
      "Enquiries each week",
      "Weeks starting Monday (Africa/Nairobi).",
      data.weeklyEnquiries.weeks.length
    );
    drawSimpleTable(
      ["Week starting", "Enquiries", "Period"],
      data.weeklyEnquiries.weeks.map((w) => [
        w.fullLabel,
        String(w.count),
        w.isCurrentWeek && w.daysSoFar ? formatDaysSoFar(w.daysSoFar) : "Full week",
      ]),
      [210, 100, 197]
    );

    // Funnel
    if (data.funnel) {
      drawSectionTitle("How far families get", data.funnel.biggestDropNote ?? undefined, data.funnel.rows.length);
      drawSimpleTable(
        ["Stage", "Reached", "% of enquiries"],
        data.funnel.rows.map((r) => [
          r.label,
          String(r.count),
          r.pctOfEnquiries !== null ? `${r.pctOfEnquiries}%` : "—",
        ]),
        [250, 120, 137]
      );
    }

    // Sources
    drawSectionTitle("Where they come from", "By first source.", data.sources.length);
    drawSimpleTable(
      ["Source", "Enquiries", "Enrolled", "Conversion"],
      data.sources.map((s) => [s.label, s.displayEnquiries, s.displayEnrolled, s.displayConversion]),
      [217, 95, 95, 100]
    );

    // Campaigns (if permitted)
    if (data.campaigns && data.campaigns.length > 0) {
      drawSectionTitle(
        "Campaigns & source labels",
        "Grouped by first source.",
        data.campaigns.length
      );
      drawSimpleTable(
        ["Label", "Source", "Enquiries", "Enrolled", "Conv."],
        data.campaigns.map((c) => [
          c.label,
          c.sourceLabel,
          c.displayEnquiries,
          c.displayEnrolled,
          c.displayConversion,
        ]),
        [187, 110, 70, 70, 70]
      );
    }

    // Places left
    if (data.placesLeft && data.placesLeft.rows.length > 0) {
      drawSectionTitle(
        "Places left",
        "Taken means accepted or enrolled. Held means an offer is out.",
        data.placesLeft.rows.length
      );
      drawSimpleTable(
        [data.placesLeft.level === "grade" ? "Grade" : "Section", "Taken", "Held", "Left"],
        data.placesLeft.rows.map((p) => [
          p.name,
          p.displayTaken,
          p.displayHeld,
          p.places > 0 ? p.displayLeft : "Not set",
        ]),
        [207, 85, 85, 130]
      );
      const notes = data.placesLeft.rows
        .filter((p) => p.untrackedNote)
        .map((p) => `${p.name}: ${p.untrackedNote}`);
      if (notes.length > 0) {
        doc.fillColor("#777777").font("Helvetica").fontSize(8.2).text(notes.join(" · "), 44);
        doc.moveDown(0.5);
      }
    }

    // Lost reasons
    if (data.lostReasons) {
      drawSectionTitle(
        "Why families were lost",
        data.lostReasons.displayTotal,
        data.lostReasons.suppressedTotal ? 1 : data.lostReasons.rows.length
      );
      if (data.lostReasons.suppressedTotal) {
        doc
          .fillColor("#777777")
          .font("Helvetica")
          .fontSize(8.8)
          .text("Reasons are hidden when fewer than 5 enquiries are closed.", 44);
        doc.moveDown(0.7);
      } else if (data.lostReasons.rows.length > 0) {
        drawSimpleTable(
          ["Reason", "Closed"],
          data.lostReasons.rows.map((l) => [l.label, l.displayCount]),
          [380, 127]
        );
      } else {
        doc.fillColor("#777777").font("Helvetica").fontSize(9).text("No lost enquiries.", 44);
        doc.moveDown(0.7);
      }
    }

    // First reply by channel (RPT-05, Admin & HoA only)
    if (data.firstReplyByChannel && !data.isAggregateOnly) {
      drawSectionTitle(
        "First reply by channel",
        "Median working time, replies due, and targets missed.",
        data.firstReplyByChannel.length
      );
      drawSimpleTable(
        ["Channel", "Median first reply", "Replies due", "Missed"],
        data.firstReplyByChannel.map((ch) => [
          ch.label,
          ch.medianFirstReplyLabel,
          String(ch.repliesDue),
          String(ch.targetsMissed),
        ]),
        [207, 130, 85, 85]
      );
    }

    // Officers (never included for Leadership or Marketing)
    if (data.officers && !data.isAggregateOnly) {
      drawSectionTitle(
        "Officers",
        `First reply is the median, in working hours. Overall median: ${data.summary.medianFirstReplyLabel}.`,
        data.officers.length
      );
      drawSimpleTable(
        ["Officer", "Open", "First reply", "Missed", "Overdue"],
        data.officers.map((o) => [
          o.name,
          String(o.openCount),
          o.medianFirstReplyLabel,
          String(o.targetsMissed),
          String(o.overdueCount),
        ]),
        [197, 65, 110, 65, 70]
      );
    }

    if (data.hasSuppressedCells) {
      if (doc.y > 730) doc.addPage();
      doc
        .fillColor("#777777")
        .font("Helvetica")
        .fontSize(8)
        .text(`Privacy note: ${PRIVACY_NOTE}`, 44, doc.y, { width: 507 });
    }

    // Draw "Page X of Y" on ONLY the real pages, with margins.bottom=0 + lineBreak:false so NO blank pages are ever added!
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .fillColor("#777777")
        .font("Helvetica")
        .fontSize(8)
        .text(
          `Moi Educational Centre · PREMIUM EDUCATIONAL INSTITUTION CRM · Page ${i + 1} of ${range.count}`,
          44,
          810,
          { width: 507, align: "center", lineBreak: false }
        );
      doc.page.margins.bottom = prevBottom;
    }

    doc.end();
  });
}

export async function exportDashboardReport(
  actor: SessionUser,
  params: { format: "pdf" | "xlsx"; intakeId?: string; sectionId?: string; now?: Date }
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const canExport =
    hasCapability(actor.role, "report.export_detailed") ||
    hasCapability(actor.role, "report.export_aggregate");
  if (!canExport) {
    throw new ForbiddenError("You do not have permission to export reports.");
  }

  const now = params.now ?? new Date();
  const data = await getDashboardData(actor, {
    intakeId: params.intakeId,
    sectionId: params.sectionId,
    now,
  });

  // Always use Africa/Nairobi date in export filename (Item 6)
  const nairobiDateTag = getNairobiParts(now).ymd;
  const buffer =
    params.format === "xlsx"
      ? await generateDashboardExcel(data)
      : await generateDashboardPdf(data);

  const contentType =
    params.format === "xlsx"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "application/pdf";
  const filename = `mec-one-dashboard-${nairobiDateTag}.${params.format}`;

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "report.export",
    entityType: "dashboard_report",
    afterJson: {
      format: params.format,
      intakeId: data.selectedIntakeId,
      sectionId: data.selectedSectionId,
      scope: data.isAggregateOnly ? "aggregate" : "detailed",
      filename,
    },
  });

  return { buffer, contentType, filename };
}
