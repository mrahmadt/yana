import { z } from 'zod';

// Anonymous analytics: Settings, This server, Analytics.

export const AnalyticsSettingsSchema = z.object({ on: z.boolean() });

export type AnalyticsView = {
  on: boolean;
  // The month of the last report, such as 2026-12; null when none was sent.
  sentMonth: string | null;
  // The report as it would be sent now.
  report: Record<string, unknown>;
};
