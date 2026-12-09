import { buildSyntheticSignalPublicationPreview } from "../../src/signals/synthetic-publication-preview.mjs";

const base = {
  dataClass: "SYNTHETIC",
  status: "VERIFIED",
  pipConventionId: "SYNTHETIC_PIP_V1",
  evidenceRefs: ["synthetic:fixture:only"],
};

const events = [
  { ...base, eventId: "S3000-RR1", signalId: "3000", kind: "RR_REACHED", rrLevel: 1, resultPips: 10, occurredAtUtc: "2026-12-09T09:00:00.000Z" },
  { ...base, eventId: "S3001-SL", signalId: "3001", kind: "STOP_LOSS_REACHED", resultPips: -25, occurredAtUtc: "2026-12-09T09:02:00.000Z" },
  { ...base, eventId: "S3000-RR4", signalId: "3000", kind: "RR_REACHED", rrLevel: 4, resultPips: 45, occurredAtUtc: "2026-12-09T09:08:00.000Z" },
  { ...base, eventId: "S3000-LATER-SL", signalId: "3000", kind: "STOP_LOSS_REACHED", resultPips: -20, occurredAtUtc: "2026-12-09T09:12:00.000Z" },
  { ...base, eventId: "S3002-EXCURSION", signalId: "3002", kind: "FAVORABLE_EXCURSION", resultPips: 10, occurredAtUtc: "2026-12-09T09:15:00.000Z" },
  { ...base, eventId: "S3003-LARGE-LOSS", signalId: "3003", kind: "STOP_LOSS_REACHED", resultPips: -85, occurredAtUtc: "2026-12-09T09:20:00.000Z" },
  { ...base, eventId: "S3004-EXACT-30", signalId: "3004", kind: "RR_REACHED", rrLevel: 2, resultPips: 30, occurredAtUtc: "2026-12-09T09:25:00.000Z" },
  { ...base, eventId: "S3005-EXACT-40", signalId: "3005", kind: "STOP_LOSS_REACHED", resultPips: -40, occurredAtUtc: "2026-12-09T09:30:00.000Z" },
];

const preview = buildSyntheticSignalPublicationPreview(events);
process.stdout.write(JSON.stringify(preview, null, 2) + "\n");
