import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getSessionUser } from "@/server/auth/session";
import { isDemoAccount } from "@/server/auth/demo-access";
import { generateTotpSetup } from "@/server/auth/totp";

export async function POST() {
  const user = await getSessionUser({ allowPendingTwoFactor: true });
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  // Shared by several people: one person's phone would lock everyone else out.
  if (isDemoAccount(user)) {
    return NextResponse.json(
      { error: "Two-factor cannot be set up on a shared demo sign-in." },
      { status: 403 }
    );
  }

  const setup = await generateTotpSetup(user.email);

  await db
    .update(users)
    .set({
      totpSecretEnc: setup.encryptedSecret,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  return NextResponse.json({
    qrDataUrl: setup.qrDataUrl,
    secretBase32: setup.secretBase32,
  });
}
