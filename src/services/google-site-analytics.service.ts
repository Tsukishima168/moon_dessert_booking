import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { google } from 'googleapis';
import { createAdminClient } from '@/lib/supabase-admin';

type AnalyticsRange = '7d' | '28d' | '90d';

interface ServiceAccountCredentials {
  client_email?: string;
  private_key?: string;
  project_id?: string;
}

interface SiteEventRollupRow {
  site: string | null;
  event_type: string | null;
  total: number | string | null;
  tracked_users: number | string | null;
  site_tracked_users: number | string | null;
  latest_at: string | null;
}

export interface SiteAnalyticsRow {
  key: string;
  label: string;
  hostname: string;
  supabaseSite: string;
  ga4: {
    activeUsers: number;
    sessions: number;
    screenPageViews: number;
    eventCount: number;
  };
  searchConsole: {
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
    error?: string;
  };
  supabase: {
    eventCount: number;
    trackedUsers: number;
    latestEventAt: string | null;
    topEvents: Array<{
      eventType: string;
      count: number;
    }>;
    error?: string;
  };
}

export interface SiteAnalyticsResponse {
  range: AnalyticsRange;
  startDate: string;
  endDate: string;
  ga4PropertyId: string;
  credentials: {
    ga4: boolean;
    searchConsole: boolean;
  };
  sites: SiteAnalyticsRow[];
  errors: string[];
}

const DEFAULT_GA4_PROPERTY_ID = '526838967';
// 五站都在同一個網域資源底下，用網址篩出各站。
const SEARCH_CONSOLE_PROPERTY = 'sc-domain:kiwimu.com';

const SITE_CONFIGS = [
  {
    key: 'kiwimu-com',
    label: 'Kiwimu / MBTI',
    hostname: 'kiwimu.com',
    supabaseSite: 'kiwimu',
  },
  {
    key: 'shop-kiwimu-com',
    label: 'Shop',
    hostname: 'shop.kiwimu.com',
    supabaseSite: 'shop',
  },
  {
    key: 'passport-kiwimu-com',
    label: 'Passport',
    hostname: 'passport.kiwimu.com',
    supabaseSite: 'passport',
  },
  {
    key: 'gacha-kiwimu-com',
    label: 'Gacha',
    hostname: 'gacha.kiwimu.com',
    supabaseSite: 'gacha',
  },
  {
    key: 'map-kiwimu-com',
    label: 'Map',
    hostname: 'map.kiwimu.com',
    supabaseSite: 'map',
  },
] as const;

export async function getGoogleSiteAnalytics(range: AnalyticsRange): Promise<SiteAnalyticsResponse> {
  const { startDate, endDate } = getDateRange(range);
  const ga4PropertyId = process.env.GA4_PROPERTY_ID || process.env.GOOGLE_GA4_PROPERTY_ID || DEFAULT_GA4_PROPERTY_ID;
  const sites: SiteAnalyticsRow[] = SITE_CONFIGS.map((site) => ({
    key: site.key,
    label: site.label,
    hostname: site.hostname,
    supabaseSite: site.supabaseSite,
    ga4: {
      activeUsers: 0,
      sessions: 0,
      screenPageViews: 0,
      eventCount: 0,
    },
    searchConsole: {
      clicks: 0,
      impressions: 0,
      ctr: 0,
      position: 0,
    },
    supabase: {
      eventCount: 0,
      trackedUsers: 0,
      latestEventAt: null,
      topEvents: [],
    },
  }));

  const errors: string[] = [];
  const credentials = readServiceAccountCredentials();

  if (!credentials) {
    errors.push('還沒設定 Google 服務帳號，所以沒有流量與搜尋數據。');
  } else {
    try {
      await fillGa4Metrics(sites, ga4PropertyId, startDate, endDate, credentials);
    } catch (error) {
      errors.push(`讀不到流量數據：${toSafeErrorMessage(error)}`);
    }
    await fillSearchConsoleMetrics(sites, startDate, endDate, credentials);
  }

  try {
    await fillSupabaseEventMetrics(sites, startDate, endDate);
  } catch (error) {
    errors.push(`讀不到會員互動紀錄：${toSafeErrorMessage(error)}`);
    for (const site of sites) {
      site.supabase.error = toSafeErrorMessage(error);
    }
  }

  return {
    range,
    startDate,
    endDate,
    ga4PropertyId,
    credentials: {
      ga4: !!credentials,
      searchConsole: !!credentials && sites.every((site) => !site.searchConsole.error),
    },
    sites,
    errors,
  };
}

async function fillSupabaseEventMetrics(
  sites: SiteAnalyticsRow[],
  startDate: string,
  endDate: string,
) {
  const admin = createAdminClient();
  const start = `${startDate}T00:00:00.000Z`;
  const end = new Date(`${endDate}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 1);

  const { data, error } = await admin
    .rpc('get_site_event_rollup', {
      p_start: start,
      p_end: end.toISOString(),
    });

  if (error) throw error;

  const rollupRows = (data || []) as SiteEventRollupRow[];
  const bySite = new Map<string, SiteEventRollupRow[]>();
  for (const row of rollupRows) {
    const site = String(row.site || '');
    const rows = bySite.get(site) || [];
    rows.push(row);
    bySite.set(site, rows);
  }

  for (const site of sites) {
    const rows = bySite.get(site.supabaseSite) || [];
    const sortedRows = [...rows].sort((a, b) => readMetric(b.total) - readMetric(a.total));

    site.supabase = {
      eventCount: rows.reduce((sum, row) => sum + readMetric(row.total), 0),
      trackedUsers: rows.reduce((sum, row) => Math.max(sum, readMetric(row.site_tracked_users)), 0),
      latestEventAt: rows.reduce<string | null>((latest, row) => {
        const value = typeof row.latest_at === 'string' ? row.latest_at : null;
        if (!value) return latest;
        if (!latest || value > latest) return value;
        return latest;
      }, null),
      topEvents: sortedRows.slice(0, 4).map((row) => ({
        eventType: String(row.event_type || 'unknown'),
        count: readMetric(row.total),
      })),
    };
  }
}

function getDateRange(range: AnalyticsRange) {
  const days = range === '7d' ? 7 : range === '90d' ? 90 : 28;
  const end = new Date();
  end.setDate(end.getDate() - 2);
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);

  return {
    startDate: formatDate(start),
    endDate: formatDate(end),
  };
}

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

async function fillGa4Metrics(
  sites: SiteAnalyticsRow[],
  propertyId: string,
  startDate: string,
  endDate: string,
  credentials: ServiceAccountCredentials,
) {
  const client = new BetaAnalyticsDataClient({
    credentials: {
      client_email: credentials.client_email,
      private_key: credentials.private_key?.replace(/\\n/g, '\n'),
    },
  });

  const [response] = await client.runReport({
    property: `properties/${propertyId}`,
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: 'hostName' }],
    metrics: [
      { name: 'activeUsers' },
      { name: 'sessions' },
      { name: 'screenPageViews' },
      { name: 'eventCount' },
    ],
  });

  const byHost = new Map<string, SiteAnalyticsRow['ga4']>();

  for (const row of response.rows || []) {
    const hostname = normalizeHostname(row.dimensionValues?.[0]?.value || '');
    byHost.set(hostname, {
      activeUsers: readMetric(row.metricValues?.[0]?.value),
      sessions: readMetric(row.metricValues?.[1]?.value),
      screenPageViews: readMetric(row.metricValues?.[2]?.value),
      eventCount: readMetric(row.metricValues?.[3]?.value),
    });
  }

  for (const site of sites) {
    const metrics = byHost.get(normalizeHostname(site.hostname));
    if (metrics) site.ga4 = metrics;
  }
}

async function fillSearchConsoleMetrics(
  sites: SiteAnalyticsRow[],
  startDate: string,
  endDate: string,
  credentials: ServiceAccountCredentials,
) {
  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key?.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
  });
  const searchConsole = google.webmasters({ version: 'v3', auth });

  await Promise.all(sites.map(async (site) => {
    try {
      const response = await searchConsole.searchanalytics.query({
        siteUrl: SEARCH_CONSOLE_PROPERTY,
        requestBody: {
          startDate,
          endDate,
          rowLimit: 1,
          dimensionFilterGroups: [{
            filters: [{
              dimension: 'page',
              operator: 'includingRegex',
              expression: `^https://(www\\.)?${site.hostname.replace(/\./g, '\\.')}/`,
            }],
          }],
        },
      });

      const row = response.data.rows?.[0];
      site.searchConsole = {
        clicks: readMetric(row?.clicks),
        impressions: readMetric(row?.impressions),
        ctr: Number(((row?.ctr || 0) * 100).toFixed(2)),
        position: Number((row?.position || 0).toFixed(1)),
      };
    } catch (error) {
      site.searchConsole.error = toSafeErrorMessage(error);
    }
  }));
}

function readServiceAccountCredentials(): ServiceAccountCredentials | null {
  const rawJson =
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ||
    process.env.GA4_SERVICE_ACCOUNT_JSON;

  if (rawJson) return parseJson(rawJson);

  const credentialPath =
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    path.join(os.homedir(), '.credentials', 'kiwimu-service-account.json');

  return readJsonFileIfExists(credentialPath);
}

function readMetric(value: unknown) {
  const numberValue = typeof value === 'number' ? value : Number(value || 0);
  return Number.isFinite(numberValue) ? numberValue : 0;
}

function normalizeHostname(hostname: string) {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function parseJson<T = any>(raw: string): T | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readJsonFileIfExists<T = any>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function toSafeErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return 'Unknown error';
}
