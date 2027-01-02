import React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Info,
  Loader2,
  X,
} from "lucide-react";

/**
 * MEC Apple-Inspired Design System Primitives
 * Strictly complies with MEC Blue Brand Identity:
 * - MEC Blue: #2457C5 (dominant accent) & Deep Blue: #163A85
 * - White: #FFFFFF | Soft Grey: #F5F5F7 | Ink: #1D1D1F | Secondary: #777777 | Borders: #E8E8ED
 * - Exclusive Typography: Poppins
 */

export function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`bg-[var(--mec-surface)] border border-[var(--mec-line)] rounded-[16px] p-5 sm:p-6 shadow-[var(--mec-shadow-xs)] transition-colors ${className}`}
    >
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 mb-4 ${className}`}>
      <div className="min-w-0">
        <h2 className="m-0 text-[16px] leading-[24px] font-semibold tracking-[-0.01em] text-[var(--mec-ink)]">
          {title}
        </h2>
        {subtitle && (
          <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[var(--mec-muted)]">
            {subtitle}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export type ButtonVariant =
  | "primary"
  | "blue"
  | "secondary"
  | "tertiary"
  | "ghost"
  | "danger";

export type ButtonSize = "sm" | "md" | "lg";

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  className = "",
  children,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}) {
  const styles: Record<ButtonVariant, string> = {
    primary:
      "bg-[#2457C5] text-white border border-[#2457C5] hover:bg-[#1B469F] hover:border-[#1B469F] active:bg-[#163A85] shadow-[0_1px_2px_rgba(36,87,197,0.22)]",
    blue:
      "bg-[#163A85] text-white border border-[#163A85] hover:bg-[#102D6B] hover:border-[#102D6B] active:bg-[#0D2457] shadow-[0_1px_2px_rgba(22,58,133,0.22)]",
    secondary:
      "bg-[var(--mec-surface)] text-[var(--mec-ink)] border border-[var(--mec-line-strong)] hover:border-[#2457C5] hover:text-[#2457C5] hover:bg-[var(--mec-blue-tint)] active:bg-[var(--mec-blue-tint)]",
    tertiary:
      "bg-[var(--mec-surface-subtle)] text-[var(--mec-ink)] border border-[var(--mec-line)] hover:bg-[var(--mec-line)]/50",
    ghost:
      "bg-transparent text-[#2457C5] border border-transparent hover:bg-[var(--mec-blue-tint)] hover:text-[#1B469F]",
    danger:
      "bg-[var(--mec-overdue-bg)] text-[var(--mec-overdue-fg)] border border-[var(--mec-overdue-border)] hover:bg-[#FADBD8]",
  };

  const sizes: Record<ButtonSize, string> = {
    sm: "min-h-[36px] px-3 text-[13px] rounded-[10px]",
    md: "min-h-[42px] px-4 text-[14px] rounded-[10px]",
    lg: "min-h-[48px] px-5 text-[15px] rounded-[12px]",
  };

  return (
    <button
      {...props}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 font-medium transition-all duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${sizes[size]} ${styles[variant]} ${className}`}
    >
      {loading && <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function FieldLabel({
  htmlFor,
  children,
  required,
  className = "",
}: {
  htmlFor?: string;
  children: React.ReactNode;
  required?: boolean;
  className?: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={`block text-[13px] leading-[18px] font-medium text-[var(--mec-ink)] mb-1.5 ${className}`}
    >
      {children}
      {required && (
        <span className="text-[#C4251D] ml-0.5" aria-hidden="true">
          *
        </span>
      )}
    </label>
  );
}

export function Input({
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full min-h-[44px] px-3.5 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[14px] text-[var(--mec-ink)] placeholder:text-[var(--mec-muted)]/75 transition-colors hover:border-[#2457C5]/45 focus:border-[#2457C5] aria-[invalid=true]:border-[#C4251D] ${className}`}
    />
  );
}

export function Textarea({
  className = "",
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full min-h-[96px] px-3.5 py-2.5 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[14px] text-[var(--mec-ink)] placeholder:text-[var(--mec-muted)]/75 transition-colors hover:border-[#2457C5]/45 focus:border-[#2457C5] aria-[invalid=true]:border-[#C4251D] ${className}`}
    />
  );
}

export function Select({
  className = "",
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full min-h-[44px] px-3.5 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[14px] text-[var(--mec-ink)] transition-colors hover:border-[#2457C5]/45 focus:border-[#2457C5] aria-[invalid=true]:border-[#C4251D] ${className}`}
    >
      {children}
    </select>
  );
}

export type PillTone = "on_track" | "due_soon" | "overdue" | "done" | "info" | "purple" | "neutral";

/**
 * Status pill — always carries words and an icon, never colour alone.
 * Strictly MEC palette (due_soon uses MEC Blue, info/purple uses MEC Purple, never yellow/orange/brown).
 */
export function StatusPill({
  tone,
  label,
  showIcon = true,
}: {
  tone: PillTone;
  label: string;
  showIcon?: boolean;
}) {
  const toneClasses: Record<PillTone, string> = {
    on_track: "bg-[var(--mec-on-track-bg)] text-[var(--mec-on-track-fg)]",
    due_soon: "bg-[var(--mec-due-soon-bg)] text-[var(--mec-due-soon-fg)]",
    overdue: "bg-[var(--mec-overdue-bg)] text-[var(--mec-overdue-fg)]",
    done: "bg-[var(--mec-done-bg)] text-[var(--mec-done-fg)]",
    info: "bg-[var(--mec-info-bg)] text-[var(--mec-info-fg)]",
    purple: "bg-[var(--mec-info-bg)] text-[var(--mec-info-fg)]",
    neutral: "bg-[var(--mec-surface-subtle)] text-[var(--mec-muted)] border border-[var(--mec-line)]",
  };

  const Icon =
    tone === "overdue" ? AlertTriangle : tone === "done" ? Check : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] leading-[16px] font-medium whitespace-nowrap ${toneClasses[tone]}`}
    >
      {showIcon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      {label}
    </span>
  );
}

export type NotificationTone = "success" | "error" | "warning" | "info";

export function NotificationBanner({
  tone,
  title,
  children,
  onDismiss,
  className = "",
}: {
  tone: NotificationTone;
  title?: string;
  children: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const styles: Record<NotificationTone, { wrap: string; Icon: React.ComponentType<{ className?: string }> }> = {
    success: {
      wrap: "bg-[var(--mec-done-bg)] text-[var(--mec-done-fg)] border-[var(--mec-done-border)]",
      Icon: CheckCircle2,
    },
    error: {
      wrap: "bg-[var(--mec-overdue-bg)] text-[var(--mec-overdue-fg)] border-[var(--mec-overdue-border)]",
      Icon: AlertCircle,
    },
    warning: {
      wrap: "bg-[var(--mec-blue-tint)] text-[var(--mec-blue)] border-[var(--mec-blue-border)]",
      Icon: AlertTriangle,
    },
    info: {
      wrap: "bg-[var(--mec-purple-tint)] text-[var(--mec-info-fg)] border-[var(--mec-purple-border)]",
      Icon: Info,
    },
  };
  const { wrap, Icon } = styles[tone];

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex items-start justify-between gap-3 rounded-[12px] border px-4 py-3 text-[13px] leading-[20px] ${wrap} ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          {title && <div className="font-semibold mb-0.5">{title}</div>}
          <div>{children}</div>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="inline-flex items-center justify-center w-6 h-6 rounded-[6px] bg-transparent border-0 text-current opacity-75 hover:opacity-100 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function Breadcrumbs({
  items,
  className = "",
}: {
  items: Array<{ label: string; href?: string }>;
  className?: string;
}) {
  return (
    <nav aria-label="Breadcrumb" className={`flex items-center flex-wrap gap-1 text-[12px] text-[var(--mec-muted)] ${className}`}>
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        return (
          <React.Fragment key={`${item.label}-${idx}`}>
            {idx > 0 && <ChevronRight className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />}
            {item.href && !isLast ? (
              <Link
                href={item.href}
                className="text-[var(--mec-muted)] hover:text-[#2457C5] no-underline transition-colors"
              >
                {item.label}
              </Link>
            ) : (
              <span className={isLast ? "font-medium text-[var(--mec-ink)]" : ""}>
                {item.label}
              </span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
  breadcrumbs,
  className = "",
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  breadcrumbs?: Array<{ label: string; href?: string }>;
  className?: string;
}) {
  return (
    <header className={`flex flex-col gap-2 ${className}`}>
      {breadcrumbs && breadcrumbs.length > 0 && <Breadcrumbs items={breadcrumbs} />}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {eyebrow && (
            <div className="text-[11px] leading-[16px] font-semibold uppercase tracking-[0.06em] text-[#2457C5] mb-1">
              {eyebrow}
            </div>
          )}
          <h1 className="m-0 text-[24px] sm:text-[28px] leading-[32px] sm:leading-[36px] font-semibold tracking-[-0.02em] text-[var(--mec-ink)]">
            {title}
          </h1>
          {subtitle && (
            <p className="m-0 mt-1 text-[14px] leading-[22px] text-[var(--mec-muted)]">
              {subtitle}
            </p>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
      </div>
    </header>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = "max-w-[540px]",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: string;
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`mec-modal-enter w-full ${maxWidth} max-h-[90vh] flex flex-col overflow-hidden rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] shadow-[var(--mec-shadow-lg)]`}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-[var(--mec-line)]">
          <div className="min-w-0">
            <h2 className="m-0 text-[18px] leading-[24px] font-semibold text-[var(--mec-ink)]">
              {title}
            </h2>
            {subtitle && (
              <p className="m-0 mt-0.5 text-[13px] text-[var(--mec-muted)]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-[var(--mec-surface-subtle)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)] hover:bg-[var(--mec-line)] border-0 cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div className="px-6 py-4 border-t border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] flex flex-wrap items-center justify-end gap-2.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function MetricCard({
  label,
  value,
  caption,
  href,
  icon,
  accent = "purple",
  valueClassName = "text-[var(--mec-ink)]",
  className = "",
}: {
  label?: string;
  value: string;
  caption: string;
  href?: string | null;
  icon?: React.ReactNode;
  accent?: "purple" | "blue" | "green" | "red" | "neutral";
  valueClassName?: string;
  className?: string;
}) {
  const accentStyles = {
    purple: "bg-[var(--mec-blue-tint)] text-[#2457C5]",
    blue: "bg-[var(--mec-blue-tint)] text-[#163A85]",
    green: "bg-[var(--mec-done-bg)] text-[var(--mec-done-fg)]",
    red: "bg-[var(--mec-overdue-bg)] text-[var(--mec-overdue-fg)]",
    neutral: "bg-[var(--mec-on-track-bg)] text-[var(--mec-on-track-fg)]",
  };

  const inner = (
    <div className="p-5 flex flex-col justify-between h-full gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {label && (
            <div className="text-[12px] leading-[16px] font-medium text-[var(--mec-muted)] mb-1">
              {label}
            </div>
          )}
          <div
            className={`text-[28px] leading-[34px] font-semibold tracking-[-0.02em] tabular-nums ${valueClassName}`}
          >
            {value}
          </div>
        </div>
        {icon && (
          <span
            className={`inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-[11px] ${accentStyles[accent]}`}
          >
            {icon}
          </span>
        )}
      </div>
      <div className="text-[13px] leading-[19px] text-[var(--mec-muted)]">{caption}</div>
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className={`block rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] shadow-[var(--mec-shadow-xs)] no-underline hover:border-[#2457C5]/45 hover:shadow-[var(--mec-shadow-sm)] hover:-translate-y-[1px] transition-all duration-150 ${className}`}
      >
        {inner}
      </Link>
    );
  }

  return (
    <div
      className={`rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] shadow-[var(--mec-shadow-xs)] ${className}`}
    >
      {inner}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = "",
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] px-6 py-10 text-center flex flex-col items-center ${className}`}
    >
      {icon && (
        <div className="w-12 h-12 rounded-[14px] bg-[var(--mec-blue-tint)] text-[#2457C5] flex items-center justify-center mb-3">
          {icon}
        </div>
      )}
      <h3 className="m-0 text-[16px] leading-[22px] font-semibold text-[var(--mec-ink)]">
        {title}
      </h3>
      {description && (
        <p className="m-0 mt-1.5 max-w-[420px] text-[13px] leading-[20px] text-[var(--mec-muted)]">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function DataTableShell({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`w-full overflow-x-auto rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface)] ${className}`}
    >
      {children}
    </div>
  );
}

export function LoadingSpinner({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="inline-flex items-center gap-2 text-[13px] text-[var(--mec-muted)]" role="status">
      <Loader2 className="w-4 h-4 animate-spin text-[#2457C5]" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`mec-skeleton ${className}`} aria-hidden="true" />;
}
