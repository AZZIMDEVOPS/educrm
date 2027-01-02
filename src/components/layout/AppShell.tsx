"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart2,
  BarChart3,
  Bell,
  BookOpen,
  Briefcase,
  CalendarCheck,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Columns3,
  Footprints,
  Globe,
  GraduationCap,
  Inbox,
  KeyRound,
  LogOut,
  Mail,
  Megaphone,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PhoneCall,
  Plus,
  QrCode,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Signpost,
  Sparkles,
  Sun,
  Tv,
  UserCheck,
  UserSearch,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { guideHrefFor } from "@/content/guide";
import { formatDateTimeNairobi } from "@/lib/format";
import { useTheme } from "@/components/ui/ThemeProvider";
import type { NavItem } from "@/server/auth/rbac";

export interface ShellAlertItem {
  id: string;
  kind: string;
  message: string;
  familyId: string | null;
  createdAt: string;
}

const ICONS: Record<NavItem["key"], React.ComponentType<{ className?: string }>> = {
  "my-day": CalendarCheck,
  "sm-leads": Share2,
  "website-leads": Globe,
  "leads-activations": Megaphone,
  "leads-billboards": Signpost,
  "leads-qr-promos": QrCode,
  "leads-walk-ins": Footprints,
  "leads-calls": PhoneCall,
  "leads-influencers": Sparkles,
  "leads-mass-media": Tv,
  pipeline: Columns3,
  families: Users,
  visits: CalendarDays,
  "new-enquiry": Plus,
  applications: ClipboardList,
  interviews: ClipboardCheck,
  enrolment: GraduationCap,
  budget: Wallet,
  hr: UserCheck,
  "hr-recruitment": BarChart3,
  "hr-staff-applications": Briefcase,
  "hr-talent-pool": UserSearch,
  "emails-to-sort": Inbox,
  "bulk-email": Mail,
  dashboard: BarChart2,
  "qr-codes": QrCode,
  "data-requests": ShieldCheck,
  settings: Settings,
};

interface NavGroupDef {
  id: string;
  label: string;
  keys: ReadonlyArray<NavItem["key"]>;
}

const NAV_GROUPS: readonly NavGroupDef[] = [
  { id: "overview", label: "Overview", keys: ["my-day", "dashboard", "enrolment", "budget"] },
  {
    id: "leads",
    label: "Lead Capture",
    keys: [
      "sm-leads",
      "website-leads",
      "leads-activations",
      "leads-billboards",
      "leads-qr-promos",
      "leads-walk-ins",
      "leads-calls",
      "leads-influencers",
      "leads-mass-media",
    ],
  },
  {
    id: "admissions",
    label: "Admissions",
    keys: ["pipeline", "families", "visits", "new-enquiry", "applications", "interviews"],
  },
  {
    id: "hr",
    label: "Human Resources",
    keys: ["hr", "hr-recruitment", "hr-staff-applications", "hr-talent-pool"],
  },
  {
    id: "outreach",
    label: "Communications",
    keys: ["emails-to-sort", "bulk-email", "qr-codes"],
  },
  { id: "governance", label: "Governance", keys: ["data-requests", "settings"] },
];

const ROUTE_LABELS: Record<string, { group?: string; title: string }> = {
  "/dashboard": { group: "Overview", title: "Dashboard" },
  "/my-day": { group: "Overview", title: "My day" },
  "/sm-leads": { group: "Lead Capture", title: "SM Leads" },
  "/website-leads": { group: "Lead Capture", title: "Website Leads" },
  "/leads/activations": { group: "Lead Capture", title: "Activations" },
  "/leads/billboards": { group: "Lead Capture", title: "Billboards" },
  "/leads/qr-promos": { group: "Lead Capture", title: "QR Codes & Promos" },
  "/leads/walk-ins": { group: "Lead Capture", title: "Walk-Ins" },
  "/leads/calls": { group: "Lead Capture", title: "Admissions Calls" },
  "/leads/influencers": { group: "Lead Capture", title: "Influencers" },
  "/leads/mass-media": { group: "Lead Capture", title: "Mass Media" },
  "/hr": { group: "Human Resources", title: "HR Dashboard" },
  "/hr/recruitment": { group: "Human Resources", title: "Recruitment Overview" },
  "/hr/staff-applications": { group: "Human Resources", title: "Staff Applications" },
  "/hr/talent-pool": { group: "Human Resources", title: "Talent Pool" },
  "/pipeline": { group: "Admissions", title: "Pipeline" },
  "/families": { group: "Admissions", title: "Families" },
  "/visits": { group: "Admissions", title: "Visits" },
  "/new-enquiry": { group: "Admissions", title: "Inquiries" },
  "/applications": { group: "Admissions", title: "Applications" },
  "/interviews": { group: "Admissions", title: "Interviews" },
  "/enrolment": { group: "Overview", title: "School Enrolment" },
  "/budget": { group: "Overview", title: "Budget" },
  "/emails-to-sort": { group: "Communications", title: "Emails to sort" },
  "/bulk-email": { group: "Communications", title: "Bulk email" },
  "/qr-codes": { group: "Communications", title: "QR codes" },
  "/referral-codes": { group: "Communications", title: "Referral codes" },
  "/data-requests": { group: "Governance", title: "Data requests" },
  "/settings": { group: "Governance", title: "Settings" },
  "/account": { group: "Profile", title: "Account & password" },
  "/guide": { group: "Support", title: "Guide" },
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "M";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getBreadcrumbs(pathname: string): Array<{ label: string; href?: string }> {
  if (pathname.startsWith("/families/") && pathname.includes("/application-form/")) {
    const familyId = pathname.split("/")[2];
    return [
      { label: "Admissions" },
      { label: "Families", href: "/families" },
      { label: "Family record", href: `/families/${familyId}` },
      { label: "Application form" },
    ];
  }
  if (pathname.startsWith("/families/")) {
    return [
      { label: "Admissions" },
      { label: "Families", href: "/families" },
      { label: "Family record" },
    ];
  }
  if (pathname.startsWith("/data-requests/")) {
    return [
      { label: "Governance" },
      { label: "Data requests", href: "/data-requests" },
      { label: "Request details" },
    ];
  }
  const exact = ROUTE_LABELS[pathname];
  if (exact) {
    return exact.group
      ? [{ label: exact.group }, { label: exact.title }]
      : [{ label: exact.title }];
  }
  return [{ label: "Workspace" }];
}

interface AppShellProps {
  userName: string;
  userEmail: string;
  roleLabel: string;
  homeHref: string;
  navItems: NavItem[];
  canSearchFamilies: boolean;
  canCreateEnquiry: boolean;
  canSeeAlerts: boolean;
  initialAlerts: ShellAlertItem[];
  initialAlertsCount: number;
  children: React.ReactNode;
}

export function AppShell({
  userName,
  userEmail,
  roleLabel,
  homeHref,
  navItems,
  canSearchFamilies,
  canCreateEnquiry,
  canSeeAlerts,
  initialAlerts,
  initialAlertsCount,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();

  const [signingOut, setSigningOut] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [globalQuery, setGlobalQuery] = useState("");

  // Popovers
  const [profileOpen, setProfileOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alerts, setAlerts] = useState<ShellAlertItem[]>(initialAlerts);
  const [alertsCount, setAlertsCount] = useState<number>(initialAlertsCount);
  const [ackingId, setAckingId] = useState<string | null>(null);

  const profileRef = useRef<HTMLDivElement>(null);
  const alertsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setAlerts(initialAlerts);
    setAlertsCount(initialAlertsCount);
  }, [initialAlerts, initialAlertsCount]);

  useEffect(() => {
    setMobileDrawerOpen(false);
    setProfileOpen(false);
    setAlertsOpen(false);
  }, [pathname]);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
      if (alertsRef.current && !alertsRef.current.contains(target)) {
        setAlertsOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setProfileOpen(false);
        setAlertsOpen(false);
        setMobileDrawerOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, []);

  const groupedNav = useMemo(() => {
    const byKey = new Map(navItems.map((item) => [item.key, item]));
    const assigned = new Set<NavItem["key"]>();
    const groups = NAV_GROUPS.map((group) => {
      const items = group.keys
        .map((k) => byKey.get(k))
        .filter((i): i is NavItem => Boolean(i));
      items.forEach((i) => assigned.add(i.key));
      return { ...group, items };
    }).filter((g) => g.items.length > 0);

    const extra = navItems.filter((i) => !assigned.has(i.key));
    if (extra.length > 0) {
      groups.push({ id: "more", label: "More", keys: [], items: extra });
    }
    return groups;
  }, [navItems]);

  const mobileBottomItems = useMemo(() => {
    const preferred = navItems.filter(
      (item) =>
        item.key !== "settings" &&
        item.key !== "bulk-email" &&
        item.key !== "qr-codes" &&
        item.key !== "data-requests"
    );
    return (preferred.length > 0 ? preferred : navItems).slice(0, 5);
  }, [navItems]);

  const breadcrumbs = useMemo(() => getBreadcrumbs(pathname), [pathname]);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  }

  function handleGlobalSearch(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = globalQuery.trim();
    router.push(trimmed ? `/families?q=${encodeURIComponent(trimmed)}` : "/families");
  }

  async function handleAckAlert(id: string) {
    setAckingId(id);
    try {
      const res = await fetch(`/api/my-day/alerts/${id}/ack`, { method: "POST" });
      if (res.ok) {
        setAlerts((prev) => prev.filter((a) => a.id !== id));
        setAlertsCount((prev) => Math.max(0, prev - 1));
      }
    } finally {
      setAckingId(null);
    }
  }

  function renderNavGroups(compact: boolean) {
    return (
      <nav aria-label="Main navigation" className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-4">
        {groupedNav.map((group) => {
          const isClosed = !compact && Boolean(collapsedGroups[group.id]);
          return (
            <div key={group.id}>
              {!compact && groupedNav.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({
                      ...prev,
                      [group.id]: !prev[group.id],
                    }))
                  }
                  className="w-full flex items-center justify-between px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--mec-muted)] hover:text-[var(--mec-ink)] bg-transparent border-0 cursor-pointer"
                >
                  <span>{group.label}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-150 ${
                      isClosed ? "-rotate-90" : ""
                    }`}
                    aria-hidden="true"
                  />
                </button>
              )}

              {!isClosed && (
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => {
                    const Icon = ICONS[item.key];
                    const isActive =
                      pathname === item.href || pathname.startsWith(`${item.href}/`);
                    return (
                      <Link
                        key={item.key}
                        href={item.href}
                        title={compact ? item.label : undefined}
                        aria-current={isActive ? "page" : undefined}
                        className={`group flex items-center ${
                          compact ? "justify-center px-0" : "gap-3 px-3"
                        } min-h-[40px] rounded-[10px] text-[13.5px] font-medium no-underline transition-all duration-150 ${
                          isActive
                            ? "bg-[#2457C5] text-white hover:text-white shadow-[0_2px_10px_rgba(36,87,197,0.28)]"
                            : "text-[var(--mec-ink)] hover:bg-[var(--mec-purple-tint)] hover:text-[#2457C5]"
                        }`}
                      >
                        <Icon
                          className={`w-[18px] h-[18px] shrink-0 transition-colors ${
                            isActive
                              ? "text-white"
                              : "text-[var(--mec-muted)] group-hover:text-[#2457C5]"
                          }`}
                          aria-hidden="true"
                        />
                        {!compact && <span className="truncate">{item.label}</span>}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    );
  }

  return (
    <div className="min-h-screen flex bg-[var(--mec-page)] text-[var(--mec-ink)]">
      {/* Desktop Sidebar (macOS / Apple Business inspired) */}
      <aside
        className={`hidden lg:flex lg:sticky lg:top-0 lg:h-dvh shrink-0 flex-col bg-[var(--mec-surface)] border-r border-[var(--mec-line)] transition-[width] duration-200 ease-out ${
          sidebarCollapsed ? "lg:w-[76px]" : "lg:w-[258px]"
        }`}
      >
        {/* Brand header */}
        <div
          className={`shrink-0 h-[64px] px-3.5 flex items-center border-b border-[var(--mec-line)] ${
            sidebarCollapsed ? "justify-center" : "justify-between gap-2"
          }`}
        >
          <Link
            href={homeHref}
            className="flex items-center gap-2 min-w-0 no-underline text-[var(--mec-ink)] hover:text-[var(--mec-ink)]"
          >
            {sidebarCollapsed ? (
              <span className="text-[13px] font-bold tracking-[0.04em] text-[#2457C5]">
                CRM
              </span>
            ) : (
              <div className="min-w-0">
                <div className="text-[12px] font-bold leading-[15px] tracking-[0.02em] text-[var(--mec-ink)]">
                  PREMIUM EDUCATIONAL INSTITUTION CRM
                </div>
              </div>
            )}
          </Link>

          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="inline-flex items-center justify-center w-8 h-8 rounded-[8px] bg-transparent border-0 text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)] cursor-pointer shrink-0 transition-colors"
            >
              <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {sidebarCollapsed && (
          <div className="px-3 pt-2.5 flex justify-center">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] bg-transparent border-0 text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)] cursor-pointer transition-colors"
            >
              <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {renderNavGroups(sidebarCollapsed)}

        {/* Sidebar footer */}
        <div className="shrink-0 p-3 border-t border-[var(--mec-line)] flex flex-col gap-1">
          <Link
            href={guideHrefFor(pathname)}
            title={sidebarCollapsed ? "Guide" : undefined}
            aria-current={pathname === "/guide" ? "page" : undefined}
            className={`flex items-center ${
              sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"
            } min-h-[38px] rounded-[10px] text-[13px] font-medium no-underline transition-colors ${
              pathname === "/guide"
                ? "bg-[var(--mec-purple-tint)] text-[#2457C5]"
                : "text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span>Guide</span>}
          </Link>
          <Link
            href="/account"
            title={sidebarCollapsed ? "Account & password" : undefined}
            aria-current={pathname === "/account" ? "page" : undefined}
            className={`flex items-center ${
              sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"
            } min-h-[38px] rounded-[10px] text-[13px] font-medium no-underline transition-colors ${
              pathname === "/account"
                ? "bg-[var(--mec-purple-tint)] text-[#2457C5]"
                : "text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span>Account &amp; password</span>}
          </Link>
        </div>
      </aside>

      {/* Mobile & Tablet Slide-over Navigation Drawer */}
      {mobileDrawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[#1D1D1F]/40 backdrop-blur-[4px]"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[284px] max-w-[85vw] h-full bg-[var(--mec-surface)] border-r border-[var(--mec-line)] flex flex-col shadow-[var(--mec-shadow-lg)]">
            <div className="shrink-0 h-[64px] px-4 flex items-center justify-between gap-2 border-b border-[var(--mec-line)]">
              <Link
                href={homeHref}
                className="flex items-center gap-2 min-w-0 no-underline text-[var(--mec-ink)]"
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-bold leading-[15px] tracking-[0.02em] text-[var(--mec-ink)]">
                    PREMIUM EDUCATIONAL INSTITUTION CRM
                  </div>
                </div>
              </Link>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-[var(--mec-page)] text-[var(--mec-muted)] border-0 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {renderNavGroups(false)}

            <div className="shrink-0 p-3 border-t border-[var(--mec-line)] flex flex-col gap-1">
              <Link
                href={guideHrefFor(pathname)}
                className="flex items-center gap-3 min-h-[38px] px-3 rounded-[10px] text-[13px] font-medium text-[var(--mec-muted)] no-underline hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
              >
                <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Guide</span>
              </Link>
              <Link
                href="/account"
                className="flex items-center gap-3 min-h-[38px] px-3 rounded-[10px] text-[13px] font-medium text-[var(--mec-muted)] no-underline hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
              >
                <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Account &amp; password</span>
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={signingOut}
                className="flex items-center gap-3 min-h-[38px] px-3 rounded-[10px] text-[13px] font-medium text-[var(--mec-overdue-fg)] bg-transparent border-0 hover:bg-[var(--mec-overdue-bg)] cursor-pointer text-left"
              >
                <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{signingOut ? "Signing out..." : "Sign out"}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Content Column */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Frosted Top Navigation Bar */}
        <header className="sticky top-0 z-30 h-[64px] bg-[var(--mec-surface)]/85 backdrop-blur-xl border-b border-[var(--mec-line)] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3">
          {/* Left: Mobile menu + Logo (mobile) + Breadcrumbs */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-[var(--mec-ink)] hover:bg-[var(--mec-page)] cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" aria-hidden="true" />
            </button>

            <Link
              href={homeHref}
              className="lg:hidden flex items-center gap-2 shrink-0 no-underline text-[12px] font-bold tracking-[0.02em] text-[var(--mec-ink)] uppercase"
            >
              PREMIUM CRM
            </Link>

            <nav
              aria-label="Breadcrumb"
              className="hidden sm:flex items-center gap-1.5 text-[13px] min-w-0"
            >
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <React.Fragment key={`${crumb.label}-${idx}`}>
                    {idx > 0 && (
                      <ChevronRight
                        className="w-3.5 h-3.5 text-[var(--mec-muted)] opacity-60 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    {crumb.href && !isLast ? (
                      <Link
                        href={crumb.href}
                        className="text-[var(--mec-muted)] hover:text-[#2457C5] no-underline truncate"
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span
                        className={`truncate ${
                          isLast
                            ? "font-semibold text-[var(--mec-ink)]"
                            : "text-[var(--mec-muted)]"
                        }`}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </nav>
          </div>

          {/* Right: Global Search + Quick Action + Notifications + Theme + Profile */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {canSearchFamilies && (
              <form
                onSubmit={handleGlobalSearch}
                className="hidden md:flex items-center relative w-[220px] xl:w-[280px]"
              >
                <Search
                  className="w-4 h-4 text-[var(--mec-muted)] absolute left-3 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={globalQuery}
                  onChange={(e) => setGlobalQuery(e.target.value)}
                  placeholder="Search families, phone, ref..."
                  aria-label="Search families"
                  className="w-full h-[38px] pl-9 pr-3 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-page)] text-[13px] text-[var(--mec-ink)] placeholder:text-[var(--mec-muted)] hover:border-[var(--mec-line-strong)] focus:bg-[var(--mec-surface)] focus:border-[#2457C5] transition-all"
                />
              </form>
            )}

            {canCreateEnquiry && pathname !== "/new-enquiry" && (
              <Link
                href="/new-enquiry?mode=new"
                className="hidden sm:inline-flex items-center gap-1.5 h-[38px] px-3.5 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white shadow-[0_1px_2px_rgba(36,87,197,0.22)] transition-colors whitespace-nowrap"
              >
                <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>New enquiry</span>
              </Link>
            )}

            {/* Notifications popover (real in_app_alerts) */}
            {canSeeAlerts && (
              <div className="relative" ref={alertsRef}>
                <button
                  type="button"
                  onClick={() => {
                    setAlertsOpen((p) => !p);
                    setProfileOpen(false);
                  }}
                  aria-label={`Notifications${alertsCount > 0 ? `, ${alertsCount} unread` : ""}`}
                  aria-expanded={alertsOpen}
                  className="relative inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-[var(--mec-ink)] hover:bg-[var(--mec-page)] cursor-pointer transition-colors"
                >
                  <Bell className="w-4 h-4" aria-hidden="true" />
                  {alertsCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#2457C5] text-white text-[10px] font-semibold flex items-center justify-center leading-none">
                      {alertsCount > 99 ? "99+" : alertsCount}
                    </span>
                  )}
                </button>

                {alertsOpen && (
                  <div className="mec-modal-enter absolute right-0 mt-2 z-40 w-[340px] max-w-[calc(100vw-2rem)] rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] shadow-[var(--mec-shadow-lg)] overflow-hidden">
                    <div className="px-4 py-3 border-b border-[var(--mec-line)] flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-[var(--mec-ink)]">
                        Notifications
                      </span>
                      <span className="text-[11px] font-medium text-[var(--mec-muted)]">
                        {alertsCount} active
                      </span>
                    </div>
                    {alerts.length === 0 ? (
                      <div className="px-4 py-6 text-center text-[13px] text-[var(--mec-muted)]">
                        You&apos;re all caught up.
                      </div>
                    ) : (
                      <ul className="m-0 p-0 list-none max-h-[320px] overflow-y-auto divide-y divide-[var(--mec-line)]">
                        {alerts.map((a) => {
                          const targetHref = a.familyId
                            ? `/families/${a.familyId}`
                            : a.kind === "hr_talent_pool"
                              ? "/hr/talent-pool"
                              : a.kind === "hr_staff_application"
                                ? "/hr/staff-applications"
                                : a.kind === "website_lead"
                                  ? "/website-leads"
                                  : a.kind === "security_alert"
                                    ? "/account"
                                    : null;
                          return (
                            <li key={a.id} className="px-4 py-3 flex items-start justify-between gap-2.5">
                              <div className="min-w-0 flex-1">
                                <p className="m-0 text-[12.5px] leading-[18px] text-[var(--mec-ink)]">
                                  {targetHref ? (
                                    <Link
                                      href={targetHref}
                                      onClick={() => setAlertsOpen(false)}
                                      className="text-[var(--mec-ink)] hover:text-[#2457C5] no-underline"
                                    >
                                      {a.message}
                                    </Link>
                                  ) : (
                                    a.message
                                  )}
                                </p>
                                <div className="mt-1 text-[11px] text-[var(--mec-muted)]">
                                  {formatDateTimeNairobi(a.createdAt)}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={ackingId === a.id}
                                onClick={() => void handleAckAlert(a.id)}
                                title="Mark as read"
                                aria-label="Mark notification as read"
                                className="inline-flex items-center justify-center w-7 h-7 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] text-[var(--mec-muted)] hover:text-[#2457C5] hover:border-[#2457C5]/40 cursor-pointer shrink-0 disabled:opacity-50"
                              >
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <div className="px-4 py-2.5 border-t border-[var(--mec-line)] bg-[var(--mec-surface-subtle)]">
                      <Link
                        href={homeHref}
                        onClick={() => setAlertsOpen(false)}
                        className="text-[12px] font-medium text-[#2457C5] hover:underline no-underline"
                      >
                        Open dashboard
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Theme toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Light mode" : "Dark mode"}
              className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-[var(--mec-ink)] hover:bg-[var(--mec-page)] cursor-pointer transition-colors"
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            {/* User profile menu */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((p) => !p);
                  setAlertsOpen(false);
                }}
                aria-haspopup="menu"
                aria-expanded={profileOpen}
                className="inline-flex items-center gap-2 h-[38px] pl-1.5 pr-2.5 rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)] hover:bg-[var(--mec-page)] cursor-pointer transition-colors"
              >
                <span className="w-7 h-7 rounded-full bg-[var(--mec-purple-tint)] text-[#2457C5] text-[11px] font-semibold flex items-center justify-center shrink-0">
                  {getInitials(userName)}
                </span>
                <span className="hidden md:flex flex-col text-left leading-tight max-w-[140px]">
                  <span className="text-[12px] font-semibold text-[var(--mec-ink)] truncate">
                    {userName}
                  </span>
                  <span className="text-[10.5px] text-[var(--mec-muted)] truncate">
                    {roleLabel}
                  </span>
                </span>
                <ChevronDown
                  className="w-3.5 h-3.5 text-[var(--mec-muted)] shrink-0"
                  aria-hidden="true"
                />
              </button>

              {profileOpen && (
                <div
                  role="menu"
                  className="mec-modal-enter absolute right-0 mt-2 z-40 w-[250px] rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-lg)]"
                >
                  <div className="px-3 py-2.5 border-b border-[var(--mec-line)] mb-1">
                    <div className="text-[13px] font-semibold text-[var(--mec-ink)] truncate">
                      {userName}
                    </div>
                    <div className="text-[11.5px] text-[var(--mec-muted)] truncate">
                      {userEmail}
                    </div>
                    <span className="inline-block mt-1.5 rounded-full bg-[var(--mec-purple-tint)] px-2 py-0.5 text-[10.5px] font-semibold text-[#2457C5]">
                      {roleLabel}
                    </span>
                  </div>

                  <Link
                    href="/account"
                    role="menuitem"
                    className="flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] font-medium text-[var(--mec-ink)] no-underline hover:bg-[var(--mec-page)]"
                  >
                    <KeyRound className="w-4 h-4 text-[var(--mec-muted)]" aria-hidden="true" />
                    Account &amp; password
                  </Link>
                  <Link
                    href={guideHrefFor(pathname)}
                    role="menuitem"
                    className="flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] font-medium text-[var(--mec-ink)] no-underline hover:bg-[var(--mec-page)]"
                  >
                    <BookOpen className="w-4 h-4 text-[var(--mec-muted)]" aria-hidden="true" />
                    System guide
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={toggleTheme}
                    className="w-full flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] font-medium text-[var(--mec-ink)] bg-transparent border-0 hover:bg-[var(--mec-page)] cursor-pointer text-left"
                  >
                    {theme === "dark" ? (
                      <Sun className="w-4 h-4 text-[var(--mec-muted)]" aria-hidden="true" />
                    ) : (
                      <Moon className="w-4 h-4 text-[var(--mec-muted)]" aria-hidden="true" />
                    )}
                    {theme === "dark" ? "Light appearance" : "Dark appearance"}
                  </button>

                  <div className="my-1 border-t border-[var(--mec-line)]" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleSignOut}
                    disabled={signingOut}
                    className="w-full flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] font-medium text-[var(--mec-overdue-fg)] bg-transparent border-0 hover:bg-[var(--mec-overdue-bg)] cursor-pointer text-left disabled:opacity-60"
                  >
                    <LogOut className="w-4 h-4" aria-hidden="true" />
                    {signingOut ? "Signing out..." : "Sign out"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="flex-1 min-w-0 px-4 py-6 pb-24 sm:px-6 lg:px-8 lg:py-8 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[var(--mec-surface)]/92 backdrop-blur-xl border-t border-[var(--mec-line)] flex items-stretch justify-around px-1 pb-[env(safe-area-inset-bottom)]"
      >
        {mobileBottomItems.map((item) => {
          const Icon = ICONS[item.key];
          const isActive =
            pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.key}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={`flex-1 flex flex-col items-center justify-center gap-1 min-h-[58px] text-[11px] font-medium no-underline transition-colors ${
                isActive
                  ? "text-[#2457C5] hover:text-[#2457C5]"
                  : "text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
              }`}
            >
              <Icon className="w-[19px] h-[19px]" aria-hidden="true" />
              <span className="truncate max-w-[68px]">
                {item.key === "new-enquiry"
                  ? "Enquiry"
                  : item.key === "emails-to-sort"
                    ? "Emails"
                    : item.key === "hr"
                      ? "HR"
                      : item.label}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
