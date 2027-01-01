import { NextResponse } from "next/server";
import { z } from "zod";
import { signInAsDemo } from "@/server/auth/demo-sign-in";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { createSession } from "@/server/auth/session";

const bodySchema = z.object({ email: z.string().max(254) });

export async function POST(request: Request) {
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    const account = parsed.success ? await signInAsDemo(parsed.data.email) : null;
    if (!account) {
      return NextResponse.json({ error: "That demo sign-in is not available." }, { status: 401 });
    }
    await createSession(account.id, true);
    return NextResponse.json({ ok: true, nextUrl: getDefaultLandingPath(account.role) });
  } catch (err) {
    console.error("Demo sign-in error:", err);
    return NextResponse.json(
      { error: "Unable to sign in right now. Please try again." },
      { status: 500 }
    );
  }
}
