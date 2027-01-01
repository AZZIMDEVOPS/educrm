import { formatDateTimeNairobi } from "@/lib/format";
import { escapeHtml } from "./template-service";
import type { DigestFigures } from "./weekly-digest-service";

/** "21 to 27 December 2026", "28 December 2026 to 3 January 2027" */
function formatPeriod(start: string, end: string): string {
  const format = (ymd: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", ...options }).format(
      new Date(`${ymd}T00:00:00Z`)
    );
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  const from = format(start, {
    ...(sameMonth ? {} : { month: "long" }),
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${from} to ${format(end, { month: "long", year: "numeric" })}`;
}

type Row = [label: string, value: string];

/** One page, as HTML and plain text. It holds totals only: no family, child or staff names. */
export function renderWeeklyDigest(
  f: DigestFigures,
  baseUrl: string
): { subject: string; text: string; html: string } {
  const period = formatPeriod(f.lastWeekStart, f.lastWeekEnd);
  const calculated = formatDateTimeNairobi(f.calculatedAt);
  const dashboardUrl = `${baseUrl}/dashboard`;

  const sections: Array<{ title: string; rows: Row[] }> = [
    {
      title: "How far families get",
      rows: f.funnel.map((r) => [
        r.label,
        r.pctOfEnquiries === null ? String(r.count) : `${r.count} (${r.pctOfEnquiries}%)`,
      ]),
    },
    {
      title: "First replies and follow-ups",
      rows: [
        ["Answered within target", f.answeredWithinTarget],
        ["Reply targets missed", f.targetsMissed],
        ["Median first reply (working time)", f.medianFirstReply],
        ["Follow-ups overdue now", String(f.overdueFollowUps)],
      ],
    },
    {
      title: "Offers waiting for an answer",
      rows: [
        ["Offers out now", f.offersOutstanding],
        ["Of these, ending by Sunday", f.offersEndingThisWeek],
      ],
    },
    { title: "Places left", rows: f.places.map((p): Row => [p.name, p.left]) },
  ].filter((s) => s.rows.length > 0) as Array<{ title: string; rows: Row[] }>;

  const lastWeekNote = `${
    f.enquiriesLastWeek === 1 ? "new enquiry" : "new enquiries"
  } last week (${f.enquiriesWeekBefore} the week before). ${f.enquiriesTotal} in total for ${f.intakeName}.`;

  const notes = [
    ...(f.noIntakeCount > 0
      ? [
          `${f.noIntakeCount} ${
            f.noIntakeCount === 1 ? "enquiry has" : "enquiries have"
          } no intake chosen yet and ${f.noIntakeCount === 1 ? "is" : "are"} not counted here.`,
        ]
      : []),
    "Apart from last week's enquiries, figures cover the whole intake so far.",
    ...(f.hasHiddenCounts ? ["Some small counts are hidden to protect families."] : []),
    `Calculated on ${calculated}, Nairobi time. The Dashboard may have changed since then.`,
  ];
  const footer = "Sent automatically each Monday to Leadership and the Head of Admissions. Please do not reply to this email.";

  const text = [
    `Admissions digest, ${period}`,
    f.intakeName,
    "",
    `${f.enquiriesLastWeek} ${lastWeekNote}`,
    ...sections.flatMap((s) => ["", s.title, ...s.rows.map(([l, v]) => `- ${l}: ${v}`)]),
    "",
    ...notes,
    "",
    `Open the Dashboard: ${dashboardUrl}`,
    "",
    footer,
  ].join("\n");

  const cell = "padding:7px 0;border-bottom:1px solid #E8E8ED;font-size:14px;line-height:20px;";
  const sectionHtml = sections
    .map(
      (s) => `
      <h2 style="margin:22px 0 4px;font-size:15px;line-height:22px;font-weight:600;color:#1D1D1F;">${escapeHtml(s.title)}</h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        ${s.rows
          .map(
            ([l, v]) =>
              `<tr><td style="${cell}color:#777777;">${escapeHtml(l)}</td><td align="right" style="${cell}color:#1D1D1F;font-weight:600;padding-left:12px;white-space:nowrap;">${escapeHtml(v)}</td></tr>`
          )
          .join("")}
      </table>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:16px;background:#F5F5F7;font-family:Poppins,Arial,sans-serif;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E8E8ED;border-radius:12px;overflow:hidden;">
    <div style="background:#7720E9;padding:16px 24px;color:#FFFFFF;">
      <div style="font-size:16px;line-height:24px;font-weight:600;">Admissions digest</div>
      <div style="font-size:13px;line-height:20px;">${escapeHtml(period)}</div>
    </div>
    <div style="padding:20px 24px 24px;">
      <div style="font-size:34px;line-height:42px;font-weight:600;color:#7720E9;">${f.enquiriesLastWeek}</div>
      <div style="font-size:14px;line-height:22px;color:#1D1D1F;">${escapeHtml(lastWeekNote)}</div>${sectionHtml}
      <p style="margin:24px 0 0;"><a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;background:#7720E9;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:500;padding:11px 18px;border-radius:8px;">Open the Dashboard</a></p>
    </div>
    <div style="padding:14px 24px;background:#FAFAFC;border-top:1px solid #E8E8ED;font-size:12px;line-height:18px;color:#777777;">
      ${[...notes, footer].map((n) => `<p style="margin:0 0 6px;">${escapeHtml(n)}</p>`).join("")}
    </div>
  </div>
</body>
</html>`;

  return { subject: `Admissions digest: ${period}`, text, html };
}
