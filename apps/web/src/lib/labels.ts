import type { Connection } from './types';

export const RAIL_LABEL: Record<string, string> = {
  airwallex: 'Airwallex sandbox',
  increase: 'Increase sandbox',
  wise: 'Wise sandbox',
  cashfree: 'Cashfree sandbox',
  mock: 'Mock bank',
};
export const railLabel = (id: string): string => RAIL_LABEL[id] ?? id;

/** Rails that can pay each currency. */
export const RAIL_OPTIONS: Record<string, string[]> = {
  GBP: ['wise', 'airwallex', 'mock'],
  EUR: ['wise', 'airwallex', 'mock'],
  USD: ['increase', 'airwallex', 'mock'],
  INR: ['cashfree', 'mock'],
};

export const PROVIDER_LABEL: Record<string, string> = {
  xero: 'Xero',
  qbo: 'QuickBooks Online',
  files: 'File upload',
  forward: 'Forwarding address',
  airwallex: 'Airwallex',
  increase: 'Increase',
  wise: 'Wise',
  cashfree: 'Cashfree',
  mock: 'Mock bank',
  email: 'Email',
  slack: 'Slack',
};
export const providerLabel = (p: string): string => PROVIDER_LABEL[p] ?? p;

export const CONN_STATUS: Record<Connection['status'], [string, string]> = {
  connected: ['ok', 'Connected'],
  not_connected: ['mu', 'Not connected'],
  error: ['no', 'Error'],
};

export const PACK_LABEL: Record<string, string> = {
  IN: 'IN pack: TDS, GST, PAN, IFSC, MSME, Form 15CA/CB',
};
