"use client";

import React, { useMemo, useState } from "react";
import { CheckCircle2, ExternalLink, Linkedin, PhoneCall, Send } from "lucide-react";

interface SectionOption {
  id: string;
  slug: string;
  name: string;
  grades: Array<{ id: string; name: string }>;
}

const TOPICS = [
  "Student Admissions (CBC)",
  "Cambridge Education (Year 1–6)",
  "Book a Campus Visit / Tour",
  "Senior School (Grades 10–12)",
  "Corporate / Alumni / General Enquiry",
];

export function LinkedInCaptureFormClient({
  sections,
  campaign,
}: {
  sections: SectionOption[];
  campaign?: string;
}) {
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [organizationOrRole, setOrganizationOrRole] = useState("");
  const [linkedinProfile, setLinkedinProfile] = useState("");
  const [enquiryTopic, setEnquiryTopic] = useState(TOPICS[0]);
  const [selectedSectionId, setSelectedSectionId] = useState(sections[0]?.id ?? "");
  const [selectedGradeId, setSelectedGradeId] = useState("");
  const [enquiryMessage, setEnquiryMessage] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);

  const activeSection = useMemo(
    () => sections.find((s) => s.id === selectedSectionId) ?? sections[0] ?? null,
    [sections, selectedSectionId]
  );

  const selectedGradeName = useMemo(() => {
    if (!selectedGradeId) return activeSection?.name ?? "";
    for (const s of sections) {
      const g = s.grades.find((gr) => gr.id === selectedGradeId);
      if (g) return `${g.name} (${s.name})`;
    }
    return activeSection?.name ?? "";
  }, [sections, selectedGradeId, activeSection]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/public/linkedin-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim(),
          phone: phone.trim(),
          email: email.trim(),
          organizationOrRole: organizationOrRole.trim(),
          linkedinProfile: linkedinProfile.trim(),
          enquiryTopic,
          gradeId: selectedGradeId || "",
          interestedClass: selectedGradeName,
          enquiryMessage: enquiryMessage.trim(),
          campaign: campaign ?? "",
          website,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Please check your details and try again.");
        return;
      }
      setSubmittedRef(json.leadCode ?? "Received");
    } catch {
      setError("Network error. Please check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] px-4 py-8 sm:py-12 flex flex-col items-center justify-center">
      <div className="w-full max-w-[560px] flex flex-col gap-5">
        <div className="text-center">
          <a
            href="https://ke.linkedin.com/company/moi-educational-centre"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#EDF2FC] border border-[#C7D7F5] px-3.5 py-1 text-[12px] font-semibold text-[#2457C5] no-underline hover:bg-[#2457C5] hover:text-white transition-colors"
          >
            <Linkedin className="w-3.5 h-3.5" aria-hidden="true" />
            Moi Educational Centre · Official LinkedIn
            <ExternalLink className="w-3 h-3 opacity-75" aria-hidden="true" />
          </a>
          <h1 className="m-0 mt-3 text-[26px] sm:text-[30px] leading-[34px] sm:leading-[38px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
            Admissions &amp; Institutional Enquiry
          </h1>
          <p className="m-0 mt-1.5 text-[14px] leading-[21px] text-[#777777]">
            Connect with Moi Educational Centre admissions for CBC (Pre-school through Senior
            School) and <strong className="text-[#1D1D1F]">Cambridge Education (Year 1–6)</strong>.
          </p>
        </div>

        <div className="rounded-[20px] border border-[#E8E8ED] bg-white p-6 sm:p-7 shadow-[0_10px_28px_rgba(29,29,31,0.06)]">
          {submittedRef ? (
            <div className="py-6 text-center flex flex-col items-center gap-3">
              <span className="inline-flex w-12 h-12 items-center justify-center rounded-full bg-[#E6F4EC] text-[#17613F]">
                <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
              </span>
              <h2 className="m-0 text-[20px] font-semibold text-[#1D1D1F]">
                LinkedIn Enquiry Received
              </h2>
              <p className="m-0 text-[14px] text-[#777777] max-w-[400px]">
                Thank you, <strong className="text-[#1D1D1F]">{fullName}</strong>. Your LinkedIn
                enquiry has been logged under reference{" "}
                <strong className="text-[#1D1D1F]">{submittedRef}</strong>. Our admissions liaison
                team will contact you shortly.
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedRef(null);
                    setFullName("");
                    setPhone("");
                    setEmail("");
                    setOrganizationOrRole("");
                    setLinkedinProfile("");
                    setSelectedGradeId("");
                    setEnquiryMessage("");
                  }}
                  className="min-h-[42px] px-4 rounded-[10px] border border-[#D2D2DA] bg-white text-[13.5px] font-medium text-[#1D1D1F] hover:border-[#7720E9] cursor-pointer"
                >
                  Send another enquiry
                </button>
                <a
                  href="https://www.moieducentre.ac.ke"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-[10px] bg-[#7720E9] text-[13.5px] font-medium !text-white no-underline hover:bg-[#6315CB]"
                >
                  Visit moieducentre.ac.ke
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                className="hidden"
                aria-hidden="true"
              />

              {error && (
                <div
                  role="alert"
                  className="rounded-[10px] border border-[#F3C4C0] bg-[#FDECEA] px-3.5 py-2.5 text-[13px] text-[#C4251D]"
                >
                  {error}
                </div>
              )}

              <div>
                <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Full Name <span className="text-[#C4251D]">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Dr. Peter Mwangi"
                  className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Phone Number <span className="text-[#C4251D]">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g. 0712 345 678"
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Work or Personal Email <span className="text-[#777777] font-normal">(optional)</span>
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.co.ke"
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Enquiry Topic
                  </label>
                  <select
                    value={enquiryTopic}
                    onChange={(e) => setEnquiryTopic(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  >
                    {TOPICS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Role / Organisation <span className="text-[#777777] font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={organizationOrRole}
                    onChange={(e) => setOrganizationOrRole(e.target.value)}
                    placeholder="e.g. Parent · Finance Manager"
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    School Section
                  </label>
                  <select
                    value={selectedSectionId}
                    onChange={(e) => {
                      setSelectedSectionId(e.target.value);
                      setSelectedGradeId("");
                    }}
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  >
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Grade / Year Level
                  </label>
                  <select
                    value={selectedGradeId}
                    onChange={(e) => setSelectedGradeId(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                  >
                    <option value="">Any level in {activeSection?.name ?? "section"}</option>
                    {(activeSection?.grades ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  LinkedIn Profile URL <span className="text-[#777777] font-normal">(optional)</span>
                </label>
                <input
                  type="url"
                  value={linkedinProfile}
                  onChange={(e) => setLinkedinProfile(e.target.value)}
                  placeholder="https://www.linkedin.com/in/your-profile"
                  className="w-full min-h-[44px] px-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Enquiry Details
                </label>
                <textarea
                  rows={3}
                  value={enquiryMessage}
                  onChange={(e) => setEnquiryMessage(e.target.value)}
                  placeholder="Share preferred intake (Term 1 2027 CBC / Cambridge Term 2 2026-2027), child's age/grade, or questions..."
                  className="w-full px-3.5 py-2.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] text-[#1D1D1F] focus:border-[#7720E9] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[48px] mt-1 inline-flex items-center justify-center gap-2 rounded-[12px] bg-[#7720E9] text-white text-[14.5px] font-semibold border-0 cursor-pointer hover:bg-[#6315CB] disabled:opacity-60 shadow-[0_2px_10px_rgba(119,32,233,0.28)] transition-all"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                {submitting ? "Sending enquiry..." : "Submit LinkedIn Enquiry"}
              </button>
            </form>
          )}
        </div>

        <div className="text-center text-[12px] text-[#777777] flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <a
            href="tel:+254702090213"
            className="inline-flex items-center gap-1 text-[#2457C5] font-medium no-underline hover:underline"
          >
            <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
            +254 702 090 213
          </a>
          <span>Mai Mahiu Road, Nairobi West</span>
          <a
            href="https://www.moieducentre.ac.ke"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#7720E9] font-medium no-underline hover:underline"
          >
            www.moieducentre.ac.ke
          </a>
        </div>
      </div>
    </div>
  );
}
