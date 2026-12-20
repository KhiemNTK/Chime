export const reportReasons = {
  harassment: "Harassment",
  spam: "Spam",
  threat: "Threats",
  other: "Other",
} as const;

export type ReportReason = keyof typeof reportReasons;
export type ReportStatus = "open" | "resolved" | "dismissed";
export type ReportAction = "remove" | "dismiss";

interface ReportPerson {
  _id: string;
  username?: string;
  displayName?: string;
}

export interface MessageReport {
  _id: string;
  reporterId: ReportPerson;
  senderId: ReportPerson;
  reason: ReportReason;
  details?: string;
  evidence: { content: string; hadAttachment: boolean; revision: number };
  status: ReportStatus;
  createdAt: string;
  decision?: {
    action: ReportAction;
    actorId: ReportPerson;
    note: string;
    decidedAt: string;
  };
}
