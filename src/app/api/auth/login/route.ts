import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateCredentials } from "@/server/auth/authenticate";
import { createSession } from "@/server/auth/session";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

const loginSchema = z.object({
  email: z.string().trim().max(180, "Email address is too long.").email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password.").max(128, "Password is too long."),
});

export async function POST(request: Request) {
  try {
    const ip = getRealClientIp(request);
    const rl = checkPublicRateLimit("auth_login", ip);
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: `Too many sign-in attempts from this network. Try again in ${Math.ceil(rl.retryAfterSeconds / 60)} minute(s).`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSeconds) },
        }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input." },
        { status: 400 }
      );
    }

    const result = await authenticateCredentials(
      parsed.data.email,
      parsed.data.password
    );

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }

    await createSession(
      result.user.id,
      !result.needs2faVerify && !result.needs2faSetup
    );

    return NextResponse.json({ ok: true, nextUrl: result.nextUrl });
  } catch (err) {
    console.error("Login error:", err);
    return NextResponse.json(
      { error: "Unable to sign in right now. Please try again." },
      { status: 500 }
    );
  }
}
