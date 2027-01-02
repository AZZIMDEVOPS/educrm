"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Lock } from "lucide-react";
import {
  Button,
  Card,
  FieldLabel,
  Input,
  NotificationBanner,
} from "@/components/ui/primitives";
import { validateEmailField } from "@/lib/validation";

interface DemoAccount {
  email: string;
  name: string;
  about: string;
}

export function LoginForm({ demoAccounts }: { demoAccounts: DemoAccount[] }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const emailError = emailTouched ? validateEmailField(email, true) : null;

  async function signIn(url: string, body: Record<string, string>) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not sign in. Check your details and try again.");
        return;
      }
      router.push(data.nextUrl ?? "/");
      router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[var(--mec-page)] px-4 py-12">
      <div className="w-full max-w-[432px]">
        <div className="text-center mb-7">
          <h1 className="text-[20px] sm:text-[22px] leading-[28px] font-bold tracking-[-0.015em] text-[var(--mec-ink)] m-0">
            PREMIUM EDUCATIONAL INSTITUTION CRM
          </h1>
          <p className="text-[13px] text-[var(--mec-muted)] mt-1.5 mb-0">
            Admissions, Recruitment &amp; Operations
          </p>
        </div>

        <Card className="!rounded-[20px] !p-6 sm:!p-7 shadow-[var(--mec-shadow-md)]">
          {error && (
            <NotificationBanner
              tone="error"
              onDismiss={() => setError(null)}
              className="mb-5"
            >
              {error}
            </NotificationBanner>
          )}

          {demoAccounts.length > 0 && (
            <section
              aria-labelledby="demo-heading"
              className="mb-6 pb-6 border-b border-[var(--mec-line)]"
            >
              <h2
                id="demo-heading"
                className="text-[16px] leading-[22px] font-semibold text-[var(--mec-ink)] m-0"
              >
                Quick sign in
              </h2>
              <p className="text-[13px] text-[var(--mec-muted)] mt-1 mb-3">
                Select a role to enter directly.
              </p>
              <ul className="list-none p-0 m-0 flex flex-col gap-2">
                {demoAccounts.map((account) => (
                  <li key={account.email}>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => signIn("/api/auth/demo", { email: account.email })}
                      className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center justify-between gap-3 rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-left cursor-pointer hover:border-[#2457C5]/45 hover:bg-[var(--mec-purple-tint)] disabled:opacity-60 transition-colors"
                    >
                      <span>
                        <span className="block text-[13.5px] font-semibold text-[var(--mec-ink)]">
                          {account.name}
                        </span>
                        <span className="block text-[12px] text-[var(--mec-muted)]">
                          {account.about}
                        </span>
                      </span>
                      <ChevronRight
                        className="w-4 h-4 shrink-0 text-[#2457C5]"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <h2 className="text-[18px] leading-[24px] font-semibold text-[var(--mec-ink)] m-0">
            {demoAccounts.length > 0 ? "Staff sign in" : "Sign in"}
          </h2>
          <p className="text-[13px] text-[var(--mec-muted)] mt-1 mb-5">
            Enter your Moi Educational Centre credentials to continue.
          </p>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setEmailTouched(true);
              const err = validateEmailField(email, true);
              if (err) {
                setError(err);
                return;
              }
              if (!password) {
                setError("Enter your password.");
                return;
              }
              signIn("/api/auth/login", { email: email.trim(), password });
            }}
            className="flex flex-col gap-4"
          >
            <div>
              <FieldLabel htmlFor="email" required>
                Email address
              </FieldLabel>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                maxLength={180}
                required
                aria-invalid={Boolean(emailError)}
                value={email}
                onBlur={() => setEmailTouched(true)}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@moieducentre.ac.ke"
              />
              {emailError && (
                <p className="mt-1 mb-0 text-[12px] text-[#C4251D]">{emailError}</p>
              )}
            </div>

            <div>
              <FieldLabel htmlFor="password" required>
                Password
              </FieldLabel>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                maxLength={128}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
              />
            </div>

            <Button type="submit" size="lg" loading={loading} className="w-full mt-2">
              {loading ? "Signing in..." : "Sign in"}
            </Button>
          </form>

          <div className="mt-6 pt-4 border-t border-[var(--mec-line)] flex items-start gap-2 text-[12px] leading-[18px] text-[var(--mec-muted)]">
            <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#2457C5]" aria-hidden="true" />
            <span>
              Sessions time out after 30 minutes idle. All access is logged under the Kenya Data
              Protection Act 2019.
            </span>
          </div>
        </Card>
      </div>
    </div>
  );
}
