import React from "react";
import Link from "next/link";
import { Card, StatusPill } from "@/components/ui/primitives";
import { dataRequestPill, dataRequestType } from "@/lib/data-requests";
import { formatDateNairobi } from "@/lib/format";
import type { DataRequestRow } from "@/server/services/data-request-service";

export function FamilyDataRequestsCard({
  familyId,
  requests,
}: {
  familyId: string;
  requests: { rows: DataRequestRow[]; canRecord: boolean };
}) {
  return (
    <Card>
      <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">Data requests</h2>
      {requests.rows.length === 0 ? (
        <p className="mt-2 mb-0 text-[13px] text-[#777777]">None from this family.</p>
      ) : (
        <ul className="list-none m-0 mt-2 p-0 flex flex-col gap-2.5">
          {requests.rows.map((r) => {
            const pill = dataRequestPill(r);
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 text-[13px]">
                  <Link href={`/data-requests/${r.id}`} className="font-medium">
                    {dataRequestType(r.type).label}
                  </Link>
                  <div className="text-[12px] text-[#777777]">
                    {r.requesterName}, {formatDateNairobi(r.receivedAt)}
                  </div>
                </div>
                <StatusPill tone={pill.tone} label={pill.label} showIcon={false} />
              </li>
            );
          })}
        </ul>
      )}
      {requests.canRecord && (
        <Link
          href={`/data-requests?family=${familyId}`}
          className="inline-flex items-center min-h-[36px] mt-2 text-[13px] font-medium"
        >
          Record a data request
        </Link>
      )}
    </Card>
  );
}
