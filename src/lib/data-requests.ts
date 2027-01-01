/** Data requests under the Kenya Data Protection Act (DPA-05), shared by the screens and the server. */
export type DataRequestType = "access" | "correction" | "deletion" | "objection" | "portability";
export type DataRequestStatus = "open" | "in_progress" | "completed" | "rejected";

export const DATA_REQUEST_DUE_DAYS = 7;

export const DATA_REQUEST_TYPES: Array<{
  key: DataRequestType;
  label: string;
  /** What the parent is asking for. */
  meaning: string;
  /** What the person handling it does. */
  steps: string[];
  includesExport: boolean;
  needsIdentityCheck: boolean;
}> = [
  {
    key: "access",
    label: "See their data",
    meaning: "The parent wants to know what the school holds about them and their children.",
    steps: [
      "Check who is asking.",
      "Download the family's data and read it before it leaves the school.",
      "Give it to the parent. PREMIUM EDUCATIONAL INSTITUTION CRM does not send it.",
    ],
    includesExport: true,
    needsIdentityCheck: true,
  },
  {
    key: "portability",
    label: "Get a copy to take elsewhere",
    meaning: "The parent wants their data in a form that another school or system can read.",
    steps: [
      "Check who is asking.",
      "Download the family's data and read it before it leaves the school.",
      "Give it to the parent. PREMIUM EDUCATIONAL INSTITUTION CRM does not send it.",
    ],
    includesExport: true,
    needsIdentityCheck: true,
  },
  {
    key: "correction",
    label: "Correct their data",
    meaning: "Something the school holds is wrong or out of date.",
    steps: [
      "Check who is asking.",
      "Open the family record and correct the details.",
      "Tell the parent, then close the request.",
    ],
    includesExport: false,
    needsIdentityCheck: true,
  },
  {
    key: "deletion",
    label: "Delete their data",
    meaning: "The parent wants the school to remove what it holds.",
    steps: [
      "Check who is asking.",
      "Agree with the school what must be kept and why.",
      "PREMIUM EDUCATIONAL INSTITUTION CRM does not delete family records yet, and closing this request removes nothing. Write down what was agreed.",
    ],
    includesExport: false,
    needsIdentityCheck: true,
  },
  {
    key: "objection",
    label: "Stop using their data",
    meaning: "The parent objects to how the school uses their data, for example for messages.",
    steps: [
      "If they want no more messages, open the family record and record a stop-all request.",
      "Tell the parent what has stopped, then close the request.",
    ],
    includesExport: false,
    needsIdentityCheck: false,
  },
];

export const RECEIVED_VIA = [
  { key: "email", label: "Email" },
  { key: "telephone", label: "Phone call" },
  { key: "in_person", label: "In person" },
  { key: "letter", label: "Letter" },
  { key: "other", label: "Another way" },
] as const;

export type ReceivedVia = (typeof RECEIVED_VIA)[number]["key"];

export function dataRequestType(key: DataRequestType) {
  return DATA_REQUEST_TYPES.find((t) => t.key === key)!;
}

export function isOpenRequest(status: DataRequestStatus): boolean {
  return status === "open" || status === "in_progress";
}

/** Words and tone for the deadline, or for how the request ended. */
export function dataRequestPill(r: {
  status: DataRequestStatus;
  daysLeft: number;
}): { tone: "done" | "on_track" | "due_soon" | "overdue"; label: string } {
  if (r.status === "completed") return { tone: "done", label: "Completed" };
  if (r.status === "rejected") return { tone: "on_track", label: "Declined" };
  const n = Math.abs(r.daysLeft);
  const days = `${n} ${n === 1 ? "day" : "days"}`;
  if (r.daysLeft < 0) return { tone: "overdue", label: `${days} overdue` };
  if (r.daysLeft === 0) return { tone: "due_soon", label: "Due today" };
  return { tone: r.daysLeft <= 2 ? "due_soon" : "on_track", label: `${days} left` };
}
