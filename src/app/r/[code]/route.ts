import { redirectToEnquire } from "@/server/public-url";

/** Always opens the form, even for an unknown code, and never says whether the code exists. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ code: string }> }
) {
  const { code } = await context.params;
  return redirectToEnquire("ref", code);
}
