import React from "react";
import { ENQUIRE_TBC } from "@/config/enquire-content";

/** Header and footer around the public application pages. */
export function ApplyFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="enq-page apply-page">
      <header>
        <div className="wrap">
          <a className="brand" href="/enquire">
            <span>PREMIUM EDUCATIONAL INSTITUTION CRM</span>
          </a>
          <a className="btn quiet" href={ENQUIRE_TBC.generalPhoneHref}>
            <span className="call-word">Call&nbsp;</span>
            {ENQUIRE_TBC.generalPhoneDisplay}
          </a>
        </div>
      </header>
      <main className="apply-main">
        <div className="wrap narrow">{children}</div>
      </main>
      <footer>
        <div className="wrap">
          <span>Moi Educational Centre, Nairobi</span>
          <a href="https://www.moieducentre.ac.ke">Main school website</a>
          <a href={ENQUIRE_TBC.privacyNoticeHref}>Privacy notice</a>
        </div>
      </footer>
    </div>
  );
}
