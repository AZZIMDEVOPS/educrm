# MEC ONE Product Specification v1

Dec 26, 2026 · @Matiyas Tim

This spec brings our earlier draft into line with the school’s own phase-one specification, *The Premium School CRM* (Communications and ICT Officer, 22 December 2026, 20 pages). Where the two differ, the school’s spec wins. The one exception is phase 1 channels, which were narrowed to six on 26 December 2026.

## 1. Overview

MEC ONE phase 1 is the Admissions and Enquiry Management module of Moi Educational Centre’s CRM. It gathers every enquiry into one record per family, gives it a named owner and a next action, and carries each child from first contact to an admission number. Everything in phase 1 serves one rule: **one family, one record, one owner.**

### 1.1 Problem

- MEC keeps no enquiry records today. An enquiry exists in somebody’s phone, or not at all.
- Nobody knows how many families asked about a grade, how fast they were answered, or why they did not enrol.
- Advertising, open days and outreach cannot be traced to the enrolments they produced.
- No market product fits: school suites are priced in USD for US schools, and Kenyan school systems have no admissions module. See the separate market comparison.

### 1.2 Goals for phase 1

1. Every enquiry from the six phase 1 channels becomes a dated record with an owner and a next action. Enquiries from any other channel can be logged by hand with their source.
2. Every enquiry runs on a response clock, with escalation before the target is missed.
3. Every closed enquiry has a recorded reason.
4. Management gets the nine admissions reports, including a weekly digest every Monday.
5. Year 1 produces the baseline. Targets are set in year 2, against year 1.
6. MEC ONE complies with the Kenya Data Protection Act 2019 from day one.

### 1.3 Phase 1 scope

The CRM is specified as six modules. Phase 1 builds one of them in full, plus the parts of the others that admissions needs.

| Module | Phase 1 status |
| --- | --- |
| Admissions and Enquiry Management (12 capabilities) | Built in full |
| Executive Dashboard | Deferred. The admissions reports ship now |
| Communication and Engagement | Deferred. Admissions messaging, templates and the approval queue are built now |
| Marketing and Campaign | Deferred. Campaign tags are captured from day one, so reporting can start later with history |
| Reports, Analytics and BI | Deferred. The nine admissions reports ship now |
| Alumni Management | Deferred |

Also outside phase 1: integration of the ten other channels (section 4.2), the parent portal and fee payment, AI features, native mobile apps, and the OnlineSMIS integration, which is an optional extra (section 13). The data model is built to the shape all six modules need (section 12).

### 1.4 Coverage of the school’s 12 capabilities

| School ref | Capability | Covered by |
| --- | --- | --- |
| 2.1 | Centralised enquiry database | FAM-01 to FAM-11 |
| 2.2 | Automatic lead capture | CAP-01 to CAP-15 |
| 2.3 | Lead assignment | ASN-01 to ASN-05 |
| 2.4 | Visual admissions pipeline | PIP-01 to PIP-09 |
| 2.5 | Parent and student profiles | FAM-01 to FAM-07 |
| 2.6 | Follow-up scheduling and reminders | TSK-01 to TSK-09 |
| 2.7 | Visit and interview scheduling | VIS-01 to VIS-07 |
| 2.8 | Application processing | APP-01 to APP-05 |
| 2.9 | Document upload and verification | DOC-01 to DOC-06 |
| 2.10 | Approval and enrolment tracking | PIP-06, ENR-01 to ENR-04 |
| 2.11 | Lost enquiries and reasons | PIP-04 |
| 2.12 | Duplicate detection | FAM-05, FAM-06 |

## 2. Users and roles

Six roles cover phase 1. Roles are fixed in phase 1, and the permissions inside each role are configurable by the Super Admin.

| Role | Who | Main job in MEC ONE |
| --- | --- | --- |
| Super Admin | IT or system owner | Users, roles, settings, integrations, data protection requests |
| Head of Admissions | Admissions manager | Supervisor: owns the pipeline, assigns leads, receives escalations, releases bulk messages, reads all reports |
| Admissions Officer | Admissions staff | Works assigned families: responds, follows up, books visits, moves stages |
| Marketing | Marketing team | Manages sources, QR placements and campaign tags; reads source reports |
| Leadership | Principal, directors, board | Read-only dashboards and reports; no access to personal data by default |
| Front Office | Reception, security desk | Quick-add of walk-ins and phone calls on the reception tablet; sees only what they created |

### 2.1 Permissions matrix

| Capability | Super Admin | Head of Admissions | Admissions Officer | Marketing | Leadership | Front Office |
| --- | --- | --- | --- | --- | --- | --- |
| Create enquiry | Yes | Yes | Yes | Yes | No | Yes |
| View families | All | All | Assigned + unassigned | Aggregate only | Aggregate only | Own entries |
| Edit family and child records | Yes | Yes | Assigned | No | No | No |
| Draft and release messages to families | Yes | Yes | Assigned | Bulk only, with approval | No | No |
| Move pipeline stages | Yes | Yes | Assigned | No | No | No |
| Assign and reassign leads | Yes | Yes | No | No | No | No |
| Merge duplicates | Yes | Yes | Request only | No | No | No |
| View and upload documents | Yes | Yes | Assigned | No | No | Upload only |
| Dashboards and reports | All | All | Own performance | Source and campaign | All, aggregated | No |
| Export data | Yes | Yes, logged | No | Aggregated only | Aggregated only | No |
| Settings, users and integrations | Yes | Pipeline, templates, response targets | No | Sources and QR placements | No | No |
| Audit log and DPA requests | Yes | Read | No | No | No | No |

## 3. Admissions journey

Each child's application follows one pipeline from first contact to enrolment. These are the school’s stages. One service owns every stage move, so a stage can never be skipped or edited behind the record’s back. Tours and visits are booked activities (section 8), not stages.

*Diagram: Every application moves through nine stages, with two exits (Admissions pipeline · 9 stages, 2 exits)*

Phase 1 enquiries arrive from the website, email, phone, walk-ins and open days, QR codes and referrals\
New · Owner in seconds\
Contacted · Response clock met\
Qualified · Grade and intake confirmed\
Application started · Saved part-finished\
Application complete · Documents verified\
Interview or assessment · Slot booked, attended\
Offer issued · Place reserved\
Accepted · Acceptance recorded\
Enrolled · Admission no. entered\
Waitlisted\
Lost\
Exits from any open stage. Lost needs a recorded reason, · and either exit can be reopened with its history kept.

A place is reserved when an offer is issued and released if the offer lapses, so two officers can never promise the same seat. Enrolled means an officer has created the learner in OnlineSMIS and entered the admission number in MEC ONE. MEC ONE never invents an admission number.

## 4. Enquiry capture

Phase 1 integrates six channels. Enquiries from every other channel are still captured, because an officer logs them by hand with their source in one action. Priorities: **Must** = phase 1 cannot launch without it, **Should** = phase 1 if time allows, **Could** = nice to have.

### 4.1 Phase 1 channels

| Channel | How it reaches MEC ONE | Capture |
| --- | --- | --- |
| School website | Separate enquiry and application forms for pre-school, primary, junior and senior, with campaign tags and the page or advert that referred them | Automatic |
| Email | MEC ONE reads the admissions mailbox. A new sender becomes a lead, a known sender is threaded onto their record, and replies go out from the same address | Automatic |
| Telephone | The officer logs the call in about 10 seconds: number, time and a typed summary | Officer |
| Walk-in and open day | Entered on a reception tablet in under a minute, working offline. Each open day or outreach event has its own form and QR code | Officer or visitor |
| QR codes (print, banners, church, matatu) | A unique QR code and short link per placement opens the web form tagged with that placement | Automatic |
| Parent referral | Each current parent has a referral code, and an enquiry carrying it is attributed to them | Automatic |

### 4.2 Other channels

| Channel | Phase 1 handling | Later |
| --- | --- | --- |
| Facebook, Instagram | Logged by hand with source | Integrate through Meta Business Suite |
| WhatsApp | Logged by hand with source | Integrate, opened last, once owners and the response clock are working |
| TikTok adverts | Logged by hand with source | Integrate instant-form leads |
| SMS, web chat | Logged by hand with source | Integrate |
| TikTok organic, X, YouTube | Logged by hand with source | Stay manual |
| LinkedIn | Not used: it serves hiring, not admissions | Future HR module |

### 4.3 Requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| CAP-01 | Website forms per section (pre-school, primary, junior, senior), each asking only what that section needs, with fields validated as they are typed so a phone number is never recorded wrong. | Must |
| CAP-02 | A part-finished form is saved as an enquiry as soon as a name and phone number are entered. The consent notice appears before the first field. | Must |
| CAP-03 | Web forms record campaign tags (UTM), click identifiers from Facebook, TikTok and Google, the referrer and the landing page, and keep them on the lead through to enrolment. | Must |
| CAP-04 | Pages viewed before the enquiry (section pages, fee page, calendar) are recorded, only for visitors who accepted tracking cookies. | Should |
| CAP-05 | MEC ONE reads the admissions mailbox. A new sender creates a lead, a known sender’s message is threaded onto their record, and replies are sent from the same address. | Must |
| CAP-06 | Call quick-log in about 10 seconds: phone number, time, direction, section and a typed summary. | Must |
| CAP-07 | Reception tablet capture of walk-ins in under a minute. It works offline, syncs when the connection returns, and creates no duplicates on sync. | Must |
| CAP-08 | Each open day or outreach event has its own form and QR code, so registrations, attendance and resulting enquiries are attributed to that event. | Must |
| CAP-09 | Marketing creates a named QR placement (for example “Banner, Ngong Road, Jan 2027”) and gets a unique QR code and short link that open the form tagged with that placement. | Must |
| CAP-10 | Every current parent has a referral code. An enquiry carrying a code is attributed to that parent, so the school can thank them. | Must |
| CAP-11 | “Log as enquiry” for any channel that is not integrated: the officer picks the channel and source and enters the contact in under 30 seconds. | Must |
| CAP-12 | Every lead has a mandatory channel and specific source. The first source is never overwritten, and later touches are stored as additional touches. | Must |
| CAP-13 | Consent is recorded at every entry point in the consent ledger (section 11). | Must |
| CAP-14 | Spam protection on web forms (rate limiting and a CAPTCHA). | Must |
| CAP-15 | Bulk import from Excel or CSV with column mapping, duplicate check and a preview before commit. | Should |

**Acceptance:** a test enquiry through each of the six channels appears in MEC ONE within 5 minutes, with the correct channel, source and consent record, a named owner and a running response clock. A hand-logged Facebook enquiry shows Facebook as its source.

## 5. Family and lead profiles

The family is the main record. Each child seeking a place is an **application** with its own section, grade, intake and stage, so one family can have one child at Offer issued and another still New. Matching is what decides whether the rest works: a mother who emails on Monday and walks in on Saturday is one lead, not two.

| ID | Requirement | Priority |
| --- | --- | --- |
| FAM-01 | Family record with one or more guardians, each with name, relationship, phone numbers, email, preferred channel, preferred language (English or Kiswahili) and estate. One guardian is the primary contact. | Must |
| FAM-02 | One or more children per family: name, date of birth, gender, current school and current grade. Religion and health are asked only on the application form, under DPA-08. Disciplinary information is not collected at all. | Must |
| FAM-03 | Each child has one application per intake: section (pre-school, primary, junior, senior), grade sought, intake year and term, stage, owner and admission number once enrolled. | Must |
| FAM-04 | One timeline on the family record showing every email, call, note, visit, document, stage change, owner change and handover note, newest first, filterable by type. | Must |
| FAM-05 | Duplicate detection when a lead is created or synced. Phone numbers are normalised to one form at the door (0722…, +254722… and 254722… are the same number). Strong signals: phone, email. Moderate: child’s name and date of birth. Weak: name and estate. Likely matches are shown to the officer side by side. | Must |
| FAM-06 | Merges are proposed, never silent. An officer confirms each merge, which keeps all children, applications and history, is logged, and can be reversed for 30 days. | Must |
| FAM-07 | Flags: sibling at MEC, returning family (enquired before), staff child, alumni parent, plus custom tags. | Must |
| FAM-08 | Custom fields (text, number, date, dropdown, yes or no) on family, guardian, child and application, added by admins without code. | Should |
| FAM-09 | Search by guardian name, phone, email, estate, child name, intake or application reference, with results in under 1 second. | Must |
| FAM-10 | Saved list views with filters (section, grade, intake, stage, source, owner, tag, last contact) and column choice. | Must |
| FAM-11 | Every application gets a readable reference, for example MEC-2027-0142. This is not the admission number, which comes only from OnlineSMIS. | Must |

## 6. Pipeline, assignment, tasks and escalation

The pipeline tracks applications, not families. A lead with no owner and no clock is just a note, so every open application always has a named owner, a next action and a running response clock.

### 6.1 Pipeline

| ID | Requirement | Priority |
| --- | --- | --- |
| PIP-01 | Stages: New, Contacted, Qualified, Application started, Application complete, Interview or assessment, Offer issued, Accepted, Enrolled. Exits: Waitlisted and Lost. Stage names and colours are configurable; the order and types are fixed in phase 1. | Must |
| PIP-02 | A board view by stage that officers work from, plus a list view. Both filter by section, grade, intake, source, owner and tag. | Must |
| PIP-03 | One service owns every stage move. A stage cannot be skipped or edited directly, and entry rules apply (for example, Offer issued needs an assessment result and verified documents). | Must |
| PIP-04 | Moving to Lost requires a reason from a configurable list (fees, distance, a place elsewhere, no response, not eligible, other with a note). | Must |
| PIP-05 | Every stage change is time-stamped and attributed, and shows on the timeline, for funnel and time-in-stage reporting. | Must |
| PIP-06 | Capacity per grade and intake is entered by the school each term. A place is reserved when an offer is issued and released when the offer lapses or is declined. | Must |
| PIP-07 | Waitlisted applications are kept in order per grade and intake, and an officer is prompted when a reserved place is released. | Must |
| PIP-08 | A Lost or Waitlisted application can be reopened, keeping its history. Lost families are listed for approach again at the next intake. | Must |
| PIP-09 | Offer expiry: each offer carries an expiry date, and the officer is reminded before it lapses. | Must |

### 6.2 Assignment

| ID | Requirement | Priority |
| --- | --- | --- |
| ASN-01 | Every new lead gets a named owner within seconds, by section and by rota. | Must |
| ASN-02 | Siblings and returning families go to the officer who already owns the family. | Must |
| ASN-03 | Manual reassignment, single or bulk, with a reason. The new owner is notified. | Must |
| ASN-04 | A short handover note travels with every change of owner, so a parent never has to explain themselves twice. | Must |
| ASN-05 | Out-of-office cover: new leads for an officer marked away go to a named cover. | Should |

### 6.3 Tasks, response clock and escalation

| ID | Requirement | Priority |
| --- | --- | --- |
| TSK-01 | A response clock starts on every new lead, with a first-response target set per channel (for example, hours on email, same day for a walk-in follow-up). Targets are set by the school. | Must |
| TSK-02 | Every open application has a next action with a date. Completing a task prompts for the next one, and an application cannot be left without one. | Must |
| TSK-03 | Tasks have type (call, email, meeting, other), due date and time, owner, linked application and outcome on completion. | Must |
| TSK-04 | Stage-based task templates, for example “Application started” creates a follow-up in 2 days if the form is still incomplete. | Must |
| TSK-05 | Working hours and Kenyan public holidays are configurable, and the clock pauses outside them. | Must |
| TSK-06 | Reminders to the owner before a task is due. | Must |
| TSK-07 | Escalation before breach: a lead approaching its response target is raised to the Head of Admissions before it is missed, not after. | Must |
| TSK-08 | Stalled leads: an application untouched for a set number of days (default 7) returns to the top of the owner’s list with a reason. | Must |
| TSK-09 | “My queue” home screen: messages waiting a reply, today’s tasks, overdue tasks, today’s visits and new leads. | Must |

## 7. Communication

Nothing sends itself. Every message to a family is drafted by an officer or by a sequence, waits in an approval queue, and leaves only when a person releases it. In phase 1 the outbound channel is email, plus calls logged by officers. WhatsApp and SMS sending arrive when those channels are integrated, on the same queue and rules.

| ID | Requirement | Priority |
| --- | --- | --- |
| COM-01 | Approval queue: every outbound message (reply, acknowledgement, reminder, sequence step, bulk send) sits in a queue until a person releases it. Releasing is fast: a list, a glance, a tap. Bulk sends are released by the Head of Admissions. | Must |
| COM-02 | One conversation view per family: every email, call log and hand-logged message from other channels on one screen, in order. | Must |
| COM-03 | Email from the record through the admissions address, with templates and merge fields. Replies thread back to the family. | Must |
| COM-04 | Template library owned by the school: small, versioned, in English and Kiswahili, with the changing fields clearly marked. No officer writes fee or policy wording from memory. | Must |
| COM-05 | Templates are labelled service (about an enquiry or application the family started) or marketing (for example an open-day invitation). Marketing templates only go to guardians with marketing consent. | Must |
| COM-06 | Quiet hours: nothing leaves MEC ONE between 9 PM and 7 AM or on a public holiday, unless a person deliberately overrides it. Messages released in quiet hours wait until 7 AM. | Must |
| COM-07 | Short sequences: at most five touches (for example thank-you, prospectus, open-day invitation, document reminder, deadline notice). Any reply from the family stops the sequence at once. Each step still goes through the approval queue. | Must |
| COM-08 | One way out: a parent can stop all messages with one word or one link, honoured on every channel at once, permanently, and visible on the record so no officer can undo it by accident. | Must |
| COM-09 | Call logging: direction, outcome (answered, no answer, busy, wrong number), notes and next step, with click-to-call from the record on a phone. | Must |
| COM-10 | Response-time tracking: time from the family’s first contact to staff’s first human response, stored per lead and per channel. | Must |
| COM-11 | Suggested replies are drafts for an officer, never sent automatically, so the school can say truthfully that a person read and sent every word. | Could |

## 8. Visits, applications, documents and enrolment

A visit is the strongest signal a family gives, so booking and confirming visits must be fast. Applications are saved as they are filled, and documents are collected against a checklist so nothing blocks an offer late in the process.

### 8.1 Visits and assessments

| ID | Requirement | Priority |
| --- | --- | --- |
| VIS-01 | Book a campus tour, meeting or assessment from the application, choosing date, time, type and staff host. | Must |
| VIS-02 | Admissions calendar (day, week, month) with slots that have a capacity, filterable by host and type. | Must |
| VIS-03 | A confirmation on booking, and a reminder 24 hours before, by email through the approval queue. | Must |
| VIS-04 | Mark attended, no-show or rescheduled on arrival. | Must |
| VIS-05 | Record assessment results per child: areas, score or grade, assessor comments and recommendation (admit, admit with support, not admitted). | Must |
| VIS-06 | Sync bookings to staff Google or Outlook calendars. | Should |
| VIS-07 | Self-booking link: families pick an available tour slot themselves. | Should |

### 8.2 Applications

| ID | Requirement | Priority |
| --- | --- | --- |
| APP-01 | Online application form per section on the website, validated as it is filled. | Must |
| APP-02 | Part-finished applications are saved, and the family can resume from a secure link sent by email. | Must |
| APP-03 | Starting the form moves the application to Application started. Submitting every required field and document moves it to Application complete. | Must |
| APP-04 | Officers can fill in an application on the family’s behalf after a walk-in or call. | Must |
| APP-05 | Application fields are configurable per section by an admin. | Should |

### 8.3 Documents

| ID | Requirement | Priority |
| --- | --- | --- |
| DOC-01 | Documents are uploaded by the family through the application link, or by staff (PDF, JPG, PNG; up to 10 MB each). | Must |
| DOC-02 | Configurable document types. Defaults: birth certificate, report forms, immunisation record and photographs. | Must |
| DOC-03 | Each document has a verification status (pending, verified, rejected with a reason), and each stage has a checklist of required documents. | Must |
| DOC-04 | A nudge to the family listing what is missing, drafted to the approval queue. | Must |
| DOC-05 | Documents are stored encrypted and visible only to permitted roles. Every view and download is logged. | Must |
| DOC-06 | Offer letters are generated from a template as a PDF and saved to the application. | Must |

### 8.4 Offer and enrolment

| ID | Requirement | Priority |
| --- | --- | --- |
| ENR-01 | Issuing an offer reserves the place (PIP-06), generates the offer letter, sets an expiry date and drafts the offer email for release. | Must |
| ENR-02 | Acceptance is recorded with its date and method. Whether the acceptance fee was paid is recorded by the officer; payment itself happens outside MEC ONE. | Must |
| ENR-03 | Enrolment: the officer creates the learner in OnlineSMIS and enters the admission number in MEC ONE, which validates its format. MEC ONE never generates an admission number. | Must |
| ENR-04 | An accepted application with no admission number yet stays Accepted and is flagged until the number is entered. | Must |

## 9. Admissions reports

Nine reports ship with phase 1. They prove the system is working and are the ones management will ask for first. MEC has no enquiry records today, so year 1 of these reports produces the baseline, and targets are set in year 2.

### 9.1 Reports

| ID | Report | What it answers | Audience |
| --- | --- | --- | --- |
| RPT-01 | Enquiries by source, section and week | Where demand comes from and when. Every figure clicks through to the list behind it | Head of Admissions, Marketing, Leadership |
| RPT-02 | Conversion by stage | Of 100 enquiries, how many apply, are offered, accept and enrol, and the stage where most are lost | Head of Admissions, Leadership |
| RPT-03 | Admissions by section and grade | Intake against capacity across pre-school, primary, junior and senior, so a filling year group shows before it is full | Head of Admissions, Leadership |
| RPT-04 | Outstanding follow-ups | What is overdue, by officer, oldest first: a work list, not just a chart | Head of Admissions, officers |
| RPT-05 | First-response time | By channel and by officer, with targets missed | Head of Admissions |
| RPT-06 | Lost enquiries by reason | Fees, distance, a place elsewhere, no response, by section and source | Head of Admissions, Leadership |
| RPT-07 | Activity feed | Every enquiry, reply, offer and enrolment as it happens | Head of Admissions |
| RPT-08 | Weekly digest | One page every Monday morning: enquiries, conversion, response targets missed, offers outstanding. Emailed automatically to an internal list | Leadership, Head of Admissions |
| RPT-09 | Export | Every report to PDF for management or Excel for further work | All report users |

All reports filter by date range, intake, section, grade, channel, source and officer. Leadership sees aggregates only. Cost per lead and per enrolment, and year-on-year comparison, arrive with the Marketing and Executive Dashboard modules; campaign tags are captured from day one so they will report on history.

### 9.2 Metric definitions

| Metric | Definition |
| --- | --- |
| Enquiry (lead) | A new application created in the period, whatever its channel. A family asking about two children counts as two. |
| First response time | Working time from lead creation to the first human outbound call, email or logged reply by staff. |
| Response target missed | First response time greater than the target set for that channel. |
| Conversion rate | Applications that reached Enrolled divided by applications created, for the same intake. |
| Stage conversion | Applications that reached stage N+1 divided by those that reached stage N. |
| Time in stage | Median time between entering and leaving a stage. |
| Overdue follow-up | An open application whose next action date has passed. |
| Stalled | An open application with no activity for the configured number of days (default 7). |
| Attribution | First touch: the channel and source that created the lead. It is never overwritten; later touches are stored for later reporting. |

## 10. Users, security, audit and settings

Access follows least privilege: each role sees only what its job needs (section 2.1), and every sensitive action leaves a trace.

### 10.1 Users and authentication

| ID | Requirement | Priority |
| --- | --- | --- |
| USR-01 | Super Admin invites users by email, assigns one role, and can deactivate (never hard-delete) a user. Deactivated users' records are reassigned. | Must |
| USR-02 | Sign-in with email and password, or Google or Microsoft single sign-on. | Must |
| USR-03 | Two-factor authentication, mandatory for Super Admin and Head of Admissions, optional for others. | Must |
| USR-04 | Password policy (minimum 10 characters, breach check), lockout after 5 failed attempts, session timeout after 30 minutes idle. | Must |
| USR-05 | Field-level restriction: ID numbers, documents and internal notes are visible only to roles granted that permission. Religion and health answers are visible only as DPA-08 allows. Disciplinary data is never collected (FAM-02). | Must |

### 10.2 Audit log

| ID | Requirement | Priority |
| --- | --- | --- |
| AUD-01 | Log every record view, create, update, delete, merge, export, document view or download, message release, sign-in and permission change, with user, time, IP address, record and before and after values. | Must |
| AUD-02 | The audit log is append-only. Nobody, including Super Admin, can edit or delete entries. | Must |
| AUD-03 | Audit log searchable by user, record, action and date, and exportable by Super Admin. | Must |
| AUD-04 | Alerts on unusual activity, such as more than 200 records exported or viewed by one user in an hour. | Should |

### 10.3 Admin settings

| ID | Requirement | Priority |
| --- | --- | --- |
| SET-01 | Configure sections (pre-school, primary, junior, senior), grades, intakes (year and term), and capacity per grade entered each term. | Must |
| SET-02 | Configure pipeline stages, stage rules, lost reasons and stage task templates. | Must |
| SET-03 | Configure channels, sources, QR placements, events and parent referral codes. | Must |
| SET-04 | Configure versioned message templates in English and Kiswahili, each labelled service or marketing. | Must |
| SET-05 | Configure response targets per channel, working hours, quiet hours, public holidays, escalation thresholds, stalled-lead days and the assignment rota. | Must |
| SET-06 | Configure document types and checklists per stage. | Must |
| SET-07 | Branding: MEC logo, colours (purple #5422A8, blue #2457C5) and Poppins typeface on forms, emails and offer letters. | Must |
| SET-08 | Every settings change is recorded in the audit log. | Must |

## 11. Data protection (Kenya DPA 2019)

MEC ONE processes children's data, so it must be built to the [ODPC Guidance Note for the Education Sector](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-for-the-Education-Sector.pdf) and the [Data Protection Act 2019](https://www.odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf). The product requirements below support MEC's legal duties. They do not replace MEC's own policies or legal advice.

### 11.1 What the law asks of MEC

- MEC must be registered with the ODPC as a data controller. Registration is mandatory for educational institutions whatever their size.
- Children cannot consent for themselves. A parent or guardian consents, and the school should verify their authority.
- Families must be told at collection what is collected, why, who receives it, how long it is kept and their rights (duty to notify, section 29).
- Families can access, correct, delete, object to processing and get a portable copy of their data. Access requests are answered within 7 days.
- Personal data breaches are reported to the ODPC within 72 hours of discovery, and affected people are notified.
- Data is kept no longer than necessary, then securely destroyed.
- Privacy by design and default (section 41): collect only what is needed.
- Vendors that process data for MEC (hosting, WhatsApp, SMS, email) need written processor contracts.

### 11.2 Product requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| DPA-01 | Consent ledger per guardian: what was agreed (admissions service, marketing), when, on which channel, in what words (wording version) and how it was captured. It is append-only and cannot be back-dated. | Must |
| DPA-02 | Marketing is opt-in and service is not. The template library enforces the split (COM-05). | Must |
| DPA-03 | One word to stop (COM-08) is honoured on every channel at once, permanently, and shown on the record. | Must |
| DPA-04 | Privacy notice link on every form and in the first email to a family. Website tracking runs only after the visitor accepts a consent banner, and the choice is recorded and reversible. | Must |
| DPA-05 | Data subject request workflow: request type (access, correction, deletion, objection, portability), 7-day due date, owner and outcome. | Must |
| DPA-06 | One-click export of a family’s full data (JSON and PDF) for access and portability requests. | Must |
| DPA-07 | Retention with an end: unsuccessful enquiries and applications are deleted after the period the school sets, automatically. Anonymised counts are kept for reporting. | Must |
| DPA-08 | Children’s data minimised: only what admissions needs, and no disciplinary information (FAM-02). Decided 28 December 2026: the application form asks for religion (for religious studies) and health (for the child’s care), with the parent’s separate consent, stored encrypted, opened only by the Super Admin, the Head of Admissions and the family’s officer, and logged. | Must |
| DPA-09 | Access logged: reads of a family’s record are recorded, not only changes (AUD-01), so a complaint about who saw what can be answered. | Must |
| DPA-10 | Breach support: audit and access reports give who, what and when within hours, to meet the 72-hour ODPC deadline. | Must |
| DPA-11 | Hosting region and every sub-processor are listed in the admin settings, for MEC’s records and DPIA. | Must |

The school has also set two limits: MEC will not buy contact lists, and will not message a parent who has not approached the school. MEC ONE has no feature for importing purchased lists or cold messaging.

MEC should complete a Data Protection Impact Assessment before go-live, because the system processes children's data at scale.

## 12. Data model

The core chain is Family, then Child, then Application, and everything else hangs off the application or the family. The family record, the campaign tag (Source and Touch) and the consent ledger are built to the shape all six modules need, so a deferred module is a new screen, not a rebuild. This is the logical model; the developer chooses the table design.

| Entity | Key fields | Relationships |
| --- | --- | --- |
| Family | id, display name, primary guardian, flags, owner, status | Has many Guardians, Children, Activities |
| Guardian | id, name, relationship, phones (normalised +254), email, estate, preferred channel, language, referral code (if a current parent), opted-out flag | Belongs to Family; has many Consents |
| Child | id, name, date of birth, gender, current school, current grade | Belongs to Family; has many Applications |
| Application | id, reference (MEC-2027-0142), section, grade, intake, stage, owner, first channel and source, lost reason, admission number, offer expiry, created and closed dates | Belongs to Child; has many Stage Changes, Tasks, Visits, Documents, Touches |
| Stage Change | application, from, to, user, timestamp | Belongs to Application |
| Touch | application, channel, source, campaign tags, click identifiers, timestamp | Belongs to Application; the first touch is fixed |
| Activity | id, type (email, call, note, hand-logged message, system), direction, summary or body, outcome, user, timestamp | Belongs to Family; optionally to Application |
| Outbound Message | channel, template and version, body, status (draft, queued, released, sent, held for quiet hours, failed), drafted by, released by, times | Belongs to Family; the approval queue |
| Template | name, language, service or marketing, version, body with fields | Used by Outbound Messages |
| Sequence | steps (at most 5), stop-on-reply, enrolled applications | Creates Outbound Messages |
| Task | type, due at, owner, status, outcome | Belongs to Application |
| Handover Note | from owner, to owner, summary, timestamp | Belongs to Application |
| Visit | type (tour, meeting, assessment), slot, host, status, attendance | Belongs to Application |
| Assessment Result | areas, scores, assessor, recommendation | Belongs to Visit and Child |
| Document | type, file, verification status, rejection reason, uploaded by | Belongs to Application |
| Source | channel, name, campaign, QR placement or event, short link code, active dates | Has many Touches |
| Event | name, date, venue, capacity, QR code | Is a Source |
| Capacity | intake, term, grade, places, reserved, enrolled | Referenced by Applications |
| Consent | guardian, purpose, channel, wording version, given or withdrawn, timestamp | Belongs to Guardian; append-only |
| User and Role | name, email, role, status, 2FA, cover user | Owns Families, Applications, Tasks |
| Audit Entry | user, action (including reads), entity, before, after, IP, timestamp | Append-only |
| Data Request | guardian, type, received, due, owner, outcome | Belongs to Family |

Spend, campaigns and budgets (Marketing), alumni, school-wide circulars and leadership views are added by the deferred modules on top of these entities.

## 13. Integrations

Phase 1 needs only integrations MEC controls: its website, its admissions mailbox and its own devices. The Meta and WhatsApp setup should still start now, because business verification and template approval take days to weeks and the next channels depend on them.

### 13.1 Phase 1

| Integration | Purpose | Approach | Notes |
| --- | --- | --- | --- |
| MEC website | Section forms, applications, campaign tags, consent banner | Script or iframe embed served by MEC ONE | Needs access to the website CMS |
| Admissions mailbox | Read incoming mail and send replies from the same address | Google Workspace or Microsoft 365 (OAuth), plus a transactional sender for the weekly digest | Needs SPF, DKIM and DMARC on MEC’s domain |
| Reception tablet | Offline walk-in capture | Installable web app (PWA) with local storage and sync | Android tablet at reception |
| QR codes and short links | One per placement and event | Generated inside MEC ONE | No third party needed |
| Calendar | Visit sync for staff | Google Calendar or Microsoft Graph | Should |

### 13.2 OnlineSMIS, an optional extra

Phase 1 does not need OnlineSMIS: capacity is entered each term, and at enrolment the officer creates the learner in OnlineSMIS and types the admission number into MEC ONE. MEC ONE talks to a single student-system adapter with interchangeable drivers (MEC ONE’s own records, OnlineSMIS, or a file exchange), so adopting the integration later is a setting, not a rebuild.

| Exchange | What it would add |
| --- | --- |
| Read a learner by admission number | A current family recognised at once |
| Find learners by guardian phone | Sibling recognition across the whole school |
| Read class roll and stream counts | Places remaining kept current automatically |
| Create a learner at enrolment | Handover done automatically, admission number returned |

If OnlineSMIS cannot be reached at enrolment, the enrolment waits and is flagged. MEC ONE never invents an admission number.

### 13.3 Next channels

| Integration | Purpose | Lead time and notes |
| --- | --- | --- |
| Meta Business Suite (Facebook, Instagram) | Comments, Messenger and Instagram DMs, instant-form leads, advert references and spend | A business portfolio owned by MEC, not a staff profile; a system user for long-lived access; app review. Decide deliberately whether the Page inbox or MEC ONE owns replies |
| TikTok lead ads | Instant-form leads in real time | TikTok business account and webhook |
| SMS | Inbound short code and outbound reminders | Kenyan provider and a registered sender ID |
| Web chat | Widget on the website | Built in or third party |
| WhatsApp Business Platform | Two-way chat and templates | Dedicated number, Meta business verification, approved templates, a named inbox owner. Opened last |

All integrations log failures and retry, and the Super Admin sees an integration health page with the last successful sync for each.

## 14. Non-functional requirements

These set the quality bar: fast on Kenyan mobile networks, available during the admissions season, and secure enough for children's data.

| ID | Area | Requirement |
| --- | --- | --- |
| NFR-01 | Performance | Pages load in under 2 seconds on a 4G connection. Search returns in under 1 second. Dashboards load in under 3 seconds for 3 years of data. |
| NFR-02 | Scale | Handles at least 20,000 applications per year, 50 staff users and 30 concurrent users without degradation. |
| NFR-03 | Availability | 99.5% monthly uptime. Planned maintenance outside 7 AM to 8 PM Nairobi time. |
| NFR-04 | Backup and recovery | Daily encrypted backups kept 30 days, point-in-time recovery. Recovery point under 24 hours, recovery time under 4 hours. Restore tested each term. |
| NFR-05 | Security | TLS 1.2+ in transit, AES-256 at rest. OWASP Top 10 addressed. Penetration test before go-live. Secrets in a vault, never in code. |
| NFR-06 | Responsive UX | Works fully on phone, tablet and desktop browsers (Chrome, Safari, Edge, latest two versions). Officers can run their whole day from an Android phone, and the reception tablet works offline and syncs (CAP-07). |
| NFR-07 | Usability | A new officer can capture an enquiry, release a reply and book a visit after 1 hour of training. |
| NFR-08 | Accessibility | WCAG 2.1 AA for colour contrast, keyboard use and form labels. |
| NFR-09 | Localisation | Africa/Nairobi time zone, KES currency, +254 phone formatting, DD/MM/YYYY dates. English interface; Kiswahili message templates supported. |
| NFR-10 | Observability | Error tracking, uptime monitoring and alerts to the system owner. Integration failures alert within 15 minutes. |
| NFR-11 | Environments | Separate development, staging and production. Production data never copied to development without anonymisation. |
| NFR-12 | Branding | MEC purple #5422A8 and blue #2457C5, Poppins typeface, MEC logo on all family-facing output. |

## 15. Phasing and roadmap

Phase 1 is the admissions module on six channels, estimated at 3 to 4 months for one developer. The next channels come once the pipeline, owners and response clock are working. The deferred modules follow in the order the school’s spec recommends, and Alumni can start independently whenever the school wants it.

*Diagram: Phase 1 ships admissions on six channels; the rest builds on it (MEC ONE roadmap · phase 1 and what follows)*

Deferred modules follow the school's order. OnlineSMIS can be added at any point\
Phase 1 · Admissions module · 12 capabilities · Web, email, phone · Walk-in, QR, referral · Approval queue · 9 admissions reports\
Phase 2 · Next channels · Facebook, Instagram · TikTok lead ads · SMS, web chat · WhatsApp, opened last\
Phase 3 · Leadership, outreach · Executive Dashboard · School-wide comms · Marketing, campaigns · Cost per enrolment\
Phase 4 · Insight, community · Reports, analytics, BI · Alumni management · Parent portal · AI reply drafts

### 15.1 Phase 1 build milestones

Each milestone ends with a demo to the admissions team, so feedback arrives while changes are still cheap.

1. **Foundations:** project setup, authentication, roles and permissions, audit log including reads, admin settings (sections, grades, intakes, capacity, stages, sources).
2. **Capture and profiles:** families, guardians, children, applications, phone normalisation, duplicate proposals and merge, call quick-log, “log as enquiry”, reception tablet with offline sync.
3. **Website and email:** section forms and applications with part-finished saving, campaign tags, QR placements, events, referral codes, admissions mailbox reading and threading.
4. **Pipeline and tasks:** board and list views, stage service and rules, assignment by section and rota, handover notes, response clock, escalation before breach, stalled leads, capacity held at offer, waitlist.
5. **Messaging, visits and documents:** approval queue, templates in English and Kiswahili, quiet hours, sequences, stop word, visit calendar, assessments, document verification, offer letters, admission number entry.
6. **Reports and go-live:** the nine reports and the weekly digest, consent ledger and DPA tools, security hardening, user acceptance testing and go-live.

Start Meta business verification, the choice of a dedicated WhatsApp number and the OnlineSMIS vendor request during milestone 1. Phase 1 does not depend on them, but phase 2 and the optional integration do, and each takes weeks.

## 16. Success metrics and acceptance

Phase 1 succeeds if admissions runs entirely in MEC ONE within one full intake cycle and the operating measures below hold. MEC has no enquiry records today, so conversion has no honest target in year 1: year 1 produces the baseline, and conversion targets are set in year 2 against it.

| Metric | Year 1 target | Measured by |
| --- | --- | --- |
| Enquiries recorded in MEC ONE | 100%, including hand-logged channels (spot-checked monthly) | RPT-01 and monthly audit |
| Applications with a known source | 95% or more | RPT-01 |
| First response within target | 90% or more | RPT-05 |
| Open applications with a dated next action | 100% (enforced by TSK-02) | RPT-04 |
| Closed applications with a lost reason | 100% (enforced by PIP-04) | RPT-06 |
| Outbound messages released by a person | 100% (enforced by COM-01) | Audit log |
| Staff adoption | Every admissions officer active daily; no admissions on personal phones | Activity logs |
| Management reporting | Weekly digest read each Monday; monthly report produced from MEC ONE | Head of Admissions sign-off |
| Conversion baseline | Measured for every section by the end of year 1 | RPT-02 |

### 16.1 Go-live checklist

- [ ] All Must requirements pass user acceptance testing with the admissions team
- [ ] Section forms live on the website; admissions mailbox connected; reception tablet set up
- [ ] Template library in English and Kiswahili reviewed and approved by the school
- [ ] Capacity entered for the coming intake; response targets and quiet hours configured
- [ ] DPIA completed, privacy notice and consent banner published, retention period set, ODPC registration confirmed
- [ ] Penetration test passed and backups restore-tested
- [ ] Staff trained (1 hour per officer) and a named system owner in place

## 17. Open questions and assumptions

The answers to these questions change the configuration, not the design. Each has a working assumption so the build can start now.

| Question | Working assumption | Owner |
| --- | --- | --- |
| Should service messages (acknowledgements, visit reminders) go out automatically, or wait in the approval queue like everything else? | Everything waits in the queue, as the school’s spec requires | Head of Admissions |
| What are the first-response targets per channel, and the working hours? | Email within 4 working hours; walk-in and phone follow-up the same day; Monday to Friday 8 AM to 5 PM, Saturday 8 AM to 1 PM | Head of Admissions |
| How many staff will use MEC ONE, and in which roles? | About 5 to 10 users | MEC admissions |
| How do current parents get their referral codes without OnlineSMIS? | Codes generated in MEC ONE from a parent list the school imports, and sent by email | Communications and ICT Officer |
| Should visit reminders go by SMS in phase 1, even though SMS is a phase 2 channel? | Email only in phase 1 | Head of Admissions |
| How long are unsuccessful enquiries and applications kept? | 24 months after the intake, then deleted | MEC, with legal advice |
| Is MEC registered with the ODPC? | Yes, to be confirmed before go-live | MEC leadership |
| Which dedicated number becomes the WhatsApp admissions line (phase 2)? | A new number, not one signed in to the WhatsApp Business app | MEC leadership |
| Will the OnlineSMIS vendor provide an API? | Unknown; phase 1 does not depend on it | Communications and ICT Officer |
| Where will MEC ONE be hosted? | A reputable cloud region with a signed processor agreement, recorded in the DPIA | Matiyas |

Already answered by the school: the student system is OnlineSMIS, the sections are pre-school, primary, junior and senior, and there are no existing enquiry records to import.
