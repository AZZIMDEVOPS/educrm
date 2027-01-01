import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: [
    "altcha-lib",
    "pdfkit",
    "exceljs",
    "nodemailer",
    "imapflow",
    "mailparser",
  ],
  outputFileTracingIncludes: {
    "/api/referral-codes/import": ["./node_modules/exceljs/**/*"],
    "/api/referral-codes/export": ["./node_modules/exceljs/**/*"],
    "/api/budget/export": ["./node_modules/exceljs/**/*"],
    "/api/enrolment/export": ["./node_modules/exceljs/**/*"],
    "/api/interviews/export": ["./node_modules/exceljs/**/*"],
    "/api/interview-tracker/export": ["./node_modules/exceljs/**/*"],
    "/api/data-requests/[id]/export": [
      "./node_modules/pdfkit/**/*",
      "./public/brand/mec-logo-256.png",
    ],
    "/api/dashboard/export": [
      "./node_modules/pdfkit/**/*",
      "./node_modules/exceljs/**/*",
      "./public/brand/mec-logo-256.png",
    ],
  },
  headers: async () => [
    {
      source: "/brand/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=31536000, immutable",
        },
      ],
    },
    {
      source: "/(.*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    },
    {
      source: "/stop/:path*",
      headers: [
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    },
    {
      source: "/api/public/stop/:path*",
      headers: [
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    },
    ...["/apply/:path*", "/api/public/apply/:path*"].map((source) => ({
      source,
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "no-store, private" },
      ],
    })),
    {
      source: "/apply/:token",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    },
  ],
};

export default nextConfig;
