import type { Metadata } from "next";
import Link from "next/link";
import { ENQUIRE_TBC, formatRetentionPeriod } from "@/config/enquire-content";
import { getRetentionMonths } from "@/server/services/public-enquire-service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy Policy | Moi Educational Centre",
  description:
    "Moi Educational Centre Admissions & Digital Enquiries Privacy Policy in accordance with the Kenya Data Protection Act, 2019.",
};

export default async function PrivacyNoticePage() {
  const retentionMonths = await getRetentionMonths();

  return (
    <main className="min-h-screen bg-[#F5F5F7] px-5 py-12 text-[#1D1D1F]">
      <div className="mx-auto max-w-2xl rounded-xl border border-[#E8E8ED] bg-white p-6 md:p-8">
        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="text-sm font-bold tracking-[0.02em] text-[#7720E9]">
            MOI EDUCATIONAL CENTRE
          </span>
          <span className="text-xs text-[#777777]">Mai Mahiu Road, Nairobi West</span>
        </div>

        <h1 className="text-2xl font-semibold text-[#1D1D1F]">
          Privacy Policy &amp; Admissions Data Protection Notice
        </h1>
        <p className="mt-2 text-sm text-[#777777]">
          Moi Educational Centre · P.O. Box 45363-00100, Nairobi, Kenya ·{" "}
          <a href="https://www.moieducentre.ac.ke" className="text-[#2457C5] underline">
            www.moieducentre.ac.ke
          </a>
        </p>

        <div className="mt-6 space-y-4 text-[15px] leading-relaxed text-[#1D1D1F]">
          <p>
            Moi Educational Centre collects personal contact and student enquiry details submitted
            through our official website, online admission forms, and verified institutional social
            media channels (including LinkedIn Lead Gen Forms, Instagram, and Facebook) solely to
            respond to admissions enquiries, schedule campus visits or interviews, and manage
            student enrolment in accordance with the{" "}
            <strong>Kenya Data Protection Act, 2019</strong>.
          </p>
          <p>
            <strong>Use &amp; Access Controls:</strong> Submitted details (such as parent/guardian
            name, phone number, email address, and prospective learner grade or curriculum level)
            are accessed strictly by authorised Moi Educational Centre Admissions, Communications,
            and Administrative staff under role-based access controls. Sensitive credentials and
            applicant health or religious information (collected only with explicit consent on
            formal admission applications) are encrypted at rest.
          </p>
          <p>
            <strong>No Third-Party Sale or Sharing:</strong> Moi Educational Centre never sells,
            rents, or transfers lead or family data to third-party brokers or external marketers.
            Information received from LinkedIn or other social platforms is used exclusively for
            Moi Educational Centre&apos;s own admissions communication requested by the enquiring
            parent or guardian.
          </p>
          <p>
            <strong>Data Retention:</strong> Admissions enquiries that do not progress to student
            enrolment are retained for {formatRetentionPeriod(retentionMonths)}, after which they
            are securely deleted or anonymised. School news and event invitations are sent only if
            you opt in, and you may opt out at any time.
          </p>
          <p>
            <strong>Your Rights &amp; Data Protection Contact:</strong> You may request access to,
            correction of, or deletion of your personal data at any time by contacting our
            Admissions &amp; Data Protection Office at{" "}
            <a href="mailto:admsliaison@moieducentre.ac.ke" className="text-[#2457C5] underline">
              admsliaison@moieducentre.ac.ke
            </a>{" "}
            or{" "}
            <a href={`mailto:${ENQUIRE_TBC.admissionsEmail}`} className="text-[#2457C5] underline">
              {ENQUIRE_TBC.admissionsEmail}
            </a>
            .
          </p>
        </div>

        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/enquire"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D2D2DA] bg-white px-4 py-2 text-sm font-medium text-[#7720E9] hover:bg-[#F3ECFD]"
          >
            Admissions Enquiry Form
          </Link>
          <Link
            href="/linkedin"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D2D2DA] bg-white px-4 py-2 text-sm font-medium text-[#2457C5] hover:bg-[#EDF2FC]"
          >
            LinkedIn Admissions Enquiry
          </Link>
        </div>
      </div>
    </main>
  );
}
