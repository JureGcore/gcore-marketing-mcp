#!/usr/bin/env node
/**
 * Google MCP Server — Service Account edition
 * Connects Claude/Cowork to Google Analytics 4 and Google Search Console
 * using a Google service account JSON key (no OAuth2 / refresh tokens needed).
 *
 * Google Ads note: the Ads API does NOT support service account auth for
 * standard (non-Workspace) accounts. See README for Ads setup options.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { google } from "googleapis";
import { GoogleAdsApi } from "google-ads-api";
import fs from "fs";

// ─── CONFIG ──────────────────────────────────────────────────────────────────
//
// Option A (recommended): point to the service account JSON file path
//   SERVICE_ACCOUNT_KEY_FILE=/path/to/service-account.json
//
// Option B: embed the JSON directly as an env variable (useful for some hosts)
//   SERVICE_ACCOUNT_KEY_JSON={"type":"service_account",...}
//
const CONFIG = {
  // Path to your service account JSON file
  keyFile: process.env.SERVICE_ACCOUNT_KEY_FILE,

  // OR inline JSON string (if file path not used)
  keyJson: process.env.SERVICE_ACCOUNT_KEY_JSON,

  // Google Analytics 4 — from GA4 Admin > Property Settings
  ga4PropertyId: process.env.GA4_PROPERTY_ID, // e.g. "properties/123456789"

  // Google Search Console — must match exactly as shown in GSC
  gscSiteUrl: process.env.GSC_SITE_URL, // e.g. "https://yourdomain.com/"

  // Google Ads (requires OAuth2 — separate from service account)
  // Leave blank if not using Ads
  adsClientId: process.env.GOOGLE_ADS_CLIENT_ID,
  adsClientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET,
  adsRefreshToken: process.env.GOOGLE_ADS_REFRESH_TOKEN,
  adsDeveloperToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
  adsCustomerId: process.env.GOOGLE_ADS_CUSTOMER_ID,
};

// ─── SERVICE ACCOUNT AUTH ────────────────────────────────────────────────────
function getServiceAccountAuth(scopes) {
  const credentials = CONFIG.keyFile
    ? JSON.parse(fs.readFileSync(CONFIG.keyFile, "utf8"))
    : JSON.parse(CONFIG.keyJson);

  return new google.auth.GoogleAuth({
    credentials,
    scopes,
  });
}

// ─── GOOGLE ANALYTICS 4 ───────────────────────────────────────────────────────
async function ga4_runReport({ startDate, endDate, metrics, dimensions }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);
  const analyticsData = google.analyticsdata({ version: "v1beta", auth });

  const response = await analyticsData.properties.runReport({
    property: CONFIG.ga4PropertyId,
    requestBody: {
      dateRanges: [
        {
          startDate: startDate || "30daysAgo",
          endDate: endDate || "today",
        },
      ],
      metrics: (
        metrics || ["sessions", "activeUsers", "bounceRate", "averageSessionDuration"]
      ).map((m) => ({ name: m })),
      dimensions: (dimensions || ["date"]).map((d) => ({ name: d })),
    },
  });

  const dimHeaders = (response.data.dimensionHeaders || []).map((h) => h.name);
  const metHeaders = (response.data.metricHeaders || []).map((h) => h.name);

  return (response.data.rows || []).map((row) => {
    const obj = {};
    dimHeaders.forEach((h, i) => (obj[h] = row.dimensionValues[i].value));
    metHeaders.forEach((h, i) => (obj[h] = row.metricValues[i].value));
    return obj;
  });
}

async function ga4_getTopPages({ startDate, endDate, limit }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);
  const analyticsData = google.analyticsdata({ version: "v1beta", auth });

  const response = await analyticsData.properties.runReport({
    property: CONFIG.ga4PropertyId,
    requestBody: {
      dateRanges: [
        { startDate: startDate || "30daysAgo", endDate: endDate || "today" },
      ],
      metrics: [
        { name: "sessions" },
        { name: "activeUsers" },
        { name: "bounceRate" },
        { name: "averageSessionDuration" },
      ],
      dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: limit || 20,
    },
  });

  return (response.data.rows || []).map((row) => ({
    pagePath: row.dimensionValues[0].value,
    pageTitle: row.dimensionValues[1].value,
    sessions: row.metricValues[0].value,
    activeUsers: row.metricValues[1].value,
    bounceRate: parseFloat(row.metricValues[2].value).toFixed(2) + "%",
    avgSessionDuration: parseFloat(row.metricValues[3].value).toFixed(0) + "s",
  }));
}

async function ga4_getTrafficSources({ startDate, endDate }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);
  const analyticsData = google.analyticsdata({ version: "v1beta", auth });

  const response = await analyticsData.properties.runReport({
    property: CONFIG.ga4PropertyId,
    requestBody: {
      dateRanges: [
        { startDate: startDate || "30daysAgo", endDate: endDate || "today" },
      ],
      metrics: [
        { name: "sessions" },
        { name: "activeUsers" },
        { name: "bounceRate" },
      ],
      dimensions: [
        { name: "sessionDefaultChannelGrouping" },
        { name: "sessionSource" },
        { name: "sessionMedium" },
      ],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 30,
    },
  });

  return (response.data.rows || []).map((row) => ({
    channel: row.dimensionValues[0].value,
    source: row.dimensionValues[1].value,
    medium: row.dimensionValues[2].value,
    sessions: row.metricValues[0].value,
    activeUsers: row.metricValues[1].value,
    bounceRate: parseFloat(row.metricValues[2].value).toFixed(2) + "%",
  }));
}

async function ga4_runFunnelReport({ startDate, endDate, steps }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/analytics.readonly",
  ]);

  const sd = startDate || "30daysAgo";
  const ed = endDate || "today";

  if (!steps || steps.length < 2) {
    throw new Error("Provide at least 2 steps, e.g. [{page:'/pricing'},{page:'/login/signup'}]");
  }

  const funnelSteps = steps.map((step, i) => ({
    name: step.name || `Step ${i + 1}: ${step.page}`,
    filterExpression: {
      funnelFieldFilter: {
        fieldName: "pagePath",
        stringFilter: {
          value: step.page,
          matchType: step.matchType || "BEGINS_WITH",
        },
      },
    },
  }));

  // runFunnelReport is v1alpha and not exposed in the googleapis client library,
  // so we call the REST endpoint directly with a bearer token.
  const authClient = await auth.getClient();
  const tokenResponse = await authClient.getAccessToken();
  const accessToken = tokenResponse.token;

  const propertyNumericId = CONFIG.ga4PropertyId.replace("properties/", "");
  const apiUrl = `https://analyticsdata.googleapis.com/v1alpha/properties/${propertyNumericId}:runFunnelReport`;

  const res = await fetch(apiUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      dateRanges: [{ startDate: sd, endDate: ed }],
      funnel: {
        isOpenFunnel: true,
        steps: funnelSteps,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GA4 Funnel API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const table = data.funnelTable || {};
  const dimHeaders = (table.dimensionHeaders || []).map(h => h.name);
  const metHeaders = (table.metricHeaders || []).map(h => h.name);

  const rows = (table.rows || []).map(row => {
    const obj = {};
    (row.dimensionValues || []).forEach((v, i) => { if (dimHeaders[i]) obj[dimHeaders[i]] = v.value; });
    (row.metricValues   || []).forEach((v, i) => { if (metHeaders[i])  obj[metHeaders[i]]  = v.value; });
    return obj;
  });

  // Summarise by step name for easy reading
  const summary = {};
  rows.forEach(r => {
    const step = r.funnelStepName || r[dimHeaders[0]];
    if (!step) return;
    if (!summary[step]) summary[step] = { stepName: step, activeUsers: 0, completions: 0, abandonRate: null };
    summary[step].activeUsers   += parseInt(r.activeUsers        || r.funnelActiveUsers    || 0);
    summary[step].completions   += parseInt(r.funnelStepCompletions || 0);
    if (r.funnelStepAbandonRate != null) summary[step].abandonRate = parseFloat(r.funnelStepAbandonRate).toFixed(2) + "%";
  });

  return {
    summary: Object.values(summary),
    rawRows: rows,
  };
}

// ─── GOOGLE SEARCH CONSOLE ────────────────────────────────────────────────────
async function gsc_getSearchAnalytics({ startDate, endDate, dimensions, rowLimit }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/webmasters.readonly",
  ]);
  const searchconsole = google.searchconsole({ version: "v1", auth });

  const sd =
    startDate ||
    new Date(Date.now() - 28 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];

  const response = await searchconsole.searchanalytics.query({
    siteUrl: CONFIG.gscSiteUrl,
    requestBody: {
      startDate: sd,
      endDate: ed,
      dimensions: dimensions || ["query"],
      rowLimit: rowLimit || 25,
    },
  });

  return (response.data.rows || []).map((row) => ({
    keys: row.keys,
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: (row.ctr * 100).toFixed(2) + "%",
    position: row.position.toFixed(1),
  }));
}

async function gsc_getTopKeywords({ startDate, endDate, limit }) {
  return gsc_getSearchAnalytics({
    startDate,
    endDate,
    dimensions: ["query"],
    rowLimit: limit || 25,
  });
}

async function gsc_getTopPages({ startDate, endDate, limit }) {
  return gsc_getSearchAnalytics({
    startDate,
    endDate,
    dimensions: ["page"],
    rowLimit: limit || 25,
  });
}

async function gsc_getKeywordsByPage({ page, startDate, endDate }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/webmasters.readonly",
  ]);
  const searchconsole = google.searchconsole({ version: "v1", auth });

  const sd =
    startDate ||
    new Date(Date.now() - 28 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];

  const response = await searchconsole.searchanalytics.query({
    siteUrl: CONFIG.gscSiteUrl,
    requestBody: {
      startDate: sd,
      endDate: ed,
      dimensions: ["query"],
      dimensionFilterGroups: [
        {
          filters: [
            {
              dimension: "page",
              operator: "contains",
              expression: page,
            },
          ],
        },
      ],
      rowLimit: 25,
    },
  });

  return (response.data.rows || []).map((row) => ({
    keyword: row.keys[0],
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: (row.ctr * 100).toFixed(2) + "%",
    position: row.position.toFixed(1),
  }));
}

async function gsc_getSiteInfo() {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/webmasters.readonly",
  ]);
  const searchconsole = google.searchconsole({ version: "v1", auth });
  const response = await searchconsole.sites.list();
  return response.data.siteEntry || [];
}

async function gsc_runReport({ startDate, endDate, dimensions, rowLimit }) {
  const auth = getServiceAccountAuth([
    "https://www.googleapis.com/auth/webmasters.readonly",
  ]);
  const searchconsole = google.searchconsole({ version: "v1", auth });

  const sd = startDate || new Date(Date.now() - 28 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];

  const response = await searchconsole.searchanalytics.query({
    siteUrl: CONFIG.gscSiteUrl,
    requestBody: {
      startDate: sd,
      endDate: ed,
      dimensions: dimensions || ["date"],
      rowLimit: rowLimit || 500,
    },
  });

  return (response.data.rows || []).map((row) => {
    const obj = {};
    (dimensions || ["date"]).forEach((dim, i) => { obj[dim] = row.keys[i]; });
    obj.clicks = row.clicks;
    obj.impressions = row.impressions;
    obj.ctr = (row.ctr * 100).toFixed(2) + "%";
    obj.position = row.position.toFixed(1);
    return obj;
  });
}

// ─── GOOGLE ADS (OAuth2 — separate from service account) ─────────────────────
function getAdsClient() {
  if (!CONFIG.adsClientId || !CONFIG.adsDeveloperToken) {
    throw new Error(
      "Google Ads is not configured. Set GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_REFRESH_TOKEN, and GOOGLE_ADS_DEVELOPER_TOKEN."
    );
  }
  return new GoogleAdsApi({
    client_id: CONFIG.adsClientId,
    client_secret: CONFIG.adsClientSecret,
    developer_token: CONFIG.adsDeveloperToken,
  });
}

async function ads_getCampaigns({ startDate, endDate }) {
  const client = getAdsClient();
  const customer = client.Customer({
    customer_id: CONFIG.adsCustomerId.replace(/-/g, ""),
    refresh_token: CONFIG.adsRefreshToken,
  });

  const sd =
    startDate ||
    new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];

  const campaigns = await customer.query(`
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.ctr,
      metrics.average_cpc,
      metrics.conversions
    FROM campaign
    WHERE segments.date BETWEEN '${sd}' AND '${ed}'
    ORDER BY metrics.impressions DESC
    LIMIT 50
  `);

  return campaigns.map((c) => ({
    id: c.campaign.id,
    name: c.campaign.name,
    status: c.campaign.status,
    impressions: c.metrics.impressions,
    clicks: c.metrics.clicks,
    spend: "$" + (c.metrics.cost_micros / 1_000_000).toFixed(2),
    ctr: (c.metrics.ctr * 100).toFixed(2) + "%",
    avgCpc: "$" + (c.metrics.average_cpc / 1_000_000).toFixed(2),
    conversions: c.metrics.conversions,
  }));
}

async function ads_getAccountSummary({ startDate, endDate }) {
  const client = getAdsClient();
  const customer = client.Customer({
    customer_id: CONFIG.adsCustomerId.replace(/-/g, ""),
    refresh_token: CONFIG.adsRefreshToken,
  });

  const sd =
    startDate ||
    new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];

  const rows = await customer.query(`
    SELECT
      metrics.impressions, metrics.clicks, metrics.cost_micros,
      metrics.ctr, metrics.conversions, metrics.cost_per_conversion
    FROM customer
    WHERE segments.date BETWEEN '${sd}' AND '${ed}'
  `);

  if (!rows.length) return {};
  const m = rows[0].metrics;
  return {
    period: `${sd} to ${ed}`,
    totalImpressions: m.impressions,
    totalClicks: m.clicks,
    totalSpend: "$" + (m.cost_micros / 1_000_000).toFixed(2),
    overallCtr: (m.ctr * 100).toFixed(2) + "%",
    totalConversions: m.conversions,
    costPerConversion: "$" + (m.cost_per_conversion / 1_000_000).toFixed(2),
  };
}

async function ads_getKeywords({ campaignId, startDate, endDate }) {
  const client = getAdsClient();
  const customer = client.Customer({
    customer_id: CONFIG.adsCustomerId.replace(/-/g, ""),
    refresh_token: CONFIG.adsRefreshToken,
  });

  const sd =
    startDate ||
    new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
  const ed = endDate || new Date().toISOString().split("T")[0];
  const campaignFilter = campaignId ? `AND campaign.id = ${campaignId}` : "";

  const keywords = await customer.query(`
    SELECT
      ad_group_criterion.keyword.text,
      ad_group_criterion.keyword.match_type,
      metrics.impressions, metrics.clicks, metrics.cost_micros,
      metrics.ctr, metrics.average_cpc
    FROM keyword_view
    WHERE segments.date BETWEEN '${sd}' AND '${ed}'
    ${campaignFilter}
    ORDER BY metrics.clicks DESC
    LIMIT 50
  `);

  return keywords.map((k) => ({
    keyword: k.ad_group_criterion.keyword.text,
    matchType: k.ad_group_criterion.keyword.match_type,
    impressions: k.metrics.impressions,
    clicks: k.metrics.clicks,
    spend: "$" + (k.metrics.cost_micros / 1_000_000).toFixed(2),
    ctr: (k.metrics.ctr * 100).toFixed(2) + "%",
    avgCpc: "$" + (k.metrics.average_cpc / 1_000_000).toFixed(2),
  }));
}

// ─── MCP SERVER ───────────────────────────────────────────────────────────────
const server = new Server(
  { name: "google-marketing-mcp", version: "2.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    // ── GA4 ──
    {
      name: "ga4_run_report",
      description:
        "Run a custom Google Analytics 4 report with any metrics and dimensions.",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "e.g. '30daysAgo' or '2024-01-01'" },
          endDate: { type: "string", description: "e.g. 'today' or '2024-01-31'" },
          metrics: { type: "array", items: { type: "string" }, description: "GA4 metric names" },
          dimensions: { type: "array", items: { type: "string" }, description: "GA4 dimension names" },
        },
      },
    },
    {
      name: "ga4_get_top_pages",
      description: "Get top pages from Google Analytics 4 by sessions.",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string" },
          endDate: { type: "string" },
          limit: { type: "number" },
        },
      },
    },
    {
      name: "ga4_get_traffic_sources",
      description: "Get traffic sources breakdown (organic, paid, direct, referral, etc.).",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string" },
          endDate: { type: "string" },
        },
      },
    },
    {
      name: "ga4_run_funnel_report",
      description: "Run a GA4 funnel report to measure step-by-step user journeys (e.g. landing page → pricing → signup). Uses open funnel — steps don't need to be consecutive.",
      inputSchema: {
        type: "object",
        required: ["steps"],
        properties: {
          startDate: { type: "string", description: "e.g. '30daysAgo' or '2025-01-01'" },
          endDate:   { type: "string", description: "e.g. 'today' or '2026-05-20'" },
          steps: {
            type: "array",
            description: "Ordered funnel steps. Each step needs a page path.",
            items: {
              type: "object",
              required: ["page"],
              properties: {
                page:      { type: "string", description: "pagePath value, e.g. '/cloud/virtual-machines'" },
                name:      { type: "string", description: "Human-readable step label" },
                matchType: { type: "string", description: "BEGINS_WITH (default) or EXACT" },
              },
            },
          },
        },
      },
    },
    // ── GSC ──
    {
      name: "gsc_get_top_keywords",
      description: "Get top search queries from Google Search Console.",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string" },
          endDate: { type: "string" },
          limit: { type: "number" },
        },
      },
    },
    {
      name: "gsc_get_top_pages",
      description: "Get top pages from Search Console ranked by clicks.",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string" },
          endDate: { type: "string" },
          limit: { type: "number" },
        },
      },
    },
    {
      name: "gsc_get_keywords_by_page",
      description: "Get which keywords drive traffic to a specific page.",
      inputSchema: {
        type: "object",
        required: ["page"],
        properties: {
          page: { type: "string", description: "URL path to filter by, e.g. '/blog/my-post'" },
          startDate: { type: "string" },
          endDate: { type: "string" },
        },
      },
    },
    {
      name: "gsc_get_site_info",
      description: "List all verified sites in Google Search Console.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "gsc_run_report",
      description: "Run a flexible Search Console report with any dimensions (e.g. ['date'], ['date','query'], ['query','page']). Use 'date' dimension to get clicks/impressions over time for charts.",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD" },
          dimensions: { type: "array", items: { type: "string" }, description: "e.g. ['date'] or ['date','query']" },
          rowLimit: { type: "number", description: "Max rows to return (default 500, max 25000)" },
        },
      },
    },
    // ── ADS (optional) ──
    {
      name: "ads_get_account_summary",
      description: "Get Google Ads account-level totals (requires OAuth2 Ads config).",
      inputSchema: {
        type: "object",
        properties: { startDate: { type: "string" }, endDate: { type: "string" } },
      },
    },
    {
      name: "ads_get_campaigns",
      description: "Get all Google Ads campaigns with performance metrics (requires OAuth2 Ads config).",
      inputSchema: {
        type: "object",
        properties: { startDate: { type: "string" }, endDate: { type: "string" } },
      },
    },
    {
      name: "ads_get_keywords",
      description: "Get Google Ads keyword performance (requires OAuth2 Ads config).",
      inputSchema: {
        type: "object",
        properties: {
          startDate: { type: "string" },
          endDate: { type: "string" },
          campaignId: { type: "string" },
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  try {
    let result;
    switch (name) {
      case "ga4_run_report":          result = await ga4_runReport(args); break;
      case "ga4_get_top_pages":       result = await ga4_getTopPages(args); break;
      case "ga4_get_traffic_sources": result = await ga4_getTrafficSources(args); break;
      case "ga4_run_funnel_report":   result = await ga4_runFunnelReport(args); break;
      case "gsc_get_top_keywords":    result = await gsc_getTopKeywords(args); break;
      case "gsc_get_top_pages":       result = await gsc_getTopPages(args); break;
      case "gsc_get_keywords_by_page":result = await gsc_getKeywordsByPage(args); break;
      case "gsc_get_site_info":       result = await gsc_getSiteInfo(); break;
      case "gsc_run_report":          result = await gsc_runReport(args); break;
      case "ads_get_account_summary": result = await ads_getAccountSummary(args); break;
      case "ads_get_campaigns":       result = await ads_getCampaigns(args); break;
      case "ads_get_keywords":        result = await ads_getKeywords(args); break;
      default: throw new Error(`Unknown tool: ${name}`);
    }
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    return {
      content: [{ type: "text", text: `Error: ${err.message}` }],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("Google MCP Server v2 running (service account auth).");
