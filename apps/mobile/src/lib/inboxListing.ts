import type { InboxFile } from './deviceTools';

export interface InboxListing {
  files: InboxFile[];
  snapshot?: string;
  total?: number;
}

// Do not send the legacy boolean: older hosts would ignore the extra field
// and clear the current folder without comparing the confirmed receipts.
export function inboxClearBody(listing: InboxListing | undefined) {
  if (!listing || typeof listing.snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(listing.snapshot)
    || typeof listing.total !== 'number' || !Number.isSafeInteger(listing.total) || listing.total < listing.files.length) return;
  return { confirm: 'snapshot', snapshot: listing.snapshot } as const;
}
