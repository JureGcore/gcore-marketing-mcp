# Google Marketing MCP Server

Connects Claude / Cowork to **Google Analytics 4** and **Google Search Console** via a service account key, plus optional **Google Ads** via OAuth2.

---

## Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Fill in `.env`
Open `.env` and set:
- `GA4_PROPERTY_ID` — from GA4 Admin → Property Settings (e.g. `properties/123456789`)
- `GSC_SITE_URL` — your site URL exactly as shown in Search Console (e.g. `https://yourdomain.com/`)

The service account JSON is already included as `service-account.json`.

### 3. Grant the service account access

**Google Analytics 4:**
1. Go to GA4 → Admin → Property Access Management
2. Click "+" → Add users
3. Email: `hd-27641@marketing-hd-8146.iam.gserviceaccount.com`
4. Role: Viewer

**Google Search Console:**
1. Go to Search Console → Settings → Users and permissions
2. Add user: `hd-27641@marketing-hd-8146.iam.gserviceaccount.com`
3. Permission: Full (or Restricted)

### 4. Test
```bash
node index.js
# Should print: Google MCP Server v2 running (service account auth).
```

### 5. Add to Claude config

File location:
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "google-marketing": {
      "command": "node",
      "args": ["/absolute/path/to/google-mcp-server-v2/index.js"],
      "env": {
        "SERVICE_ACCOUNT_KEY_FILE": "/absolute/path/to/google-mcp-server-v2/service-account.json",
        "GA4_PROPERTY_ID": "properties/YOUR_ID",
        "GSC_SITE_URL": "https://yourdomain.com/"
      }
    }
  }
}
```

Restart Claude after saving.

---

## Available Tools

| Tool | Service |
|------|---------|
| `ga4_run_report` | GA4 — custom report with any metrics/dimensions |
| `ga4_get_top_pages` | GA4 — top pages by sessions |
| `ga4_get_traffic_sources` | GA4 — organic/paid/direct/referral breakdown |
| `gsc_get_top_keywords` | GSC — top queries by clicks |
| `gsc_get_top_pages` | GSC — top URLs by clicks |
| `gsc_get_keywords_by_page` | GSC — which keywords drive a specific page |
| `gsc_get_site_info` | GSC — list verified sites |
| `ads_get_account_summary` | Ads — account totals (requires OAuth2 setup) |
| `ads_get_campaigns` | Ads — campaign performance |
| `ads_get_keywords` | Ads — keyword performance |

---

## Security Note
Keep `service-account.json` private. Never commit it to a public git repository.
Add it to `.gitignore`:
```
service-account.json
.env
```
