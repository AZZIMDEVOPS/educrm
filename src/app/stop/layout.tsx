import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Stop Admissions Emails — Moi Educational Centre",
  robots: {
    index: false,
    follow: false,
  },
  referrer: "no-referrer",
};

export default function StopLayout({ children }: { children: ReactNode }) {
  return children;
}
