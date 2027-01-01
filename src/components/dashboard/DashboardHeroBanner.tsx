import React from "react";

export type DashboardHeroRole =
  | "super_admin"
  | "leadership"
  | "head_of_admissions"
  | "marketing"
  | "admissions_officer"
  | "hr_officer"
  | "front_office";

export const DASHBOARD_HERO_BACKGROUNDS: Record<
  DashboardHeroRole,
  { src: string; objectPosition: string }
> = {
  super_admin: {
    src: "/images/dashboards/super-admin-bg.jpg",
    objectPosition: "center 28%",
  },
  leadership: {
    src: "/images/dashboards/coo-bg.jpg",
    objectPosition: "center 28%",
  },
  head_of_admissions: {
    src: "/images/dashboards/admin-bg.jpg",
    objectPosition: "center 28%",
  },
  marketing: {
    src: "/images/dashboards/comms-bg.jpg",
    objectPosition: "center 30%",
  },
  admissions_officer: {
    src: "/images/dashboards/admissions-bg.jpg",
    objectPosition: "center 32%",
  },
  hr_officer: {
    src: "/images/dashboards/hr-bg.jpg",
    objectPosition: "center 28%",
  },
  front_office: {
    src: "/images/dashboards/admissions-bg.jpg",
    objectPosition: "center 32%",
  },
};

export function DashboardHeroBanner({
  role,
  children,
  className = "",
}: {
  role: DashboardHeroRole;
  children: React.ReactNode;
  className?: string;
}) {
  const bg =
    DASHBOARD_HERO_BACKGROUNDS[role] ?? DASHBOARD_HERO_BACKGROUNDS.marketing;

  return (
    <header
      className={`relative rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 sm:p-7 shadow-[var(--mec-shadow-xs)] ${className}`}
    >
      {/* Clipped blurred classroom background + frosted MEC scrim (keeps outer dropdowns unclipped) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={bg.src}
          alt=""
          loading="eager"
          decoding="async"
          className="h-full w-full object-cover scale-105 blur-[2px] opacity-90 select-none"
          style={{ objectPosition: bg.objectPosition }}
        />
        <div
          className="absolute inset-0"
          style={{ background: "var(--mec-hero-scrim)" }}
        />
      </div>

      {/* Crisp foreground content */}
      <div className="relative z-10">{children}</div>
    </header>
  );
}
