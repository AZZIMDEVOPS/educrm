import type { Metadata } from "next";
import { ApplicationFormClient } from "@/components/apply/ApplicationFormClient";
import { ApplyFrame } from "@/components/apply/ApplyFrame";
import { ENQUIRE_TBC } from "@/config/enquire-content";
import {
  ApplicationFormError,
  getFormForFamily,
  type ApplicationFormView,
} from "@/server/services/application-form-service";
import "../../enquire/enquire.css";
import "../apply.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your application | Moi Educational Centre",
  robots: { index: false, follow: false },
};

export default async function ApplyFormPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let view: ApplicationFormView | null = null;
  let hasExpired = false;
  try {
    view = await getFormForFamily(token);
  } catch (err) {
    if (!(err instanceof ApplicationFormError)) throw err;
    hasExpired = err.status === 410;
  }

  return (
    <ApplyFrame>
      {view ? (
        <ApplicationFormClient
          view={view}
          endpoint={`/api/public/apply/${token}`}
          mode={{ kind: "family" }}
        />
      ) : (
        <div className="panel">
          <h1>{hasExpired ? "This link has expired" : "This link is not working"}</h1>
          <p className="lead">
            {hasExpired
              ? "Your answers are safe. Ask our admissions team for a new link and carry on where you stopped."
              : "Check that you copied the whole link. If it still does not open, our admissions team can help."}
          </p>
          <p className="lead">
            Call <a href={ENQUIRE_TBC.generalPhoneHref}>{ENQUIRE_TBC.generalPhoneDisplay}</a> or
            email{" "}
            <a href={`mailto:${ENQUIRE_TBC.admissionsEmail}`}>{ENQUIRE_TBC.admissionsEmail}</a>.
          </p>
        </div>
      )}
    </ApplyFrame>
  );
}
