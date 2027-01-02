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
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        {
          key: "Content-Security-Policy",
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' https://vercel.live",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' data: https://fonts.gstatic.com",
            "img-src 'self' data: blob: https:",
            "connect-src 'self' https:",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
          ].join("; "),
        },
      ],
    },
    {
      source: "/api/:path*",
      headers: [
        { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, private" },
        { key: "Pragma", value: "no-cache" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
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
