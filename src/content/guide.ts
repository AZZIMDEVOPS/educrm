import type { UserRole } from "@/server/auth/rbac";

/**
 * Text of the in-app guide. The guide must describe only what the running version does:
 * - a module still being built has status "building", and its text says what it will do;
 * - when it is released, set status to "live", check each step against the screen,
 *   and set `href` if it has its own page.
 * tests/guide.test.ts checks that no role is sent to a page it cannot open.
 */
export type GuideStatus = "live" | "building" | "planned";

export interface GuideHowTo {
  title: string;
  /** Only needed when fewer roles can do this than can use the module. */
  roles?: UserRole[];
  steps: string[];
}

export interface GuideModule {
  id: string;
  title: string;
  status: GuideStatus;
  roles: UserRole[];
  /** Page the "Open" button goes to. */
  href?: string;
  summary: string;
  howTos: GuideHowTo[];
  goodToKnow?: string[];
}

const ADMINS: UserRole[] = ["super_admin", "head_of_admissions"];
const ADMISSIONS: UserRole[] = [...ADMINS, "admissions_officer"];
export const ALL_ROLES: UserRole[] = [...ADMISSIONS, "front_office", "marketing", "leadership"];

export const GUIDE_INTRO = [
  "PREMIUM EDUCATIONAL INSTITUTION CRM is the admissions system for Moi Educational Centre. It keeps every enquiry in one place, from the first call, visit, email or web form until the child is enrolled.",
  "Each family has one record and one member of staff who looks after it. PREMIUM EDUCATIONAL INSTITUTION CRM shows that person who is waiting for a reply, what is due today, and which places are left.",
];

export const GUIDE_PRINCIPLES = [
  "Emails to parents wait for a person to release them. PREMIUM EDUCATIONAL INSTITUTION CRM writes drafts but does not send them by itself.",
  "Possible duplicate families are pointed out, never joined without a person deciding.",
  "The first place a family heard of the school is kept and never overwritten.",
  "Opening a family record is logged, along with changes to it.",
  "Religion and health answers belong only in their own part of the application form. Do not write them in notes, tasks or emails. Disciplinary information does not belong in PREMIUM EDUCATIONAL INSTITUTION CRM.",
];

export const GUIDE_ROLES: Record<UserRole, { does: string; firstLook: string[] }> = {
  super_admin: {
    does: "Runs the whole system: everything the Head of Admissions can do, plus staff accounts and QR codes.",
    firstLook: [
      "Open Dashboard to see how the intake is going.",
      "Open Settings and look through its tabs.",
      "Open QR codes and make one for a poster.",
    ],
  },
  head_of_admissions: {
    does: "Sees every family, assigns them to officers, joins duplicates, sorts incoming emails, and sets places and rules.",
    firstLook: [
      "Open Dashboard, then click a figure to see the families behind it.",
      "Open Pipeline and move one application to its next stage.",
      "Add a made-up family with New enquiry.",
      "Open that family and use Change owner to hand it to an officer.",
      "Open Settings, then Places per grade.",
    ],
  },
  admissions_officer: {
    does: "Looks after their own families: calls, emails, visits, documents, and moving applications forward. Can see unassigned families but not change them.",
    firstLook: [
      "Open New enquiry and add a made-up phone call.",
      "Open My day to see what needs you first.",
      "Open the family, log a call and set the next step.",
      "Open Pipeline to see your applications by stage.",
    ],
  },
  front_office: {
    does: "Records visitors and callers at reception. Sees only the families they added, with fewer details.",
    firstLook: [
      "Open New enquiry and record a made-up walk-in.",
      "Choose Reception tablet to see the full-screen version for the front desk.",
      "Open Families to see what you have recorded.",
    ],
  },
  marketing: {
    does: "Sees where enquiries come from and makes QR codes. Does not open family records.",
    firstLook: [
      "Open Dashboard to see enquiries by source.",
      "Open QR codes, make one, and scan it with your phone.",
    ],
  },
  leadership: {
    does: "Sees totals on the Dashboard and exports reports. Does not see families or children by name.",
    firstLook: [
      "Open Dashboard and choose an intake.",
      "Choose Export, then PDF for management.",
    ],
  },
  hr_officer: {
    does: "Manages the HR Dashboard: hiring pipelines, onboarding checklists, staff directory, leave tracking, performance logs, compliance vault, and workforce analytics.",
    firstLook: [
      "Open HR Dashboard to review active candidates and onboarding checklists.",
      "Check Leave & Self-Service for pending requests.",
      "Review the Compliance Vault for expiring staff documents.",
    ],
  },
};

export const GUIDE_MODULES: GuideModule[] = [
  {
    id: "enquiry-form",
    title: "Public enquiry form",
    status: "live",
    roles: ALL_ROLES,
    href: "/enquire",
    summary:
      "The page parents use to ask about a place. It works on a phone and needs no account. What they send arrives in PREMIUM EDUCATIONAL INSTITUTION CRM with an owner and a reply deadline.",
    howTos: [
      {
        title: "Try the form as a parent",
        steps: [
          "Open the form and choose a section, for example Primary.",
          "Enter a made-up name and phone number, and tick that the school may contact you.",
          "Choose a grade and term, or Not sure yet.",
          "Send it. The next screen shows a reference number and what happens next.",
        ],
      },
      {
        title: "See the enquiry arrive",
        roles: ADMISSIONS,
        steps: [
          "Open My day. If it was assigned to you, it is under Answer these first.",
          "Or open Families and search for the name or reference.",
        ],
      },
    ],
    goodToKnow: [
      "If a parent agrees to be contacted, then stops after giving their name and phone number, the enquiry is still saved and marked Part finished.",
      "A parent can ask about another child without typing their own details again.",
      "After sending an enquiry with a grade and term, the parent can go straight on to the application form.",
    ],
  },
  {
    id: "new-enquiry",
    title: "New enquiry",
    status: "live",
    roles: [...ADMISSIONS, "front_office", "marketing"],
    href: "/new-enquiry",
    summary:
      "For phone calls, walk-ins, open days and anything else that did not arrive by itself.",
    howTos: [
      {
        title: "Record a call or visit",
        steps: [
          "Choose how they reached us, then type the phone number.",
          "If PREMIUM EDUCATIONAL INSTITUTION CRM may already know the family, choose Same family or Different family.",
          "Fill in the parent, the child, the grade wanted and the intake.",
          "Read the consent statement aloud and tick that they agreed.",
          "Check the When you save box, which shows who will look after the family, then save.",
        ],
      },
      {
        title: "Add a brother or sister",
        steps: ["Choose Save and add another child. The parent's details stay filled in."],
      },
      {
        title: "Use a tablet at reception",
        steps: [
          "Choose Reception tablet at the top of the page.",
          "If the internet drops, keep going. Enquiries are saved on the tablet and sent when it is back.",
          "Choose Exit tablet mode when you finish.",
        ],
      },
    ],
    goodToKnow: [
      "A new family goes to the officer for that section with the fewest open applications. A family we already know stays with its owner.",
    ],
  },
  {
    id: "my-day",
    title: "My day",
    status: "live",
    roles: ADMISSIONS,
    href: "/my-day",
    summary:
      "A daily to-do list: parents waiting for a first reply, follow-ups that are due, emails to release and today's visits.",
    howTos: [
      {
        title: "Answer a new enquiry",
        steps: [
          "Start at the top of Answer these first, which has the closest deadline.",
          "Choose Call, ring the parent, then choose what happened and save.",
          "If the parent wrote by email, choose Reply. You can also call if there is a phone number.",
        ],
      },
      {
        title: "Finish a follow-up",
        steps: [
          "Find it under Follow-ups and choose Done, set next step.",
          "Write what happened, then choose the next step and its date.",
        ],
      },
      {
        title: "Mark a visitor as arrived",
        steps: ["Under Visits today, choose Arrived. It is available from 30 minutes before the visit."],
      },
      {
        title: "See the whole team's work",
        roles: ADMINS,
        steps: ["Use Filter by owner at the top to choose the whole team, one officer, or Unassigned."],
      },
    ],
    goodToKnow: [
      "The reply clock counts working hours only. It pauses at night, on public holidays and when the office is closed.",
      "The clock stops when someone reaches the parent, by phone, in person or with a released email. A call with no answer does not stop it.",
    ],
  },
  {
    id: "families",
    title: "Families and family records",
    status: "live",
    roles: [...ADMISSIONS, "front_office"],
    href: "/families",
    summary:
      "One record per family: guardians, children, consent, calls, emails, visits, documents and every change, in one history.",
    howTos: [
      {
        title: "Find a family",
        steps: [
          "Search by name, phone, email, estate, child or reference.",
          "Narrow the list with the intake, section, stage, owner and source filters.",
          "To use the same filters again, choose Save current view.",
        ],
      },
      {
        title: "Log a call or add a note",
        roles: ADMISSIONS,
        steps: [
          "Open the family and choose Log a call or Add a note.",
          "For a call, choose the outcome and write what was agreed.",
          "Set the next step, so the family is not forgotten.",
        ],
      },
      {
        title: "Hand a family to another officer",
        roles: ADMINS,
        steps: [
          "Open the family and choose Change owner.",
          "Choose the new owner and write a handover note, so the parent need not repeat themselves.",
        ],
      },
      {
        title: "Join two records of the same family",
        roles: ADMINS,
        steps: [
          "Open one of them and choose Compare / merge.",
          "Check both side by side, and tick only the parents and children who are the same person.",
          "Confirm. You can undo a merge for 30 days.",
        ],
      },
      {
        title: "Ask for two records to be joined",
        roles: ["admissions_officer"],
        steps: [
          "Open the family, choose Compare / merge and find the other record.",
          "Give a reason and send the request. The Head of Admissions decides.",
        ],
      },
      {
        title: "Mark a sibling, alumni or staff family",
        roles: ADMISSIONS,
        steps: [
          "Open the family, find Flags and tags and choose Edit.",
          "Tick what applies: Sibling at MEC, Alumni parent, Staff child or Returning family. You can add which child, or who studied here and when.",
          "Add your own tags if they help, then save.",
          "If PREMIUM EDUCATIONAL INSTITUTION CRM suggests a flag, it says why. Choose Add this flag if it is right.",
          "To list these families, use the flag filter in Families or the tag filter in Pipeline.",
        ],
      },
      {
        title: "Record that a parent wants no more messages",
        roles: ADMISSIONS,
        steps: [
          "Open the family, find Consent and choose Record stop-all request.",
          "Choose the guardian and how they asked, then confirm. An officer cannot undo this.",
        ],
      },
    ],
  },
  {
    id: "application-form",
    title: "Online application form",
    status: "live",
    roles: ADMISSIONS,
    href: "/apply",
    summary:
      "Parents apply on the website and can stop and finish later with a private link. Each child's section of the family record shows how far the form is, and you can also fill it in for them.",
    howTos: [
      {
        title: "Give a family the form",
        steps: [
          "Open the family and find Application form under the child. The grade and intake must be chosen first.",
          "Choose Email link to draft an email with the link. It goes out once it is released in My day.",
          "Or choose Copy link and send it yourself. Send it only to that family.",
        ],
      },
      {
        title: "Fill it in for a parent",
        steps: [
          "With the parent on the phone or beside you, choose Fill in for the family.",
          "Answer the questions and add any documents. The form saves as you go.",
          "Read the statement to the parent, tick that they agreed, enter their name and send.",
        ],
      },
      {
        title: "Check a form that arrived",
        steps: [
          "The owner gets an alert and a task in My day.",
          "Choose View answers on the child. The history lists what changed on the record, and any phone, email or name to check with the parent.",
          "To see religion and health, choose Show at the end of the answers.",
          "Check the documents under Documents. The family sees the reason when you reject one, and can add it again with the same link.",
        ],
      },
      {
        title: "Let a family correct a sent form",
        steps: ["Choose Reopen for changes, then copy or email the link again."],
      },
      {
        title: "Choose the questions",
        roles: ADMINS,
        steps: [
          "Open Settings, Clocks and rules, and find Application form questions.",
          "For each section, set a question to Required, Optional or Not asked, then save.",
        ],
      },
    ],
    goodToKnow: [
      "Starting the form moves the child to Application started. Sending it with every document needed before the interview moves them to Application complete.",
      "A parent can send the form with documents missing. The stage moves by itself when the last one is added.",
      "The link works for 30 days after the family last used it. Turn off link stops it at once.",
      "A parent's phone, email or name already on the record is never changed by the form. A difference is noted in the history.",
      "A form begun on the website shows only what the parent typed there, never details the school already holds.",
      "If that form is for another child of a family on record, a new contact detail or second parent is noted in the history to check, not added. Its link is not emailed by itself.",
      "When you copy or email the link of such a form for the first time, a new link is made and the one the visitor had stops working.",
      "The questions follow the school's own application form.",
      "Religion and health are asked only if the parent agrees to it separately. They are stored encrypted and stay out of lists, the dashboard and the history. Only the Super Admin, the Head of Admissions and the family's own officer can open them, and each opening is logged.",
      "If a parent takes back that agreement, reopen the form so the box can be unticked. That deletes the answers.",
    ],
  },
  {
    id: "visit-calendar",
    title: "Visit calendar",
    status: "live",
    roles: ADMISSIONS,
    href: "/visits",
    summary:
      "Every campus tour, admissions meeting and child assessment by day, week or month, with the places left at each visiting time.",
    howTos: [
      {
        title: "See who is coming",
        steps: [
          "Open Visits and choose Day, Week or Month.",
          "Use the filters to see one type of visit or one host.",
          "In the week or month, choose a day to open it.",
        ],
      },
      {
        title: "Book a family into a visiting time",
        steps: [
          "Find a visiting time with places left and choose Book a family.",
          "Search for the family, choose the child, then choose Book visit.",
          "A confirmation email is drafted for you to release. If the parent has no email, you get a task to call them.",
        ],
      },
      {
        title: "Record who came",
        steps: [
          "Open the day. From 30 minutes before the visit, choose Arrived beside the family.",
          "If they do not come, choose No-show once the start time has passed.",
        ],
      },
      {
        title: "Add visiting times",
        roles: ADMINS,
        steps: [
          "Choose Add visiting times, then the type, date, times and number of places.",
          "Choose a host, or leave it to be chosen when booking.",
          "To repeat it, choose every week or every day the school is open, and the last date. Closed days and holidays are left out.",
        ],
      },
      {
        title: "Change or close a visiting time",
        roles: ADMINS,
        steps: [
          "Choose Change on the visiting time to edit its places, host or note.",
          "Choose Close to new bookings to stop more families being added. Those already booked keep their place.",
          "Remove appears only when nobody is booked.",
        ],
      },
    ],
    goodToKnow: [
      "Tours and meetings count families, so brothers and sisters share one place. Assessments count children.",
      "A full visiting time takes no more families. Cancelling or rescheduling a visit frees its place.",
      "If the host already has another family at that time, the visit is still booked and a message tells you.",
      "Officers see that another officer's visit takes a place, but not the family's name, unless they are the host.",
      "On a phone, open the calendar from Visits today in My day.",
    ],
  },
  {
    id: "visits-documents",
    title: "Visits, assessments and documents",
    status: "live",
    roles: [...ADMISSIONS, "front_office"],
    href: "/families",
    summary:
      "Each child's section of the family record holds their school visits, assessment results and admission documents.",
    howTos: [
      {
        title: "Book a visit",
        roles: ADMISSIONS,
        steps: [
          "Open the family, find the child and choose + Book visit.",
          "Choose campus tour, admissions meeting or child assessment.",
          "Under When, choose a visiting time with places left, or Another date and time.",
          "Save. A confirmation email is drafted for you to release. If the parent has no email, you get a task to call them.",
        ],
      },
      {
        title: "Record an assessment result",
        roles: ADMISSIONS,
        steps: [
          "Choose + Record assessment on the child.",
          "Enter the area scores or an overall summary, choose a recommendation and save.",
        ],
      },
      {
        title: "Upload a document",
        steps: [
          "Open the family, find Documents under the child and choose Upload.",
          "Choose a PDF, JPG or PNG of 10 MB or less.",
        ],
      },
      {
        title: "Check a document",
        roles: ADMISSIONS,
        steps: [
          "Choose View, then Verify, or Reject with a reason. The family can read the reason on their application form.",
        ],
      },
    ],
    goodToKnow: [
      "Documents are stored encrypted. Older versions are kept when a file is replaced.",
      "Reception can upload documents but cannot open them.",
    ],
  },
  {
    id: "pipeline",
    title: "Pipeline",
    status: "live",
    roles: ADMISSIONS,
    href: "/pipeline",
    summary:
      "Every application by stage: New, Contacted, Qualified, Application started, Application complete, Interview or assessment, Offer issued, Accepted and Enrolled.",
    howTos: [
      {
        title: "Move an application forward",
        steps: [
          "Drag the card one stage to the right, or choose Move stage.",
          "Fill in anything it asks for, such as the grade or the offer expiry date.",
          "Confirm. If something is missing, a message says what to add first.",
        ],
      },
      {
        title: "Make an offer",
        steps: [
          "Record the child's assessment result and make sure the required documents are verified.",
          "Move the application to Offer issued and set the expiry date. This holds a place.",
          "PREMIUM EDUCATIONAL INSTITUTION CRM makes the offer letter and drafts the email. Check both, then release it.",
        ],
      },
      {
        title: "Enrol a child",
        steps: [
          "When the family accepts, move to Accepted, with the date and how they accepted.",
          "Create the learner in OnlineSMIS.",
          "Move to Enrolled and type the admission number from OnlineSMIS.",
        ],
      },
      {
        title: "Use the waitlist, or close an application",
        steps: [
          "Choose Move stage on the card, then the Waitlist or Mark as Lost option.",
          "Lost needs a reason, which feeds the Dashboard.",
          "To bring one back later, choose Reopen.",
        ],
      },
      {
        title: "Move an application back a stage",
        roles: ADMINS,
        steps: ["Choose Move stage, then the option to move back, and give a reason."],
      },
      {
        title: "Sort the social feed",
        roles: ADMINS,
        steps: [
          "Choose Social feed, next to Board and List. Each comment and message has a lead score and the reasons for it.",
          "Clear leads are already in the pipeline at New, with an owner. Under To review, choose Add to pipeline or Not a lead.",
          "If it may be a family you know, choose Add to that family instead.",
          "For LinkedIn, or a page that is not connected, choose Add by hand and paste what the person wrote.",
        ],
      },
      {
        title: "Answer a lead from social media",
        steps: [
          "Open the family record. The comment or message is in the history.",
          "Choose Reply on, answer on the page itself, and ask for a phone number.",
          "Come back and choose I have replied. This stops the response clock.",
        ],
      },
    ],
    goodToKnow: [
      "Stages cannot be skipped.",
      "Nothing is posted or sent to social media from here.",
      "Social media text that did not become a lead is deleted after 30 days.",
      "An offer that passes its expiry date lapses and its place is released. It can be extended if a place is still free.",
      "PREMIUM EDUCATIONAL INSTITUTION CRM never makes up admission numbers.",
    ],
  },
  {
    id: "messages",
    title: "Emails to parents",
    status: "live",
    roles: ADMISSIONS,
    href: "/my-day",
    summary:
      "Write to parents from the family record, in English or Kiswahili. Every email waits in Messages to release until a person approves it.",
    howTos: [
      {
        title: "Write an email",
        steps: [
          "Open the family and choose Write a message.",
          "Choose the guardian, the language and a template, or write without one.",
          "Choose Save to release queue. Nothing has been sent yet.",
        ],
      },
      {
        title: "Release an email",
        steps: [
          "In My day, find Messages to release.",
          "Read it, choose Edit if it needs changes, then choose Release.",
          "In quiet hours it waits and goes out when they end.",
        ],
      },
    ],
    goodToKnow: [
      "On this version emails go to a test outbox. Parents receive nothing.",
      "Quiet hours start as 9 PM to 7 AM and public holidays. The Head of Admissions can change them in Settings.",
      "Emails have a stop link. Once a parent uses it, no more emails go to that address.",
    ],
  },
  {
    id: "emails-to-sort",
    title: "Emails to sort",
    status: "live",
    roles: ADMINS,
    href: "/emails-to-sort",
    summary:
      "Emails from parents join the right family by themselves when PREMIUM EDUCATIONAL INSTITUTION CRM recognises them. The ones it is unsure about wait here.",
    howTos: [
      {
        title: "Match an email to a family",
        steps: [
          "Open Needs matching and read the email.",
          "Choose Attach to this family if the suggestion is right, or search for another family.",
          "If it is someone new, choose Make this an enquiry.",
          "If it is not about admissions, choose Dismiss.",
        ],
      },
      {
        title: "Check what was filtered out",
        steps: ["Open Filtered to see newsletters, automatic replies and similar, in case one was a parent."],
      },
      {
        title: "File an attachment",
        steps: [
          "Open the family, find the email in its history and preview the attachment.",
          "Choose File as document, then the child and the type of document.",
        ],
      },
    ],
    goodToKnow: [
      "The school's real admissions mailbox is not connected yet. Only test emails arrive here.",
      "Attachments are not scanned for viruses, so open only what you expect.",
    ],
  },
  {
    id: "dashboard",
    title: "Dashboard and reports",
    status: "live",
    roles: ALL_ROLES.filter((r) => r !== "front_office"),
    href: "/dashboard",
    summary:
      "Shows how the intake is going. What you see depends on your role, and can include enquiries each week, where families come from, how far they get and places left.",
    howTos: [
      {
        title: "Read the Dashboard",
        steps: ["Choose an intake and a section at the top. Everything below follows that choice."],
      },
      {
        title: "See the families behind a figure",
        roles: ADMISSIONS,
        steps: ["Click a figure or a bar to open the list of those families."],
      },
      {
        title: "Export a report",
        roles: [...ADMINS, "marketing", "leadership"],
        steps: ["Choose Export, then PDF for management or Excel workbook."],
      },
      {
        title: "Follow what is happening now",
        roles: ADMINS,
        steps: ["Open the Activity feed tab to see enquiries, replies, offers and enrolments as they happen."],
      },
    ],
    goodToKnow: [
      "Officers see figures for their own families.",
      "Marketing and Leadership see totals only, and small numbers are hidden so that no family can be identified.",
    ],
  },
  {
    id: "qr-codes",
    title: "QR codes",
    status: "live",
    roles: ["super_admin", "marketing"],
    href: "/qr-codes",
    summary:
      "Make one code per banner, flyer or matatu. Scanning it opens the enquiry form, and enquiries are counted under that place on the Dashboard.",
    howTos: [
      {
        title: "Make a QR code",
        steps: [
          "Write where it will be, for example Banner, Ngong Road, Jan 2027.",
          "Choose Create QR code, then download the image for your designer.",
        ],
      },
      {
        title: "Stop using a code",
        steps: ["Choose Retire. Printed copies still open the form and are still counted."],
      },
    ],
    goodToKnow: ["Codes made on this test version are for trying out only. Do not print them."],
  },
  {
    id: "referral-codes",
    title: "Parent referrals",
    status: "live",
    roles: ADMISSIONS,
    summary:
      "Current parents can share a personal code or link. Enquiries that use it are credited to them.",
    howTos: [
      {
        title: "Give one parent a code",
        steps: [
          "Open the family record and choose Create referral code beside the guardian.",
          "Copy the link and share it with them.",
        ],
      },
      {
        title: "Import current parents from Excel",
        roles: ADMINS,
        steps: [
          "Open Families, then Referral codes, and choose a file under Import current parents.",
          "Choose which columns hold the name, phone and email.",
          "Check the preview, then import. No message is sent to anyone.",
          "Choose Download all codes to get the list with everyone's code.",
        ],
      },
    ],
    goodToKnow: ["On this test version, import made-up parents only."],
  },
  {
    id: "data-requests",
    title: "Data requests",
    status: "live",
    roles: ADMINS,
    href: "/data-requests",
    summary:
      "Parents have the right to see, correct, delete or take away their data, and to object to its use. Each request is recorded here with a date 7 days after it arrived.",
    howTos: [
      {
        title: "Record a request",
        roles: ["super_admin"],
        steps: [
          "Choose Record a request and find the family. You can also start from Data requests on the family record.",
          "Choose who is asking, what they are asking for, how it arrived and on which date.",
          "Save. The next screen lists what to do.",
        ],
      },
      {
        title: "Give a parent a copy of their data",
        roles: ["super_admin"],
        steps: [
          "Open the request and record how you checked who is asking.",
          "Choose Download everything. The ZIP holds a PDF, a JSON file for other systems, and the documents.",
          "Read it before you give it to the parent. PREMIUM EDUCATIONAL INSTITUTION CRM does not send it.",
          "Under Close the request, write what was done and choose Close request.",
        ],
      },
      {
        title: "Follow the requests",
        steps: ["Open Data requests. The one due soonest is at the top, and Closed shows how each one ended."],
      },
    ],
    goodToKnow: [
      "The Head of Admissions can read requests. Only a Super Admin records them, downloads data and closes them.",
      "The download covers the whole family, including the other parent's details.",
      "It includes application form answers, with religion and health where the parent agreed to give them. Check that you are sending it to the right person.",
      "Closing a deletion request deletes nothing. PREMIUM EDUCATIONAL INSTITUTION CRM cannot delete a family's data yet.",
    ],
  },
  {
    id: "settings",
    title: "Settings",
    status: "live",
    roles: ADMINS,
    href: "/settings",
    summary: "The school's own rules. Changes here are recorded in the audit log.",
    howTos: [
      {
        title: "Set the places in each grade",
        steps: [
          "Open Places per grade and choose the intake.",
          "Type the places for each grade and save. Offers stop when a grade is full.",
        ],
      },
      {
        title: "Change working hours, reply targets or holidays",
        steps: ["Open Clocks and rules, change what you need and save each part."],
      },
      {
        title: "Choose which documents are needed",
        steps: ["In Clocks and rules, find Document rules and choose the stage each one is needed before."],
      },
      {
        title: "Edit or approve an email template",
        steps: [
          "Open Messaging & templates and choose Edit. Saving makes a new version.",
          "Choose Approve once the school agrees with the wording.",
        ],
      },
      {
        title: "Add or remove staff",
        roles: ["super_admin"],
        steps: [
          "Open Users and roles, choose Add staff member and give them a role.",
          "When someone leaves, choose Deactivate and choose who takes over their families.",
        ],
      },
      {
        title: "See who did what",
        steps: ["Open Audit log and filter by email or action."],
      },
    ],
  },
  {
    id: "account",
    title: "Your account",
    status: "live",
    roles: ALL_ROLES,
    href: "/account",
    summary: "Change your password and set up two-factor sign-in.",
    howTos: [
      {
        title: "Change your password",
        steps: ["Enter your current password, then the new one twice. Your other devices are signed out."],
      },
      {
        title: "Set up two-factor sign-in",
        steps: [
          "Choose Set up 2FA and scan the code with an authenticator app on your phone.",
          "Type the 6-digit code. You will be asked for a new one each time you sign in.",
        ],
      },
    ],
    goodToKnow: [
      "The Super Admin and Head of Admissions must use two-factor sign-in.",
      "You are signed out after 30 minutes without activity.",
      "On the test site, the login page lists demo accounts by role. Pick one to go straight in. To try another role, sign out and pick again.",
      "Demo accounts are shared, so they cannot change either setting.",
    ],
  },
  {
    id: "sequences",
    title: "Follow-up sequences",
    status: "live",
    roles: ADMISSIONS,
    summary:
      "A short series of emails for a family that has gone quiet. PREMIUM EDUCATIONAL INSTITUTION CRM drafts each one when it is due, and a person releases every email.",
    howTos: [
      {
        title: "Start one",
        steps: [
          "Open the family, choose Start follow-up sequence on the child, choose the sequence and guardian, read every step and date, then start.",
        ],
      },
      {
        title: "Release a step",
        steps: [
          "When it is due it appears in My day under Messages to release. The next step is counted from the day this one is sent.",
        ],
      },
      {
        title: "Skip or stop",
        steps: [
          "Choose Cancel on the draft, then Skip this step or Stop the sequence. Or choose Stop sequence on the child.",
        ],
      },
      {
        title: "Set up sequences",
        roles: ADMINS,
        steps: ["Open Settings, Messaging & templates, then Follow-up sequences."],
      },
    ],
    goodToKnow: [
      "It stops by itself when the parent replies, answers a call, visits, or asks for no more emails, or when an email address fails.",
      "One sequence per child at a time.",
    ],
  },
  {
    id: "weekly-digest",
    title: "Monday digest",
    status: "live",
    roles: [...ADMINS, "leadership"],
    summary:
      "A one-page email each Monday at 7:00 AM with last week's enquiries, how far families get, reply targets missed, offers waiting for an answer and places left.",
    howTos: [
      {
        title: "Read it",
        roles: ["head_of_admissions", "leadership"],
        steps: [
          "Open the email called Admissions digest. The large number is last week's new enquiries.",
          "Choose Open the Dashboard to see the figures as they are now.",
        ],
      },
      {
        title: "Preview it, or check that it went out",
        roles: ADMINS,
        steps: [
          "Open Settings, then Messaging & templates, and find Monday digest.",
          "Choose Preview with today's figures. This sends nothing.",
          "Under Last digest, check that each person's copy was sent.",
        ],
      },
    ],
    goodToKnow: [
      "It goes to every active Leadership and Head of Admissions account. The Super Admin can preview it but does not get it.",
      "It shows the same figures as the Dashboard for the default intake, at the time printed in the email.",
      "It holds no names, and small counts of offers and missed targets show as Fewer than 5.",
      "It is the one email PREMIUM EDUCATIONAL INSTITUTION CRM sends without a person releasing it, because it never goes to parents.",
      "While PREMIUM EDUCATIONAL INSTITUTION CRM is being tested, it reaches a real inbox only if the address is one of the tester emails and a mailbox is connected. All other copies go to the test outbox in Settings.",
    ],
  },
  {
    id: "bulk-email",
    title: "Emails to many families",
    status: "live",
    roles: ADMINS,
    href: "/bulk-email",
    summary:
      "Send one template email to a chosen group of families — filtered by intake, section, grade, stage, first source, family flags or tags — in English and Kiswahili by each guardian's language. Head of Admissions and Super Admin only.",
    howTos: [
      {
        title: "Preview and release a bulk email",
        steps: [
          "Open Bulk email in the menu.",
          "Choose an approved template and tick the audience filters you want.",
          "Press Preview audience & message to see the real merge fields, how many families will receive it, and how many are left out and why.",
          "Press Create draft, then use the separate Release button that confirms the exact recipient count.",
        ],
      },
      {
        title: "Cancel unsent emails",
        steps: [
          "Open Bulk email and find the active batch.",
          "Press Cancel remaining and enter a short reason. Emails already sent stay in each family's history.",
        ],
      },
    ],
    goodToKnow: [
      "Stopped addresses, bounced addresses, merged records and guardians without an email are always left out. Each email address receives at most one copy.",
      "Marketing templates go only to guardians with active marketing consent, and consent and stop status are checked again right before each email sends.",
      "Released batches send in small groups (default 40 every 15 minutes) during allowed hours only; quiet hours and public holidays apply.",
      "Every bulk email carries a one-click stop link, appears in the family's history once sent, and goes only to tester emails while PREMIUM EDUCATIONAL INSTITUTION CRM is being tested. The rest go to the test outbox.",
    ],
  },
  {
    id: "live-email",
    title: "The school's real mailbox",
    status: "live",
    roles: ADMINS,
    summary:
      "Connects PREMIUM EDUCATIONAL INSTITUTION CRM to the school's admissions mailbox — Hostinger, any public IMAP/SMTP server, Google Workspace (Gmail API OAuth), or Microsoft 365 (Microsoft Graph). Super Admins configure it under Settings > Mailbox. Passwords, client secrets and tokens are stored encrypted and never shown back to the browser.",
    howTos: [
      {
        title: "Connect a mailbox (Super Admin only)",
        steps: [
          "Open Settings, then Mailbox.",
          "Choose Hostinger, Other IMAP/SMTP, Google Workspace, or Microsoft 365 and enter the details.",
          "Press Save mailbox settings, then Test connection to check sign-in for both sending and receiving (this sends nothing).",
          "Use Send test email to send one test message to one of the tester emails.",
        ],
      },
      {
        title: "Choose who gets real email while testing (Super Admin only)",
        roles: ["super_admin"],
        steps: [
          "Open Settings, then Mailbox, and find Tester emails.",
          "Type one full email address and choose Add tester. It counts from the next email sent.",
          "To stop, choose the bin beside the address.",
        ],
      },
      {
        title: "Check sending and receiving status",
        steps: [
          "Open Settings > Mailbox (Super Admin) or Settings > Messaging & templates (Head of Admissions).",
          "Check the sending mode, whether receiving is on or off, the last successful check and any error.",
        ],
      },
    ],
    goodToKnow: [
      "Real sending is switched on or off in the server's environment file only (EMAIL_DELIVERY_MODE), not from the screen. With nothing connected, PREMIUM EDUCATIONAL INSTITUTION CRM stays on the test outbox and fake inbox.",
      "Receiving is read-only: PREMIUM EDUCATIONAL INSTITUTION CRM never deletes, moves or marks mail in the mailbox. On first connection — or after changing provider or mailbox address — it starts from now rather than importing old mail.",
      "Outside production, only emails from tester addresses (plus bounce notices for our own emails) are imported. Our own outbound mail and staff accounts are ignored.",
      "Live sending in production stays locked until school go-live. Disconnect wipes all stored secrets immediately.",
    ],
  },
  {
    id: "later-modules",
    title: "Later modules",
    status: "planned",
    roles: ALL_ROLES,
    summary:
      "The school's specification also covers WhatsApp enquiries, marketing campaigns and alumni. These come after admissions, and their order is not agreed yet.",
    howTos: [],
  },
];

/** Guide section for the page someone is on, so the Guide link opens at the right place. */
const SECTION_BY_PATH: Array<[prefix: string, id: string]> = [
  ["/my-day", "my-day"],
  ["/pipeline", "pipeline"],
  ["/families", "families"],
  ["/visits", "visit-calendar"],
  ["/new-enquiry", "new-enquiry"],
  ["/emails-to-sort", "emails-to-sort"],
  ["/bulk-email", "bulk-email"],
  ["/dashboard", "dashboard"],
  ["/qr-codes", "qr-codes"],
  ["/referral-codes", "referral-codes"],
  ["/data-requests", "data-requests"],
  ["/settings", "settings"],
  ["/account", "account"],
];

export function guideHrefFor(pathname: string): string {
  const match = SECTION_BY_PATH.find(([p]) => pathname === p || pathname.startsWith(`${p}/`));
  return match ? `/guide#${match[1]}` : "/guide";
}
