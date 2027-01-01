import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateCredentials } from "@/server/auth/authenticate";
import { createSession } from "@/server/auth/session";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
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
