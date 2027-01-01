import { NextResponse } from "next/server";
import { z } from "zod";
import { DATA_REQUEST_TYPES, RECEIVED_VIA } from "@/lib/data-requests";
import { requireApiPermission } from "@/server/auth/session";
import { createDataRequest } from "@/server/services/data-request-service";
import { dataRequestErrorResponse } from "./errors";

const keys = <T extends string>(items: ReadonlyArray<{ key: T }>) =>
  items.map((i) => i.key) as [T, ...T[]];

const schema = z.object({
  type: z.enum(keys(DATA_REQUEST_TYPES), { message: "Choose what they are asking for." }),
  requesterName: z.string().trim().min(2, "Enter the name of the person asking.").max(120),
  requesterContact: z.string().trim().min(3, "Enter their phone number or email.").max(160),
  receivedVia: z.enum(keys(RECEIVED_VIA), { message: "Choose how the request arrived." }),
  receivedOn: z.string(),
  details: z.string().trim().max(2000, "Keep the details under 2,000 letters.").optional(),
  familyId: z.string().uuid().nullish(),
  guardianId: z.string().uuid().nullish(),
});

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission("dpa.manage");
    return NextResponse.json(
      await createDataRequest(schema.parse(await request.json()), actor),
      { status: 201 }
    );
  } catch (err) {
    return dataRequestErrorResponse(err, "Could not save the request.");
  }
}
