import cors from "cors";
import express from "express";
import helmet from "helmet";
import { z } from "zod";

const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json());

const connections = [
  { id: "conn-1", provider: "HubSpot", accountExternalId: "hub-123", status: "connected" },
  { id: "conn-2", provider: "Stripe", accountExternalId: "acct_123", status: "reauth_required" }
];
const runs = [
  { id: "run-1", connectionId: "conn-1", status: "SUCCEEDED", cursor: "cur-20", logs: ["128 contacts synced"] },
  { id: "run-2", connectionId: "conn-2", status: "FAILED", cursor: "evt-4", logs: ["429 from provider, retry scheduled"] }
];
const conflicts: unknown[] = [];

app.get("/health", (_req, res) => res.json({ ok: true, service: "third-party-integration-sync-hub" }));
app.get("/api/connections", (_req, res) => res.json(connections));
app.get("/api/sync-runs", (_req, res) => res.json(runs));

app.post("/api/connections/:connectionId/sync", (req, res) => {
  const run = { id: `run-${runs.length + 1}`, connectionId: req.params.connectionId, status: "QUEUED", cursor: null, logs: ["manual sync queued"] };
  runs.push(run);
  res.status(202).json(run);
});

app.post("/webhooks/:provider", (req, res) => {
  const input = z.object({ eventId: z.string(), resource: z.string(), externalId: z.string(), payload: z.record(z.unknown()) }).parse(req.body);
  res.status(202).json({ accepted: true, provider: req.params.provider, idempotencyKey: input.eventId });
});

app.post("/api/conflicts", (req, res) => {
  const conflict = { id: `conf-${conflicts.length + 1}`, ...z.object({ resource: z.string(), localId: z.string(), externalId: z.string(), payload: z.record(z.unknown()) }).parse(req.body) };
  conflicts.push(conflict);
  res.status(201).json(conflict);
});

app.listen(process.env.PORT ?? 4039, () => console.log("Integration Sync Hub API listening"));
