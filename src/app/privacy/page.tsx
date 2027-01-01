import type { Metadata } from "next";
import Link from "next/link";
import { ENQUIRE_TBC, formatRetentionPeriod } from "@/config/enquire-content";
import { getRetentionMonths } from "@/server/services/public-enquire-service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy notice | Moi Educational Centre",
  robots: { index: false, follow: false },
};

export default async function PrivacyNoticePage() {
  const retentionMonths = await getRetentionMonths();

  return (
    <main className="min-h-screen bg-[#F5F5F7] px-5 py-12 text-[#1D1D1F]">
      <div className="mx-auto max-w-2xl rounded-xl border border-[#E8E8ED] bg-white p-6 md:p-8">
        <div className="mb-6 flex items-center gap-3">
          <span className="text-base font-bold tracking-[0.01em] text-[#1D1D1F]">
            PREMIUM EDUCATIONAL INSTITUTION CRM
          </span>
        </div>

        <h1 className="text-2xl font-semibold text-[#1D1D1F]">Admissions privacy notice</h1>
        <p className="mt-2 rounded-lg bg-[#F3ECFD] px-4 py-3 text-sm text-[#4A1296]">
          Draft placeholder awaiting final wording approval from Moi Educational Centre before
          live launch.
        </p>

        <div className="mt-6 space-y-4 text-[15px] leading-relaxed text-[#1D1D1F]">
          <p>
            Moi Educational Centre collects the contact and child enquiry details you enter on our
            enquiry page solely to answer your enquiry about a school place and manage the
            admissions process in accordance with the Kenya Data Protection Act, 2019.
          </p>
          <p>
            The application form also asks for your child&apos;s religion and health information,
            but only if you agree to that separately. The school uses it to plan religious studies
            and to look after your child. It is stored encrypted, and only the admissions staff who
            handle your application can open it. You can change your mind at any time.
          </p>
          <p>
            We keep enquiries that do not lead to a school place for{" "}
            {formatRetentionPeriod(retentionMonths)}, after which they are deleted or anonymised.
            School news and event invitations are sent only if you choose to opt in, and you may
            opt out at any time.
          </p>
          <p>
            You may request access to, correction of, or deletion of your details at any time by
            emailing{" "}
            <a href={`mailto:${ENQUIRE_TBC.admissionsEmail}`} className="underline">
              {ENQUIRE_TBC.admissionsEmail}
            </a>
            .
          </p>
        </div>

        <div className="mt-8">
          <Link
            href="/enquire"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D2D2DA] bg-white px-4 py-2 text-sm font-medium text-[#7720E9] hover:bg-[#F3ECFD]"
          >
            Back to enquiry form
          </Link>
        </div>
      </div>
    </main>
  );
}
