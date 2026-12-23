import type { z } from 'zod';
import { syncedSettingsSchema } from '../../../../packages/core/src/settings';

/**
 * The account's settings as the site uses them. The server still sends and accepts `symbolReveal`, a
 * setting the site no longer has: older open tabs and stored copies hold it. It is dropped here.
 */
export const settingsSchema = syncedSettingsSchema.omit({ symbolReveal: true }).strip();
export type SyncedSettings = z.infer<typeof settingsSchema>;
