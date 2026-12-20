import { getNetworkLabel } from '../config/network';

/**
 * Self-contained HTML/CSS/JS shell for the AiScale Admin Hub.
 *
 * Security model:
 * - Zero sensitive telemetry is embedded in this HTML response.
 * - The browser authenticates against `/admin/api/*` using the operator's
 *   `ADMIN_API_KEY` via the `x-admin-key` header (same middleware as `/stats`).
 * - Zero external script/CSS dependencies so the existing Helmet CSP stays tight.
 */
export function renderAdminHubHtml(): string {
  const providerName = (process.env.PROVIDER_NAME ?? 'AiScale').replace(/[<>&"']/g, '');
  const networkLabel = getNetworkLabel().replace(/[<>&"']/g, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex,nofollow">
  <title>${providerName} Admin Hub — Reports &amp; AI Growth Advisor</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg:        #09090b;
      --surface:   #121216;
      --surface2:  #18181b;
      --surface3:  #202026;
      --border:    #27272a;
      --border-hi: #3f3f46;
      --muted:     #8a8a97;
      --text:      #ececf1;
      --accent:    #60a5fa;
      --accent2:   #a78bfa;
      --green:     #34d399;
      --amber:     #fbbf24;
      --red:       #f87171;
      --cyan:      #22d3ee;
      --font-mono: 'SF Mono', 'Fira Code', ui-monospace, Consolas, monospace;
      --radius:    12px;
    }

    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      min-height: 100vh;
    }

    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    button, input, select, textarea { font-family: inherit; color: inherit; }

    .mono { font-family: var(--font-mono); }
    .muted { color: var(--muted); }
    .green { color: var(--green); }
    .amber { color: var(--amber); }
    .red { color: var(--red); }
    .accent { color: var(--accent); }
    .hidden { display: none !important; }

    /* ── Auth Screen ── */
    .auth-wrap {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      background:
        radial-gradient(650px circle at 20% 15%, rgba(96,165,250,.09), transparent 60%),
        radial-gradient(650px circle at 80% 85%, rgba(167,139,250,.08), transparent 60%),
        var(--bg);
    }
    .auth-card {
      width: 100%;
      max-width: 420px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 2rem;
      box-shadow: 0 24px 60px rgba(0,0,0,.5);
    }
    .auth-logo {
      font-size: 1.15rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: .5rem;
      margin-bottom: .5rem;
    }
    .auth-logo .pill {
      font-size: .7rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: .06em;
      background: rgba(96,165,250,.14);
      color: var(--accent);
      border: 1px solid rgba(96,165,250,.3);
      padding: .15rem .5rem;
      border-radius: 99px;
    }
    .auth-sub { color: var(--muted); font-size: .9rem; margin-bottom: 1.5rem; }
    .field-label { display: block; font-size: .8rem; font-weight: 600; color: var(--muted); margin-bottom: .4rem; }
    .input {
      width: 100%;
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: .65rem .85rem;
      font-size: .92rem;
      color: var(--text);
      outline: none;
      transition: border-color .15s;
    }
    .input:focus { border-color: var(--accent); }
    .checkbox-row {
      display: flex;
      align-items: center;
      gap: .5rem;
      font-size: .83rem;
      color: var(--muted);
      margin: .9rem 0 1.25rem;
      cursor: pointer;
    }
    .auth-err {
      background: rgba(248,113,113,.1);
      border: 1px solid rgba(248,113,113,.3);
      color: var(--red);
      border-radius: 8px;
      padding: .65rem .85rem;
      font-size: .85rem;
      margin-bottom: 1rem;
    }

    /* ── Buttons ── */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: .45rem;
      padding: .55rem 1rem;
      border-radius: 8px;
      font-size: .86rem;
      font-weight: 600;
      border: 1px solid transparent;
      cursor: pointer;
      transition: background .15s, border-color .15s, opacity .15s, transform .1s;
    }
    .btn:disabled { opacity: .5; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, var(--accent), var(--accent2));
      color: #09090b;
    }
    .btn-primary:hover:not(:disabled) { opacity: .92; }
    .btn-secondary {
      background: var(--surface2);
      border-color: var(--border);
      color: var(--text);
    }
    .btn-secondary:hover:not(:disabled) { border-color: var(--border-hi); background: var(--surface3); }
    .btn-ghost {
      background: transparent;
      color: var(--muted);
    }
    .btn-ghost:hover:not(:disabled) { color: var(--text); background: rgba(255,255,255,.04); }
    .btn-sm { padding: .35rem .7rem; font-size: .78rem; border-radius: 6px; }
    .btn-full { width: 100%; }

    /* ── Topbar ── */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(9,9,11,.88);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1340px;
      margin: 0 auto;
      padding: .85rem 1.5rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: .65rem;
      font-weight: 700;
      font-size: 1.05rem;
    }
    .brand .accent-dot {
      width: 9px; height: 9px; border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 10px rgba(52,211,153,.7);
    }
    .net-badge {
      font-size: .72rem;
      font-family: var(--font-mono);
      padding: .2rem .55rem;
      border-radius: 99px;
      background: rgba(96,165,250,.12);
      border: 1px solid rgba(96,165,250,.28);
      color: var(--accent);
    }
    .topbar-controls {
      display: flex;
      align-items: center;
      gap: .6rem;
      flex-wrap: wrap;
    }
    .segmented {
      display: inline-flex;
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 2px;
    }
    .seg-btn {
      background: transparent;
      border: none;
      padding: .32rem .65rem;
      font-size: .78rem;
      font-weight: 600;
      color: var(--muted);
      border-radius: 6px;
      cursor: pointer;
    }
    .seg-btn.active {
      background: var(--surface3);
      color: var(--text);
      box-shadow: inset 0 0 0 1px var(--border-hi);
    }

    /* ── Tabs ── */
    .tabs-bar {
      max-width: 1340px;
      margin: 0 auto;
      padding: 0 1.5rem;
      display: flex;
      gap: .25rem;
      border-top: 1px solid rgba(255,255,255,.03);
      overflow-x: auto;
    }
    .nav-tab {
      position: relative;
      background: transparent;
      border: none;
      padding: .75rem 1rem;
      font-size: .88rem;
      font-weight: 600;
      color: var(--muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: .5rem;
      white-space: nowrap;
    }
    .nav-tab:hover { color: var(--text); }
    .nav-tab.active { color: var(--text); }
    .nav-tab.active::after {
      content: '';
      position: absolute;
      left: .75rem; right: .75rem; bottom: 0;
      height: 2px;
      background: linear-gradient(90deg, var(--accent), var(--accent2));
      border-radius: 2px 2px 0 0;
    }
    .tab-badge {
      font-size: .7rem;
      font-family: var(--font-mono);
      padding: .1rem .45rem;
      border-radius: 99px;
      background: rgba(167,139,250,.18);
      color: var(--accent2);
    }

    /* ── Main Container ── */
    .main {
      max-width: 1340px;
      margin: 0 auto;
      padding: 1.5rem;
    }

    /* ── Cards & Grids ── */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 1rem;
      margin-bottom: 1.25rem;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.15rem 1.25rem;
    }
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: .75rem;
      margin-bottom: 1rem;
      flex-wrap: wrap;
    }
    .card-title { font-size: .95rem; font-weight: 700; }
    .card-sub { font-size: .8rem; color: var(--muted); margin-top: .15rem; }

    .kpi-label { font-size: .76rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; }
    .kpi-value { font-size: 1.55rem; font-weight: 700; font-family: var(--font-mono); margin: .35rem 0 .25rem; letter-spacing: -.02em; }
    .kpi-meta { display: flex; align-items: center; gap: .5rem; font-size: .78rem; color: var(--muted); flex-wrap: wrap; }
    .delta {
      font-family: var(--font-mono);
      font-size: .74rem;
      font-weight: 600;
      padding: .1rem .4rem;
      border-radius: 5px;
    }
    .delta.up { background: rgba(52,211,153,.13); color: var(--green); }
    .delta.down { background: rgba(248,113,113,.13); color: var(--red); }
    .delta.flat { background: rgba(138,138,151,.14); color: var(--muted); }

    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1.25rem;
      margin-bottom: 1.25rem;
    }
    @media (max-width: 960px) { .grid-2 { grid-template-columns: 1fr; } }

    .mb-5 { margin-bottom: 1.25rem; }

    /* ── Chart ── */
    .chart-box { position: relative; width: 100%; height: 240px; }
    .chart-svg { width: 100%; height: 100%; display: block; overflow: visible; }
    .chart-legend { display: flex; gap: 1rem; font-size: .78rem; color: var(--muted); flex-wrap: wrap; }
    .legend-item { display: inline-flex; align-items: center; gap: .38rem; }
    .legend-dot { width: 8px; height: 8px; border-radius: 50%; }
    .chart-tooltip {
      position: absolute;
      pointer-events: none;
      background: rgba(18,18,22,.96);
      border: 1px solid var(--border-hi);
      border-radius: 8px;
      padding: .55rem .75rem;
      font-size: .78rem;
      box-shadow: 0 12px 30px rgba(0,0,0,.5);
      z-index: 5;
      min-width: 175px;
    }

    /* ── Rail bars ── */
    .rail-bar-track {
      height: 10px;
      border-radius: 99px;
      background: var(--surface2);
      overflow: hidden;
      display: flex;
      margin: .75rem 0 1rem;
    }
    .rail-seg-x402 { background: linear-gradient(90deg, #3b82f6, #60a5fa); height: 100%; }
    .rail-seg-zc   { background: linear-gradient(90deg, #8b5cf6, #a78bfa); height: 100%; }
    .rail-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .85rem; }
    @media (max-width: 560px) { .rail-grid { grid-template-columns: 1fr; } }
    .rail-box {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: .9rem;
    }
    .rail-name { font-size: .82rem; font-weight: 700; display: flex; align-items: center; justify-content: space-between; margin-bottom: .5rem; }
    .rail-stat-row { display: flex; justify-content: space-between; font-size: .8rem; margin-top: .25rem; }

    /* ── Tables ── */
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: .84rem; }
    thead th {
      text-align: left;
      font-size: .72rem;
      text-transform: uppercase;
      letter-spacing: .06em;
      color: var(--muted);
      font-weight: 600;
      padding: .65rem .75rem;
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }
    thead th.num, tbody td.num { text-align: right; font-family: var(--font-mono); }
    tbody td {
      padding: .7rem .75rem;
      border-bottom: 1px solid rgba(39,39,42,.6);
      vertical-align: middle;
    }
    tbody tr:last-child td { border-bottom: none; }
    tbody tr:hover td { background: rgba(255,255,255,.02); }
    code {
      font-family: var(--font-mono);
      font-size: .8rem;
      background: rgba(255,255,255,.05);
      padding: .12rem .4rem;
      border-radius: 4px;
    }

    /* ── Badges & Pills ── */
    .pill {
      display: inline-flex;
      align-items: center;
      gap: .3rem;
      font-size: .72rem;
      font-weight: 600;
      padding: .18rem .52rem;
      border-radius: 99px;
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .pill-blue   { background: rgba(96,165,250,.13); color: var(--accent); border-color: rgba(96,165,250,.28); }
    .pill-violet { background: rgba(167,139,250,.14); color: var(--accent2); border-color: rgba(167,139,250,.3); }
    .pill-green  { background: rgba(52,211,153,.13); color: var(--green); border-color: rgba(52,211,153,.28); }
    .pill-amber  { background: rgba(251,191,36,.13); color: var(--amber); border-color: rgba(251,191,36,.28); }
    .pill-red    { background: rgba(248,113,113,.13); color: var(--red); border-color: rgba(248,113,113,.28); }
    .pill-muted  { background: rgba(138,138,151,.12); color: var(--muted); border-color: rgba(138,138,151,.25); }

    /* ── Advisor ── */
    .advisor-hero {
      background:
        radial-gradient(500px circle at 10% 0%, rgba(96,165,250,.11), transparent 60%),
        radial-gradient(500px circle at 95% 100%, rgba(167,139,250,.10), transparent 60%),
        var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.25rem;
      margin-bottom: 1.25rem;
    }
    .advisor-form-row {
      display: flex;
      gap: .65rem;
      flex-wrap: wrap;
      align-items: center;
    }
    .advisor-form-row .input { flex: 1; min-width: 240px; }
    .chip-row {
      display: flex;
      gap: .45rem;
      flex-wrap: wrap;
      margin-top: .75rem;
    }
    .chip {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 99px;
      padding: .25rem .7rem;
      font-size: .76rem;
      color: var(--muted);
      cursor: pointer;
    }
    .chip:hover { color: var(--text); border-color: var(--accent); }

    .briefing-grid {
      display: grid;
      grid-template-columns: 160px 1fr;
      gap: 1.5rem;
      align-items: start;
    }
    @media (max-width: 720px) { .briefing-grid { grid-template-columns: 1fr; } }
    .score-ring-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1rem .75rem;
    }
    .forecast-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: .75rem;
      margin: 1rem 0;
    }
    .forecast-item {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: .75rem .9rem;
    }
    .forecast-item .label { font-size: .72rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); font-weight: 600; }
    .forecast-item .val { font-size: .92rem; font-weight: 600; margin-top: .25rem; }

    .findings-list {
      list-style: none;
      display: grid;
      gap: .45rem;
      margin-top: .75rem;
    }
    .findings-list li {
      position: relative;
      padding-left: 1.1rem;
      font-size: .86rem;
      color: #d4d4dc;
    }
    .findings-list li::before {
      content: '▸';
      position: absolute;
      left: 0;
      color: var(--accent);
    }

    /* ── Proposal Cards ── */
    .filter-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: .75rem;
      flex-wrap: wrap;
      margin-bottom: 1rem;
    }
    .filter-group { display: flex; gap: .35rem; flex-wrap: wrap; }
    .proposal-list { display: grid; gap: 1rem; }
    .proposal-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.25rem;
      transition: border-color .15s;
    }
    .proposal-card:hover { border-color: var(--border-hi); }
    .proposal-card.status-implemented { border-left: 3px solid var(--green); }
    .proposal-card.status-approved { border-left: 3px solid var(--accent); }
    .proposal-card.status-in_progress { border-left: 3px solid var(--amber); }
    .proposal-card.status-dismissed { opacity: .65; }
    .proposal-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: .75rem;
      flex-wrap: wrap;
      margin-bottom: .65rem;
    }
    .proposal-title { font-size: 1.02rem; font-weight: 700; }
    .proposal-badges { display: flex; gap: .4rem; flex-wrap: wrap; align-items: center; }
    .impact-banner {
      background: rgba(52,211,153,.08);
      border: 1px solid rgba(52,211,153,.22);
      border-radius: 8px;
      padding: .5rem .8rem;
      font-size: .84rem;
      color: var(--green);
      font-weight: 600;
      margin-bottom: .75rem;
    }
    .proposal-rationale { font-size: .88rem; color: #d4d4dc; margin-bottom: .85rem; }
    .steps-box {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: .8rem 1rem;
      margin-bottom: .9rem;
    }
    .steps-box-title { font-size: .72rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 700; margin-bottom: .45rem; }
    .steps-box ol { padding-left: 1.2rem; display: grid; gap: .35rem; font-size: .84rem; }
    .proposal-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: .75rem;
      flex-wrap: wrap;
      padding-top: .75rem;
      border-top: 1px solid rgba(39,39,42,.7);
    }
    .notes-area {
      width: 100%;
      margin-top: .75rem;
      display: flex;
      gap: .5rem;
      flex-wrap: wrap;
    }
    .notes-area textarea {
      flex: 1;
      min-width: 220px;
      min-height: 64px;
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: .55rem .75rem;
      font-size: .83rem;
      resize: vertical;
    }

    /* ── Health Grid ── */
    .health-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 1rem;
    }
    .health-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.1rem 1.2rem;
    }
    .health-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: .5rem; }

    /* ── Utilities ── */
    .empty-state {
      text-align: center;
      padding: 2.75rem 1.5rem;
      color: var(--muted);
    }
    .empty-state h3 { color: var(--text); margin-bottom: .4rem; font-size: 1.05rem; }
    .spinner {
      width: 15px; height: 15px;
      border: 2px solid rgba(9,9,11,.25);
      border-top-color: #09090b;
      border-radius: 50%;
      animation: spin .7s linear infinite;
    }
    .spinner-light {
      width: 16px; height: 16px;
      border: 2px solid rgba(255,255,255,.15);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin .7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .toast {
      position: fixed;
      right: 1.25rem;
      bottom: 1.25rem;
      background: var(--surface2);
      border: 1px solid var(--border-hi);
      color: var(--text);
      padding: .65rem 1rem;
      border-radius: 10px;
      font-size: .84rem;
      box-shadow: 0 12px 35px rgba(0,0,0,.55);
      z-index: 100;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity .2s, transform .2s;
      pointer-events: none;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
    .progress-mini { height: 6px; border-radius: 99px; background: var(--surface2); overflow: hidden; margin-top: .35rem; }
    .progress-mini-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--accent), var(--accent2)); }
    .copy-btn {
      background: transparent; border: none; color: var(--muted); cursor: pointer;
      font-size: .75rem; padding: .1rem .3rem; border-radius: 4px;
    }
    .copy-btn:hover { color: var(--text); background: rgba(255,255,255,.06); }
    .select {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: .42rem .75rem;
      font-size: .82rem;
      color: var(--text);
    }
    .pagination {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 1rem;
      font-size: .82rem;
      color: var(--muted);
    }
  </style>
</head>
<body>

<!-- ── AUTH GATE ── -->
<div id="auth-screen" class="auth-wrap">
  <div class="auth-card">
    <div class="auth-logo">
      <span>${providerName}</span>
      <span class="pill">Admin Hub</span>
    </div>
    <p class="auth-sub">Sign in with your <code>ADMIN_API_KEY</code> to access live revenue reports, margins, and AI growth proposals.</p>
    <div id="auth-err" class="auth-err hidden"></div>
    <form id="auth-form">
      <label class="field-label" for="admin-key-input">Admin API Key</label>
      <input id="admin-key-input" class="input mono" type="password" autocomplete="current-password" placeholder="Enter ADMIN_API_KEY..." required />
      <label class="checkbox-row">
        <input id="remember-key" type="checkbox" />
        <span>Remember key in this browser (localStorage)</span>
      </label>
      <button id="auth-submit" class="btn btn-primary btn-full" type="submit">Unlock Admin Hub</button>
    </form>
  </div>
</div>

<!-- ── HUB APP ── -->
<div id="hub-app" class="hidden">
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="accent-dot"></span>
        <span>${providerName} Admin Hub</span>
        <span id="top-network" class="net-badge">${networkLabel}</span>
      </div>
      <div class="topbar-controls">
        <div class="segmented" id="window-selector" role="group" aria-label="Time window">
          <button class="seg-btn" data-days="1">24h</button>
          <button class="seg-btn" data-days="7">7d</button>
          <button class="seg-btn active" data-days="30">30d</button>
          <button class="seg-btn" data-days="90">90d</button>
          <button class="seg-btn" data-days="365">1y</button>
        </div>
        <button id="btn-refresh" class="btn btn-secondary btn-sm">Refresh</button>
        <button id="btn-export-csv" class="btn btn-secondary btn-sm">Export CSV</button>
        <button id="btn-export-json" class="btn btn-secondary btn-sm">Export JSON</button>
        <button id="btn-logout" class="btn btn-ghost btn-sm">Sign out</button>
      </div>
    </div>
    <nav class="tabs-bar" role="tablist">
      <button class="nav-tab active" data-tab="reports">Reports &amp; Analytics</button>
      <button class="nav-tab" data-tab="advisor">AI Growth Advisor <span id="tab-advisor-count" class="tab-badge">0</span></button>
      <button class="nav-tab" data-tab="transactions">Transactions Ledger</button>
      <button class="nav-tab" data-tab="health">System Health</button>
    </nav>
  </header>

  <main class="main">
    <!-- ── TAB 1: REPORTS ── -->
    <section id="view-reports">
      <div id="kpi-grid" class="kpi-grid"></div>

      <div class="card mb-5">
        <div class="card-header">
          <div>
            <div class="card-title">Daily Performance Trend</div>
            <div class="card-sub" id="chart-sub">Revenue, estimated API/LLM cost, and net profit per UTC day</div>
          </div>
          <div style="display:flex;align-items:center;gap:.85rem;flex-wrap:wrap">
            <div class="chart-legend" id="chart-legend"></div>
            <div class="segmented" id="chart-mode">
              <button class="seg-btn active" data-mode="financial">Revenue &amp; Profit</button>
              <button class="seg-btn" data-mode="requests">Requests</button>
            </div>
          </div>
        </div>
        <div class="chart-box" id="trend-chart-box">
          <svg id="trend-chart-svg" class="chart-svg"></svg>
          <div id="chart-tooltip" class="chart-tooltip hidden"></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Billing Rails Comparison</div>
              <div class="card-sub">x402 (USDC on Base) vs ZeroClick Storefront</div>
            </div>
          </div>
          <div id="rail-panel"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Upstream Cost Breakdown</div>
              <div class="card-sub">Estimated LLM &amp; external API spend by model/provider</div>
            </div>
          </div>
          <div id="cost-panel"></div>
        </div>
      </div>

      <div class="card mb-5">
        <div class="card-header">
          <div>
            <div class="card-title">Endpoint Profitability &amp; Catalog Utilization</div>
            <div class="card-sub">All live endpoints including zero-traffic services so untapped capacity is visible</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Category</th>
                <th class="num">List Price</th>
                <th class="num">Calls</th>
                <th class="num">Revenue</th>
                <th class="num">Est. Cost</th>
                <th class="num">Net Profit</th>
                <th class="num">Margin</th>
                <th class="num">Share</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody id="endpoints-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Top Paying Agents &amp; Weekly Churn Monitor</div>
            <div class="card-sub">Highest-spend wallets and ZeroClick agent accounts — flags repeat buyers quiet &gt;7d (At Risk) or &gt;21d (Churned)</div>
          </div>
          <div style="display:flex;align-items:center;gap:.5rem;flex-wrap:wrap">
            <div id="agents-retention-summary" style="display:flex;gap:.35rem;flex-wrap:wrap"></div>
            <select id="agents-filter-status" class="select" aria-label="Filter agents by retention status">
              <option value="all">All Agents</option>
              <option value="churn_watch">Churn Watch (At Risk + Churned)</option>
              <option value="active">Active (&le;7d)</option>
              <option value="single_call">Single-Call</option>
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Agent / Wallet</th>
                <th>Primary Rail</th>
                <th class="num">Calls</th>
                <th class="num">Endpoints</th>
                <th>Favorite Endpoint</th>
                <th class="num">Total Spend</th>
                <th class="num">Net Profit</th>
                <th>Retention</th>
                <th>Last Seen</th>
              </tr>
            </thead>
            <tbody id="agents-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="card" style="margin-top:1rem">
        <div class="card-header">
          <div>
            <div class="card-title">Single-Call Drop-Off Analysis &amp; Automated Retention Triggers</div>
            <div class="card-sub">Entry-endpoint conversion funnel for 1-call evaluators — active <code>X-Retention-Credit-Token</code> trial credits &amp; <code>X-X402-Discount</code> headers automatically target entry data APIs</div>
          </div>
          <div id="dropoff-summary" style="display:flex;gap:.35rem;flex-wrap:wrap"></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Entry Endpoint</th>
                <th class="num">First-Time Agents</th>
                <th class="num">Single-Call</th>
                <th class="num">Converted</th>
                <th class="num">Drop-Off %</th>
                <th>Trial Credit</th>
                <th>Active Retention Trigger</th>
              </tr>
            </thead>
            <tbody id="dropoff-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="card" style="margin-top:1rem">
        <div class="card-header">
          <div>
            <div class="card-title">Trial Credit Redemption &amp; A/B Discount Experiment</div>
            <div class="card-sub">Live monitoring for HMAC-signed <code>X-Retention-Credit-Token</code> redemptions and single-call exit discount A/B variants (A: $0.008/7d vs B: $0.02/3d)</div>
          </div>
          <div id="retention-ab-summary" style="display:flex;gap:.35rem;flex-wrap:wrap"></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Variant</th>
                <th>Experiment Policy</th>
                <th class="num">Max Credit</th>
                <th class="num">TTL</th>
                <th class="num">Minted</th>
                <th class="num">Redeemed</th>
                <th class="num">Redemption %</th>
              </tr>
            </thead>
            <tbody id="retention-ab-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- ── TAB 2: AI GROWTH ADVISOR ── -->
    <section id="view-advisor" class="hidden">
      <div class="advisor-hero">
        <div class="card-header" style="margin-bottom:.75rem">
          <div>
            <div class="card-title" style="font-size:1.05rem">AI Growth &amp; Optimization Advisor</div>
            <div class="card-sub">Analyzes live revenue, margins, billing rails, buyer retention, and catalog utilization to propose concrete growth moves</div>
          </div>
          <div style="display:flex;align-items:center;gap:.5rem">
            <label for="run-history-select" class="muted" style="font-size:.78rem">Run:</label>
            <select id="run-history-select" class="select"></select>
          </div>
        </div>
        <div class="advisor-form-row">
          <input id="advisor-focus-input" class="input" type="text" maxlength="400" placeholder="Optional focus (e.g. Boost ZeroClick AOV, cut Gemini costs on research, grow repeat buyers)..." />
          <button id="btn-generate-proposal" class="btn btn-primary">
            <span id="gen-spinner" class="spinner hidden"></span>
            <span id="gen-label">Generate AI Proposal</span>
          </button>
        </div>
        <div class="chip-row">
          <button class="chip" data-focus="Maximize gross margin and reduce Gemini LLM token costs">Optimize LLM Costs</button>
          <button class="chip" data-focus="Increase Average Order Value by growing composite endpoints and bundles">Increase AOV &amp; Bundles</button>
          <button class="chip" data-focus="Grow acquisition across both x402 Bazaar and ZeroClick storefront">Dual-Rail Acquisition</button>
          <button class="chip" data-focus="Activate zero-traffic endpoints and improve repeat agent retention">Retention &amp; Dormant APIs</button>
        </div>
      </div>

      <div id="advisor-content"></div>
    </section>

    <!-- ── TAB 3: TRANSACTIONS ── -->
    <section id="view-transactions" class="hidden">
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Settled Transactions Ledger</div>
            <div class="card-sub">Real-time record of x402 on-chain settlements and ZeroClick usage billing with per-call cost estimates</div>
          </div>
          <div style="display:flex;gap:.5rem;flex-wrap:wrap">
            <select id="tx-filter-service" class="select">
              <option value="">All endpoints</option>
            </select>
            <select id="tx-filter-rail" class="select">
              <option value="">All rails</option>
              <option value="x402">x402 (USDC)</option>
              <option value="zeroclick">ZeroClick</option>
            </select>
            <button id="tx-filter-reset" class="btn btn-secondary btn-sm">Reset</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Endpoint</th>
                <th>Rail</th>
                <th>Agent / Payer</th>
                <th class="num">Amount</th>
                <th class="num">Est. Cost</th>
                <th class="num">Net Profit</th>
                <th>Tx / Request ID</th>
                <th>Cost Detail</th>
              </tr>
            </thead>
            <tbody id="tx-tbody"></tbody>
          </table>
        </div>
        <div class="pagination">
          <span id="tx-page-info">Showing 0 of 0</span>
          <div style="display:flex;gap:.5rem">
            <button id="tx-prev" class="btn btn-secondary btn-sm">Previous</button>
            <button id="tx-next" class="btn btn-secondary btn-sm">Next</button>
          </div>
        </div>
      </div>
    </section>

    <!-- ── TAB 4: SYSTEM HEALTH ── -->
    <section id="view-health" class="hidden">
      <div id="health-grid" class="health-grid"></div>
    </section>
  </main>
</div>

<div id="toast" class="toast"></div>

<script>
(function() {
  const STORAGE_KEY = 'aiscale_admin_api_key';
  const state = {
    apiKey: '',
    days: 30,
    tab: 'reports',
    chartMode: 'financial',
    report: null,
    currentRun: null,
    runs: [],
    proposalFilterStatus: 'all',
    proposalFilterCategory: 'all',
    agentFilterStatus: 'all',
    txOffset: 0,
    txLimit: 25,
    txService: '',
    txRail: '',
    txTotal: 0,
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtUsd(n, digits = 4) {
    const val = Number(n ?? 0);
    if (!Number.isFinite(val)) return '$0.00';
    const abs = Math.abs(val);
    const d = abs >= 10 ? 2 : abs >= 1 ? 3 : digits;
    return (val < 0 ? '-$' : '$') + abs.toFixed(d);
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    return Number(n).toFixed(1) + '%';
  }

  function fmtDelta(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) {
      return '<span class="delta flat">no prior</span>';
    }
    const v = Number(n);
    const cls = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
    const sign = v > 0 ? '+' : '';
    return '<span class="delta ' + cls + '">' + sign + v.toFixed(1) + '%</span>';
  }

  function shortId(s) {
    const str = String(s || '');
    if (str.length <= 16) return str;
    return str.slice(0, 8) + '…' + str.slice(-6);
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toISOString().replace('T', ' ').slice(0, 16);
  }

  function fmtUptime(sec) {
    const s = Number(sec || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm ' + (s % 60) + 's';
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  async function apiFetch(path, opts = {}) {
    const headers = Object.assign({ 'x-admin-key': state.apiKey }, opts.headers || {});
    if (opts.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch('/admin/api' + path, Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      signOut('Session expired or invalid Admin API Key.');
      throw new Error('Unauthorized');
    }
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
      throw new Error(data.error || ('Request failed (' + res.status + ')'));
    }
    return data;
  }

  function signOut(errMsg) {
    state.apiKey = '';
    sessionStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    $('hub-app').classList.add('hidden');
    $('auth-screen').classList.remove('hidden');
    if (errMsg) {
      $('auth-err').textContent = errMsg;
      $('auth-err').classList.remove('hidden');
    }
  }

  async function unlockWithKey(key, persistLocal) {
    $('auth-err').classList.add('hidden');
    $('auth-submit').disabled = true;
    $('auth-submit').textContent = 'Verifying…';
    try {
      const res = await fetch('/admin/api/verify', {
        headers: { 'x-admin-key': key }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('Auth failed (' + res.status + ')'));
      }
      state.apiKey = key;
      sessionStorage.setItem(STORAGE_KEY, key);
      if (persistLocal) localStorage.setItem(STORAGE_KEY, key);
      else localStorage.removeItem(STORAGE_KEY);

      if (data.network) $('top-network').textContent = data.network;
      $('auth-screen').classList.add('hidden');
      $('hub-app').classList.remove('hidden');
      await refreshAll();
    } catch (err) {
      $('auth-err').textContent = err.message || 'Authentication failed';
      $('auth-err').classList.remove('hidden');
    } finally {
      $('auth-submit').disabled = false;
      $('auth-submit').textContent = 'Unlock Admin Hub';
    }
  }

  async function refreshAll() {
    await Promise.all([
      loadReport(),
      loadProposals(),
      loadTransactions(),
    ]);
  }

  async function loadReport() {
    try {
      const report = await apiFetch('/report?days=' + state.days);
      state.report = report;
      renderKpis(report);
      renderChart(report);
      renderRails(report);
      renderCosts(report);
      renderEndpoints(report);
      renderAgents(report);
      renderHealth(report);
      populateTxServiceFilter(report);
    } catch (err) {
      if (err.message !== 'Unauthorized') showToast('Report error: ' + err.message);
    }
  }

  function renderKpis(report) {
    const k = report.kpis;
    const d = report.deltas;
    const marginCls = k.gross_margin_pct === null ? '' : k.gross_margin_pct >= 70 ? 'green' : k.gross_margin_pct >= 40 ? 'amber' : 'red';
    const cards = [
      {
        label: 'Gross Revenue (' + report.window_days + 'd)',
        val: fmtUsd(k.total_usdc),
        valCls: 'green',
        meta: fmtDelta(d.revenue_pct) + '<span>vs prior ' + report.window_days + 'd</span>'
      },
      {
        label: 'Net Profit',
        val: fmtUsd(k.net_profit_usd),
        valCls: k.net_profit_usd >= 0 ? 'green' : 'red',
        meta: fmtDelta(d.profit_pct) + '<span>after ' + fmtUsd(k.total_est_cost_usd) + ' COGS</span>'
      },
      {
        label: 'Gross Margin',
        val: fmtPct(k.gross_margin_pct),
        valCls: marginCls,
        meta: '<span>Est. API/LLM cost: ' + fmtUsd(k.total_est_cost_usd) + '</span>'
      },
      {
        label: 'Paid API Calls',
        val: String(k.total_requests),
        valCls: '',
        meta: fmtDelta(d.requests_pct) + '<span>settled calls</span>'
      },
      {
        label: 'Unique Paying Agents',
        val: String(k.unique_agents),
        valCls: 'accent',
        meta: fmtDelta(d.unique_agents_pct) + '<span>Repeat rate: ' + fmtPct(k.repeat_agent_rate_pct) + '</span>'
      },
      {
        label: 'Avg Order Value (AOV)',
        val: k.avg_order_value_usd !== null ? fmtUsd(k.avg_order_value_usd) : '—',
        valCls: '',
        meta: fmtDelta(d.aov_pct) + '<span>per settled call</span>'
      },
    ];

    $('kpi-grid').innerHTML = cards.map((c) =>
      '<div class="card">' +
        '<div class="kpi-label">' + esc(c.label) + '</div>' +
        '<div class="kpi-value ' + c.valCls + '">' + esc(c.val) + '</div>' +
        '<div class="kpi-meta">' + c.meta + '</div>' +
      '</div>'
    ).join('');
  }

  function renderChart(report) {
    const series = report.daily_series || [];
    const svg = $('trend-chart-svg');
    const legend = $('chart-legend');
    const tooltip = $('chart-tooltip');
    tooltip.classList.add('hidden');

    if (series.length === 0) {
      svg.innerHTML = '';
      return;
    }

    const mode = state.chartMode;
    if (mode === 'financial') {
      legend.innerHTML =
        '<span class="legend-item"><span class="legend-dot" style="background:#60a5fa"></span>Revenue</span>' +
        '<span class="legend-item"><span class="legend-dot" style="background:#34d399"></span>Net Profit</span>' +
        '<span class="legend-item"><span class="legend-dot" style="background:#f87171"></span>Est. Cost</span>';
    } else {
      legend.innerHTML =
        '<span class="legend-item"><span class="legend-dot" style="background:#a78bfa"></span>Paid Calls</span>';
    }

    const W = 900, H = 220;
    const padL = 56, padR = 16, padT = 16, padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = mode === 'financial'
      ? series.flatMap((p) => [p.total_usdc, p.net_profit_usd, p.est_cost_usd])
      : series.map((p) => p.total_requests);
    const maxVal = Math.max(...vals, mode === 'financial' ? 0.01 : 1);
    const minVal = Math.min(0, ...vals);
    const range = (maxVal - minVal) || 1;

    const xOf = (i) => padL + (series.length === 1 ? plotW / 2 : (i / (series.length - 1)) * plotW);
    const yOf = (v) => padT + plotH - ((v - minVal) / range) * plotH;

    let gridHtml = '';
    for (let g = 0; g <= 4; g++) {
      const val = minVal + (range * g) / 4;
      const y = yOf(val);
      const label = mode === 'financial' ? fmtUsd(val, 3) : String(Math.round(val));
      gridHtml +=
        '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#27272a" stroke-dasharray="3,4" />' +
        '<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#8a8a97" font-size="11" font-family="monospace">' + esc(label) + '</text>';
    }

    // X axis labels (~6 labels max)
    const step = Math.max(1, Math.ceil(series.length / 6));
    let xLabels = '';
    for (let i = 0; i < series.length; i += step) {
      xLabels += '<text x="' + xOf(i) + '" y="' + (H - 6) + '" text-anchor="middle" fill="#8a8a97" font-size="11" font-family="monospace">' + esc(series[i].date.slice(5)) + '</text>';
    }

    let shapes = '';
    if (mode === 'financial') {
      const revPts = series.map((p, i) => xOf(i) + ',' + yOf(p.total_usdc)).join(' ');
      const profPts = series.map((p, i) => xOf(i) + ',' + yOf(p.net_profit_usd)).join(' ');
      const costPts = series.map((p, i) => xOf(i) + ',' + yOf(p.est_cost_usd)).join(' ');
      const areaD = 'M' + xOf(0) + ',' + yOf(0) + ' L' + series.map((p, i) => xOf(i) + ',' + yOf(p.total_usdc)).join(' L') + ' L' + xOf(series.length - 1) + ',' + yOf(0) + ' Z';
      shapes =
        '<defs><linearGradient id="revArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#60a5fa" stop-opacity="0.25"/><stop offset="100%" stop-color="#60a5fa" stop-opacity="0"/></linearGradient></defs>' +
        '<path d="' + areaD + '" fill="url(#revArea)" />' +
        '<polyline fill="none" stroke="#60a5fa" stroke-width="2.2" points="' + revPts + '" />' +
        '<polyline fill="none" stroke="#34d399" stroke-width="2" points="' + profPts + '" />' +
        '<polyline fill="none" stroke="#f87171" stroke-width="1.6" stroke-dasharray="4,3" points="' + costPts + '" />';
    } else {
      const barW = Math.max(3, Math.min(26, (plotW / series.length) * 0.65));
      shapes = series.map((p, i) => {
        const y = yOf(p.total_requests);
        const h = Math.max(1, yOf(0) - y);
        return '<rect x="' + (xOf(i) - barW / 2) + '" y="' + y + '" width="' + barW + '" height="' + h + '" rx="3" fill="#a78bfa" opacity="0.85" />';
      }).join('');
    }

    // Hover columns
    const colW = plotW / Math.max(1, series.length);
    const hitCols = series.map((p, i) => {
      const cx = xOf(i);
      const cy = yOf(mode === 'financial' ? p.total_usdc : p.total_requests);
      return '<g class="chart-hit" data-idx="' + i + '">' +
        '<rect x="' + (cx - colW / 2) + '" y="' + padT + '" width="' + colW + '" height="' + plotH + '" fill="transparent" />' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="3.5" fill="' + (mode === 'financial' ? '#60a5fa' : '#a78bfa') + '" opacity="0" class="hit-dot" />' +
      '</g>';
    }).join('');

    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.innerHTML = gridHtml + xLabels + shapes + hitCols;

    svg.querySelectorAll('.chart-hit').forEach((g) => {
      g.addEventListener('mouseenter', (ev) => {
        const idx = Number(g.getAttribute('data-idx'));
        const p = series[idx];
        const dot = g.querySelector('.hit-dot');
        if (dot) dot.setAttribute('opacity', '1');
        tooltip.innerHTML =
          '<div class="mono" style="font-weight:700;margin-bottom:.3rem">' + esc(p.date) + '</div>' +
          '<div>Revenue: <strong class="mono green">' + esc(fmtUsd(p.total_usdc)) + '</strong></div>' +
          '<div>Est. Cost: <strong class="mono red">' + esc(fmtUsd(p.est_cost_usd)) + '</strong></div>' +
          '<div>Net Profit: <strong class="mono">' + esc(fmtUsd(p.net_profit_usd)) + '</strong></div>' +
          '<div class="muted" style="margin-top:.25rem">Calls: ' + p.total_requests + ' · Agents: ' + p.unique_agents + '</div>' +
          '<div class="muted">x402: ' + esc(fmtUsd(p.x402_usdc)) + ' · ZC: ' + esc(fmtUsd(p.zeroclick_usdc)) + '</div>';
        tooltip.classList.remove('hidden');
        const boxRect = $('trend-chart-box').getBoundingClientRect();
        const x = Math.min(boxRect.width - 195, Math.max(8, ev.clientX - boxRect.left + 12));
        tooltip.style.left = x + 'px';
        tooltip.style.top = '10px';
      });
      g.addEventListener('mouseleave', () => {
        const dot = g.querySelector('.hit-dot');
        if (dot) dot.setAttribute('opacity', '0');
        tooltip.classList.add('hidden');
      });
    });
  }

  function renderRails(report) {
    const x = report.by_rail.x402;
    const z = report.by_rail.zeroclick;
    const total = (x.total_usdc || 0) + (z.total_usdc || 0);
    const xPct = total > 0 ? (x.total_usdc / total) * 100 : 50;
    const zPct = total > 0 ? (z.total_usdc / total) * 100 : 50;

    $('rail-panel').innerHTML =
      '<div class="rail-bar-track">' +
        '<div class="rail-seg-x402" style="width:' + xPct.toFixed(1) + '%"></div>' +
        '<div class="rail-seg-zc" style="width:' + zPct.toFixed(1) + '%"></div>' +
      '</div>' +
      '<div class="rail-grid">' +
        railBoxHtml('x402 (USDC on Base)', 'pill-blue', x) +
        railBoxHtml('ZeroClick Billing', 'pill-violet', z) +
      '</div>';
  }

  function railBoxHtml(title, badgeCls, r) {
    return '<div class="rail-box">' +
      '<div class="rail-name"><span>' + esc(title) + '</span><span class="pill ' + badgeCls + '">' + esc(fmtPct(r.revenue_share_pct)) + '</span></div>' +
      '<div class="rail-stat-row"><span class="muted">Revenue</span><span class="mono green">' + esc(fmtUsd(r.total_usdc)) + '</span></div>' +
      '<div class="rail-stat-row"><span class="muted">Est. Cost</span><span class="mono">' + esc(fmtUsd(r.est_cost_usd)) + '</span></div>' +
      '<div class="rail-stat-row"><span class="muted">Net Profit</span><span class="mono">' + esc(fmtUsd(r.net_profit_usd)) + '</span></div>' +
      '<div class="rail-stat-row"><span class="muted">Margin</span><span class="mono">' + esc(fmtPct(r.margin_pct)) + '</span></div>' +
      '<div class="rail-stat-row"><span class="muted">Calls / Agents</span><span class="mono">' + r.total_requests + ' / ' + r.unique_agents + '</span></div>' +
    '</div>';
  }

  function renderCosts(report) {
    const items = report.cost_providers || [];
    if (items.length === 0) {
      $('cost-panel').innerHTML = '<div class="empty-state" style="padding:1.75rem 1rem"><p>No billable upstream LLM/API cost entries recorded in this window.</p></div>';
      return;
    }
    const totalCost = items.reduce((s, i) => s + i.total_cost_usd, 0) || 1;
    $('cost-panel').innerHTML = items.map((c) => {
      const pct = Math.min(100, (c.total_cost_usd / totalCost) * 100);
      return '<div style="margin-bottom:.85rem">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;font-size:.83rem">' +
          '<span><strong class="mono">' + esc(c.provider) + '</strong> <span class="muted">/ ' + esc(c.source) + '</span></span>' +
          '<span class="mono">' + esc(fmtUsd(c.total_cost_usd, 5)) + ' <span class="muted">(' + c.call_count + ' calls)</span></span>' +
        '</div>' +
        '<div class="progress-mini"><div class="progress-mini-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
      '</div>';
    }).join('');
  }

  function renderEndpoints(report) {
    const eps = report.endpoints || [];
    $('endpoints-tbody').innerHTML = eps.map((e) => {
      let statusBadge = '<span class="pill pill-muted">Dormant</span>';
      if (e.total_requests > 0) {
        if (e.margin_pct !== null && e.margin_pct < 50) statusBadge = '<span class="pill pill-red">Thin Margin</span>';
        else if (e.margin_pct !== null && e.margin_pct < 75) statusBadge = '<span class="pill pill-amber">Watch</span>';
        else statusBadge = '<span class="pill pill-green">Healthy</span>';
      }
      const mCls = e.margin_pct === null ? 'muted' : e.margin_pct >= 70 ? 'green' : e.margin_pct >= 50 ? 'amber' : 'red';
      return '<tr>' +
        '<td><a href="#" class="ep-drill mono" data-ep="' + esc(e.endpoint) + '">' + esc(e.endpoint) + '</a></td>' +
        '<td><span class="pill ' + (e.category === 'sub-agent' ? 'pill-violet' : 'pill-blue') + '">' + esc(e.category) + '</span></td>' +
        '<td class="num">' + esc(fmtUsd(e.configured_price_usd, 3)) + '</td>' +
        '<td class="num">' + e.total_requests + '</td>' +
        '<td class="num green">' + esc(fmtUsd(e.total_usdc)) + '</td>' +
        '<td class="num">' + esc(fmtUsd(e.est_cost_usd)) + '</td>' +
        '<td class="num">' + esc(fmtUsd(e.net_profit_usd)) + '</td>' +
        '<td class="num ' + mCls + '">' + esc(fmtPct(e.margin_pct)) + '</td>' +
        '<td class="num muted">' + esc(fmtPct(e.revenue_share_pct)) + '</td>' +
        '<td>' + statusBadge + '</td>' +
      '</tr>';
    }).join('');

    $('endpoints-tbody').querySelectorAll('.ep-drill').forEach((a) => {
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        state.txService = a.getAttribute('data-ep') || '';
        state.txOffset = 0;
        $('tx-filter-service').value = state.txService;
        switchTab('transactions');
        loadTransactions();
      });
    });
  }

  function deriveAgentRetention(a) {
    if (a.retention_status) {
      return {
        status: a.retention_status,
        days: typeof a.days_since_last_seen === 'number' ? a.days_since_last_seen : null,
      };
    }
    const lastMs = a.last_seen ? Date.parse(a.last_seen) : NaN;
    const days = Number.isFinite(lastMs) ? Math.max(0, Math.round(((Date.now() - lastMs) / 86400000) * 10) / 10) : null;
    const isRepeat = (a.total_requests || 0) > 1;
    let status = 'active';
    if (days === null || days > 21) status = isRepeat ? 'churned' : 'single_call';
    else if (days > 7) status = isRepeat ? 'at_risk' : 'single_call';
    return { status, days };
  }

  function renderAgents(report) {
    const agents = report.top_agents || [];
    const enriched = agents.map((a) => ({ agent: a, ret: deriveAgentRetention(a) }));

    const counts = { active: 0, at_risk: 0, churned: 0, single_call: 0 };
    let atRiskSpend = 0;
    enriched.forEach(({ agent, ret }) => {
      counts[ret.status] = (counts[ret.status] || 0) + 1;
      if (ret.status === 'at_risk' || ret.status === 'churned') {
        atRiskSpend += Number(agent.total_usdc || 0);
      }
    });

    const summaryEl = $('agents-retention-summary');
    if (summaryEl) {
      summaryEl.innerHTML =
        '<span class="pill pill-green">Active &le;7d: ' + counts.active + '</span>' +
        '<span class="pill pill-amber">At Risk: ' + counts.at_risk + '</span>' +
        '<span class="pill pill-red">Churned: ' + counts.churned + '</span>' +
        '<span class="pill pill-muted">1-Call: ' + counts.single_call + '</span>' +
        (atRiskSpend > 0 ? '<span class="pill pill-red">' + esc(fmtUsd(atRiskSpend)) + ' churn risk</span>' : '');
    }

    const filter = state.agentFilterStatus || 'all';
    const filtered = enriched.filter(({ ret }) => {
      if (filter === 'churn_watch') return ret.status === 'at_risk' || ret.status === 'churned';
      if (filter === 'active') return ret.status === 'active';
      if (filter === 'single_call') return ret.status === 'single_call';
      return true;
    });

    if (filtered.length === 0) {
      $('agents-tbody').innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;padding:1.5rem">' +
        (agents.length === 0 ? 'No paying agents recorded in this window.' : 'No agents match the selected retention filter.') +
        '</td></tr>';
      return;
    }

    const badgeMap = {
      active: '<span class="pill pill-green">Active</span>',
      at_risk: '<span class="pill pill-amber">At Risk</span>',
      churned: '<span class="pill pill-red">Churned</span>',
      single_call: '<span class="pill pill-muted">1-Call</span>',
    };

    $('agents-tbody').innerHTML = filtered.map(({ agent: a, ret }) => {
      const ago = ret.days !== null ? ' (' + (ret.days < 1 ? '<1d' : Math.round(ret.days) + 'd') + ' ago)' : '';
      return '<tr>' +
        '<td class="mono">' + esc(shortId(a.agent_address)) + ' <button class="copy-btn" data-copy="' + esc(a.agent_address) + '" title="Copy full ID">⧉</button></td>' +
        '<td><span class="pill ' + (a.primary_rail === 'zeroclick' ? 'pill-violet' : 'pill-blue') + '">' + esc(a.primary_rail) + '</span></td>' +
        '<td class="num">' + a.total_requests + '</td>' +
        '<td class="num">' + a.distinct_endpoints + '</td>' +
        '<td><code>' + esc(a.favorite_endpoint) + '</code></td>' +
        '<td class="num green">' + esc(fmtUsd(a.total_usdc)) + '</td>' +
        '<td class="num">' + esc(fmtUsd(a.net_profit_usd)) + '</td>' +
        '<td>' + (badgeMap[ret.status] || badgeMap.single_call) + '</td>' +
        '<td class="mono muted">' + esc(fmtTime(a.last_seen) + ago) + '</td>' +
      '</tr>';
    }).join('');
    bindCopyButtons($('agents-tbody'));
    renderSingleCallDropoff(report);
    renderRetentionExperiment(report);
  }

  function renderRetentionExperiment(report) {
    const rt = report.retention_telemetry;
    const summaryEl = $('retention-ab-summary');
    const tbody = $('retention-ab-tbody');
    if (!tbody) return;

    if (!rt || !rt.abVariants) {
      if (summaryEl) summaryEl.innerHTML = '';
      tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:1.25rem">Retention telemetry unavailable.</td></tr>';
      return;
    }

    if (summaryEl) {
      const rateStr = rt.redemptionRatePct !== null ? rt.redemptionRatePct + '%' : '—';
      const leadPill = rt.leadingVariant
        ? '<span class="pill pill-green">Leading: Variant ' + esc(rt.leadingVariant) + '</span>'
        : '<span class="pill pill-muted">Collecting data</span>';
      summaryEl.innerHTML =
        '<span class="pill pill-blue">Minted: ' + rt.creditsMinted + '</span>' +
        '<span class="pill pill-green">Redeemed: ' + rt.creditsRedeemed + ' (' + esc(rateStr) + ')</span>' +
        '<span class="pill pill-amber">Rejected: ' + rt.creditsRejected + '</span>' +
        leadPill;
    }

    tbody.innerHTML = rt.abVariants.map((v) => {
      const isLeader = rt.leadingVariant === v.variant;
      const pill = isLeader ? 'pill-green' : 'pill-muted';
      return '<tr>' +
        '<td><span class="pill ' + pill + '">Variant ' + esc(v.variant) + '</span></td>' +
        '<td><code>' + esc(v.label) + '</code></td>' +
        '<td class="num">$' + Number(v.maxCreditUsd).toFixed(v.maxCreditUsd >= 0.01 ? 2 : 3) + '</td>' +
        '<td class="num">' + v.ttlDays + 'd</td>' +
        '<td class="num">' + v.minted + '</td>' +
        '<td class="num green">' + v.redeemed + '</td>' +
        '<td class="num">' + v.redemptionRatePct + '%</td>' +
      '</tr>';
    }).join('');
  }

  function renderSingleCallDropoff(report) {
    const dropoff = report.single_call_dropoff;
    const summaryEl = $('dropoff-summary');
    const tbody = $('dropoff-tbody');
    if (!tbody) return;

    if (!dropoff || !dropoff.by_entry_endpoint || dropoff.by_entry_endpoint.length === 0) {
      if (summaryEl) summaryEl.innerHTML = '';
      tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:1.25rem">No entry-endpoint cohort data in this window.</td></tr>';
      return;
    }

    if (summaryEl) {
      summaryEl.innerHTML =
        '<span class="pill pill-green">Repeat Rate: ' + esc(dropoff.repeat_rate_pct !== null ? dropoff.repeat_rate_pct + '%' : '—') + '</span>' +
        '<span class="pill pill-amber">Single-Call: ' + dropoff.single_call_agents + ' / ' + dropoff.total_agents + '</span>' +
        '<span class="pill pill-blue">x402 1-Call: ' + dropoff.by_rail.x402.single_call + '</span>' +
        '<span class="pill pill-violet">ZC 1-Call: ' + dropoff.by_rail.zeroclick.single_call + '</span>';
    }

    tbody.innerHTML = dropoff.by_entry_endpoint.map((row) => {
      const dropClass = row.dropoff_rate_pct >= 50 ? 'pill-red' : row.dropoff_rate_pct >= 25 ? 'pill-amber' : 'pill-green';
      return '<tr>' +
        '<td><code>' + esc(row.endpoint) + '</code></td>' +
        '<td class="num">' + row.total_first_time_agents + '</td>' +
        '<td class="num">' + row.single_call_agents + '</td>' +
        '<td class="num green">' + row.converted_agents + '</td>' +
        '<td class="num"><span class="pill ' + dropClass + '">' + row.dropoff_rate_pct + '%</span></td>' +
        '<td>' + (row.trial_credit_enabled ? '<span class="pill pill-green">Auto ($0.008)</span>' : '<span class="pill pill-muted">Bundle Only</span>') + '</td>' +
        '<td class="muted" style="font-size:.82rem">' + esc(row.recommended_trigger) + '</td>' +
      '</tr>';
    }).join('');
  }

  function populateTxServiceFilter(report) {
    const sel = $('tx-filter-service');
    const prev = state.txService;
    sel.innerHTML = '<option value="">All endpoints</option>' +
      (report.endpoints || []).map((e) =>
        '<option value="' + esc(e.endpoint) + '">' + esc(e.endpoint) + '</option>'
      ).join('');
    sel.value = prev;
  }

  /* ── AI GROWTH ADVISOR ── */
  async function loadProposals(runId) {
    try {
      const qs = runId ? ('?runId=' + encodeURIComponent(runId)) : '';
      const data = await apiFetch('/proposals' + qs);
      state.currentRun = data.currentRun || null;
      state.runs = data.runs || [];
      renderRunHistorySelect();
      renderAdvisorView();
    } catch (err) {
      if (err.message !== 'Unauthorized') showToast('Proposals error: ' + err.message);
    }
  }

  function renderRunHistorySelect() {
    const sel = $('run-history-select');
    if (state.runs.length === 0) {
      sel.innerHTML = '<option value="">No runs yet</option>';
      return;
    }
    sel.innerHTML = state.runs.map((r) => {
      const label = fmtTime(r.created_at) + ' · ' + (r.generator === 'gemini' ? (r.model || 'Gemini') : 'Heuristic') + ' · Score ' + r.health_score;
      const selected = state.currentRun && state.currentRun.id === r.id ? ' selected' : '';
      return '<option value="' + esc(r.id) + '"' + selected + '>' + esc(label) + '</option>';
    }).join('');
  }

  function renderAdvisorView() {
    const run = state.currentRun;
    const openCount = run ? run.proposals.filter((p) => p.status === 'proposed' || p.status === 'approved' || p.status === 'in_progress').length : 0;
    $('tab-advisor-count').textContent = String(openCount);

    if (!run) {
      $('advisor-content').innerHTML =
        '<div class="card empty-state">' +
          '<h3>No AI Growth Proposals Yet</h3>' +
          '<p style="max-width:480px;margin:.4rem auto 1.25rem">Run your AI Advisor to inspect live revenue, margins, billing rails, and catalog utilization — and receive a prioritized optimization &amp; growth plan.</p>' +
          '<button id="btn-first-proposal" class="btn btn-primary">Run First AI Growth Analysis</button>' +
        '</div>';
      const firstBtn = $('btn-first-proposal');
      if (firstBtn) firstBtn.addEventListener('click', triggerGenerateProposal);
      return;
    }

    const score = Math.max(0, Math.min(100, Number(run.health_score || 0)));
    const ringColor = score >= 75 ? '#34d399' : score >= 50 ? '#fbbf24' : '#f87171';
    const circ = 2 * Math.PI * 42;
    const offset = circ - (score / 100) * circ;

    const genBadge = run.generator === 'gemini'
      ? '<span class="pill pill-violet">AI · ' + esc(run.model || 'Gemini') + '</span>'
      : '<span class="pill pill-amber">Heuristic Engine (No Gemini Key)</span>';
    const costBadge = run.est_cost_usd !== null && run.est_cost_usd !== undefined
      ? '<span class="pill pill-muted">Analysis cost: ' + esc(fmtUsd(run.est_cost_usd, 5)) + '</span>'
      : '';

    const briefingHtml =
      '<div class="card mb-5">' +
        '<div class="card-header">' +
          '<div>' +
            '<div class="card-title">Executive Briefing</div>' +
            '<div class="card-sub">Generated ' + esc(fmtTime(run.created_at)) + ' UTC · ' + run.window_days + '-day telemetry window' + (run.focus ? ' · Focus: "' + esc(run.focus) + '"' : '') + '</div>' +
          '</div>' +
          '<div style="display:flex;gap:.45rem;flex-wrap:wrap">' + genBadge + costBadge + '</div>' +
        '</div>' +
        '<div class="briefing-grid">' +
          '<div class="score-ring-wrap">' +
            '<svg width="108" height="108" viewBox="0 0 108 108">' +
              '<circle cx="54" cy="54" r="42" stroke="#27272a" stroke-width="8" fill="none" />' +
              '<circle cx="54" cy="54" r="42" stroke="' + ringColor + '" stroke-width="8" fill="none" stroke-linecap="round" stroke-dasharray="' + circ.toFixed(1) + '" stroke-dashoffset="' + offset.toFixed(1) + '" transform="rotate(-90 54 54)" />' +
              '<text x="54" y="59" text-anchor="middle" fill="#ececf1" font-size="24" font-weight="700" font-family="monospace">' + score + '</text>' +
            '</svg>' +
            '<div style="font-size:.76rem;font-weight:700;margin-top:.3rem">Health Score</div>' +
            '<div class="muted" style="font-size:.72rem">out of 100</div>' +
          '</div>' +
          '<div>' +
            '<p style="font-size:.94rem;line-height:1.65">' + esc(run.executive_summary) + '</p>' +
            '<div class="forecast-strip">' +
              '<div class="forecast-item"><div class="label">30d Run Rate</div><div class="val mono green">' + esc(fmtUsd(run.growth_forecast.current_30d_run_rate_usd)) + '</div></div>' +
              '<div class="forecast-item"><div class="label">Projected 30d Upside</div><div class="val mono accent">+' + esc(run.growth_forecast.projected_30d_upside_pct) + '%</div></div>' +
              '<div class="forecast-item"><div class="label">Top Growth Lever</div><div class="val">' + esc(run.growth_forecast.top_growth_lever || '—') + '</div></div>' +
              '<div class="forecast-item"><div class="label">Primary Risk</div><div class="val amber">' + esc(run.growth_forecast.primary_risk || '—') + '</div></div>' +
            '</div>' +
            '<div class="steps-box-title" style="margin-top:.5rem">Key Telemetry Findings</div>' +
            '<ul class="findings-list">' +
              (run.key_findings || []).map((f) => '<li>' + esc(f) + '</li>').join('') +
            '</ul>' +
          '</div>' +
        '</div>' +
      '</div>';

    const filtered = (run.proposals || []).filter((p) => {
      if (state.proposalFilterStatus !== 'all' && p.status !== state.proposalFilterStatus) return false;
      if (state.proposalFilterCategory !== 'all' && p.category !== state.proposalFilterCategory) return false;
      return true;
    });

    const statuses = ['all', 'proposed', 'approved', 'in_progress', 'implemented', 'dismissed'];
    const categories = ['all', 'pricing', 'growth', 'retention', 'cost', 'product'];

    const filtersHtml =
      '<div class="filter-bar">' +
        '<div class="filter-group">' +
          statuses.map((s) =>
            '<button class="btn btn-sm ' + (state.proposalFilterStatus === s ? 'btn-primary' : 'btn-secondary') + ' prop-filter-status" data-status="' + s + '">' + esc(s.replace('_', ' ')) + '</button>'
          ).join('') +
        '</div>' +
        '<div class="filter-group">' +
          categories.map((c) =>
            '<button class="btn btn-sm ' + (state.proposalFilterCategory === c ? 'btn-primary' : 'btn-secondary') + ' prop-filter-cat" data-cat="' + c + '">' + esc(c) + '</button>'
          ).join('') +
        '</div>' +
      '</div>';

    const proposalsHtml = filtered.length === 0
      ? '<div class="card empty-state"><p>No proposals match the current filter.</p></div>'
      : '<div class="proposal-list">' + filtered.map(renderProposalCard).join('') + '</div>';

    $('advisor-content').innerHTML = briefingHtml + filtersHtml + proposalsHtml;

    $('advisor-content').querySelectorAll('.prop-filter-status').forEach((b) => {
      b.addEventListener('click', () => {
        state.proposalFilterStatus = b.getAttribute('data-status');
        renderAdvisorView();
      });
    });
    $('advisor-content').querySelectorAll('.prop-filter-cat').forEach((b) => {
      b.addEventListener('click', () => {
        state.proposalFilterCategory = b.getAttribute('data-cat');
        renderAdvisorView();
      });
    });
    $('advisor-content').querySelectorAll('.prop-status-btn').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-id');
        const status = b.getAttribute('data-status');
        await patchProposal(id, { status });
      });
    });
    $('advisor-content').querySelectorAll('.prop-note-save').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-id');
        const ta = document.querySelector('textarea[data-note-id="' + id + '"]');
        await patchProposal(id, { admin_notes: ta ? ta.value : '' });
      });
    });
  }

  function renderProposalCard(p) {
    const prioCls = p.priority === 'high' ? 'pill-red' : p.priority === 'medium' ? 'pill-amber' : 'pill-muted';
    const statusCls = {
      proposed: 'pill-blue',
      approved: 'pill-violet',
      in_progress: 'pill-amber',
      implemented: 'pill-green',
      dismissed: 'pill-muted',
    }[p.status] || 'pill-muted';

    const endpointsHtml = (p.target_endpoints || []).length > 0
      ? '<div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:.85rem">' +
          p.target_endpoints.map((ep) => '<code>' + esc(ep) + '</code>').join('') +
        '</div>'
      : '';

    return '<article class="proposal-card status-' + esc(p.status) + '">' +
      '<div class="proposal-top">' +
        '<div class="proposal-title">' + esc(p.title) + '</div>' +
        '<div class="proposal-badges">' +
          '<span class="pill ' + prioCls + '">' + esc(p.priority.toUpperCase()) + ' PRIORITY</span>' +
          '<span class="pill pill-blue">' + esc(p.category) + '</span>' +
          '<span class="pill pill-muted">effort: ' + esc(p.effort) + '</span>' +
          '<span class="pill ' + statusCls + '">' + esc(p.status.replace('_', ' ')) + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="impact-banner">Expected Impact: ' + esc(p.expected_impact) + '</div>' +
      '<p class="proposal-rationale">' + esc(p.rationale) + '</p>' +
      endpointsHtml +
      '<div class="steps-box">' +
        '<div class="steps-box-title">Recommended Action Plan</div>' +
        '<ol>' + (p.action_steps || []).map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>' +
      '</div>' +
      '<div class="proposal-footer">' +
        '<div style="display:flex;gap:.4rem;flex-wrap:wrap">' +
          '<button class="btn btn-secondary btn-sm prop-status-btn" data-id="' + esc(p.id) + '" data-status="approved">Approve</button>' +
          '<button class="btn btn-secondary btn-sm prop-status-btn" data-id="' + esc(p.id) + '" data-status="in_progress">In Progress</button>' +
          '<button class="btn btn-secondary btn-sm prop-status-btn" data-id="' + esc(p.id) + '" data-status="implemented">Mark Implemented</button>' +
          '<button class="btn btn-ghost btn-sm prop-status-btn" data-id="' + esc(p.id) + '" data-status="dismissed">Dismiss</button>' +
        '</div>' +
        '<span class="muted" style="font-size:.75rem">Updated ' + esc(fmtTime(p.updated_at)) + '</span>' +
      '</div>' +
      '<div class="notes-area">' +
        '<textarea data-note-id="' + esc(p.id) + '" placeholder="Add operator notes or implementation outcome...">' + esc(p.admin_notes || '') + '</textarea>' +
        '<button class="btn btn-secondary btn-sm prop-note-save" data-id="' + esc(p.id) + '">Save Note</button>' +
      '</div>' +
    '</article>';
  }

  async function triggerGenerateProposal() {
    const btn = $('btn-generate-proposal');
    const spinner = $('gen-spinner');
    const label = $('gen-label');
    const focus = ($('advisor-focus-input').value || '').trim();

    btn.disabled = true;
    spinner.classList.remove('hidden');
    label.textContent = 'Analyzing telemetry…';

    try {
      const data = await apiFetch('/proposals/generate', {
        method: 'POST',
        body: JSON.stringify({ days: state.days, focus: focus || undefined }),
      });
      state.currentRun = data.run;
      state.runs = data.runs || state.runs;
      state.proposalFilterStatus = 'all';
      state.proposalFilterCategory = 'all';
      renderRunHistorySelect();
      renderAdvisorView();
      showToast('New AI growth proposal generated (' + data.run.proposals.length + ' actions)');
    } catch (err) {
      if (err.message !== 'Unauthorized') showToast('Generation failed: ' + err.message);
    } finally {
      btn.disabled = false;
      spinner.classList.add('hidden');
      label.textContent = 'Generate AI Proposal';
    }
  }

  async function patchProposal(id, payload) {
    try {
      const data = await apiFetch('/proposals/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      if (state.currentRun && data.proposal) {
        state.currentRun.proposals = state.currentRun.proposals.map((p) =>
          p.id === id ? data.proposal : p
        );
        renderAdvisorView();
        showToast('Proposal updated');
      }
    } catch (err) {
      if (err.message !== 'Unauthorized') showToast('Update failed: ' + err.message);
    }
  }

  /* ── TRANSACTIONS ── */
  async function loadTransactions() {
    try {
      const params = new URLSearchParams({
        limit: String(state.txLimit),
        offset: String(state.txOffset),
      });
      if (state.txService) params.set('service', state.txService);
      if (state.txRail) params.set('rail', state.txRail);

      const data = await apiFetch('/transactions?' + params.toString());
      state.txTotal = data.total || 0;
      renderTransactions(data);
    } catch (err) {
      if (err.message !== 'Unauthorized') showToast('Transactions error: ' + err.message);
    }
  }

  function renderTransactions(data) {
    const rows = data.transactions || [];
    const tbody = $('tx-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;padding:1.75rem">No settled transactions match the selected filters.</td></tr>';
    } else {
      tbody.innerHTML = rows.map((t) => {
        const detailSummary = (t.cost_breakdown || []).length > 0
          ? t.cost_breakdown.map((c) => c.provider + ':' + c.source + ' (' + fmtUsd(c.usd, 5) + ')').join(', ')
          : '—';
        return '<tr>' +
          '<td class="mono muted">' + esc(fmtTime(t.timestamp)) + '</td>' +
          '<td><code>' + esc(t.service_endpoint) + '</code></td>' +
          '<td><span class="pill ' + (t.rail === 'zeroclick' ? 'pill-violet' : 'pill-blue') + '">' + esc(t.rail) + '</span></td>' +
          '<td class="mono">' + esc(shortId(t.agent_address)) + ' <button class="copy-btn" data-copy="' + esc(t.agent_address) + '">⧉</button></td>' +
          '<td class="num green">' + esc(fmtUsd(t.amount_usdc)) + '</td>' +
          '<td class="num">' + esc(fmtUsd(t.est_cost_usd, 5)) + '</td>' +
          '<td class="num ' + (t.net_profit_usd >= 0 ? '' : 'red') + '">' + esc(fmtUsd(t.net_profit_usd)) + '</td>' +
          '<td class="mono muted">' + esc(shortId(t.tx_hash)) + ' <button class="copy-btn" data-copy="' + esc(t.tx_hash) + '">⧉</button></td>' +
          '<td class="muted" style="font-size:.76rem;max-width:220px">' + esc(detailSummary) + '</td>' +
        '</tr>';
      }).join('');
      bindCopyButtons(tbody);
    }

    const start = state.txTotal === 0 ? 0 : state.txOffset + 1;
    const end = Math.min(state.txTotal, state.txOffset + rows.length);
    $('tx-page-info').textContent = 'Showing ' + start + '–' + end + ' of ' + state.txTotal;
    $('tx-prev').disabled = state.txOffset <= 0;
    $('tx-next').disabled = state.txOffset + state.txLimit >= state.txTotal;
  }

  /* ── SYSTEM HEALTH ── */
  function renderHealth(report) {
    const p = report.platform;
    const checks = p.health_checks || {};
    const statusPill = (st) => {
      if (st === 'ok' || st === true) return '<span class="pill pill-green">Operational</span>';
      if (st === 'connecting' || st === 'disabled') return '<span class="pill pill-amber">' + esc(st) + '</span>';
      return '<span class="pill pill-red">' + esc(st === false ? 'Not Configured' : st) + '</span>';
    };

    const cards = [
      {
        title: 'PostgreSQL Database',
        badge: statusPill(checks.postgres?.status || 'unknown'),
        lines: [
          'Latency: ' + (checks.postgres?.latencyMs ?? '—') + ' ms',
          checks.postgres?.detail || 'Transactions & proposal tables verified',
        ],
      },
      {
        title: 'Redis Response Cache',
        badge: statusPill(checks.redis?.status || (p.redis_configured ? 'ok' : 'disabled')),
        lines: [
          'Configured: ' + (p.redis_configured ? 'Yes' : 'No (set REDIS_URL for margin boost)'),
          checks.redis?.latencyMs !== undefined ? 'Latency: ' + checks.redis.latencyMs + ' ms' : (checks.redis?.detail || 'In-memory fallback active'),
        ],
      },
      {
        title: 'Gemini AI Engine',
        badge: statusPill(p.gemini_configured),
        lines: [
          'Lite: ' + p.gemini_models.lite,
          'Standard: ' + p.gemini_models.standard,
          'Deep: ' + p.gemini_models.deep,
        ],
      },
      {
        title: 'x402 Settlement Wallet',
        badge: statusPill(p.wallet_configured),
        lines: [
          'Network: ' + p.network,
          'Address: ' + shortId(p.wallet_address),
        ],
      },
      {
        title: 'ZeroClick Billing Rail',
        badge: statusPill(p.zeroclick_configured),
        lines: [
          p.zeroclick_configured ? 'Signed usage reporting & allowance checks active' : 'Set ZEROCLICK_* env vars to enable storefront rail',
        ],
      },
      {
        title: 'External Data Enrichment Keys',
        badge: statusPill(Object.values(p.external_apis).some(Boolean) ? 'ok' : 'disabled'),
        lines: [
          'Alpha Vantage: ' + (p.external_apis.alpha_vantage ? 'Active' : 'Fallback'),
          'NewsAPI: ' + (p.external_apis.news_api ? 'Active' : 'Google News RSS fallback'),
          'Hunter / Clearbit: ' + (p.external_apis.hunter ? 'Hunter' : '—') + ' / ' + (p.external_apis.clearbit ? 'Clearbit' : 'Gemini fallback'),
        ],
      },
      {
        title: 'Server Runtime',
        badge: '<span class="pill pill-blue">v' + esc(p.version) + '</span>',
        lines: [
          'Environment: ' + p.environment,
          'Uptime: ' + fmtUptime(p.uptime_seconds),
        ],
      },
    ];

    $('health-grid').innerHTML = cards.map((c) =>
      '<div class="health-card">' +
        '<div class="health-top"><strong>' + esc(c.title) + '</strong>' + c.badge + '</div>' +
        c.lines.map((l) => '<div class="muted mono" style="font-size:.78rem;margin-top:.25rem">' + esc(l) + '</div>').join('') +
      '</div>'
    ).join('');
  }

  function bindCopyButtons(container) {
    container.querySelectorAll('.copy-btn').forEach((b) => {
      b.addEventListener('click', () => {
        const val = b.getAttribute('data-copy') || '';
        if (navigator.clipboard) {
          navigator.clipboard.writeText(val).then(() => showToast('Copied to clipboard'));
        }
      });
    });
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.nav-tab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    ['reports', 'advisor', 'transactions', 'health'].forEach((t) => {
      $('view-' + t).classList.toggle('hidden', t !== tab);
    });
  }

  async function downloadExport(format) {
    try {
      const res = await fetch('/admin/api/export?days=' + state.days + '&format=' + format, {
        headers: { 'x-admin-key': state.apiKey }
      });
      if (!res.ok) throw new Error('Export failed (' + res.status + ')');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'aiscale-report-' + state.days + 'd.' + format;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Downloaded ' + format.toUpperCase() + ' report');
    } catch (err) {
      showToast(err.message);
    }
  }

  /* ── EVENT WIRING ── */
  $('auth-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const key = $('admin-key-input').value.trim();
    if (!key) return;
    unlockWithKey(key, $('remember-key').checked);
  });

  $('btn-logout').addEventListener('click', () => signOut());
  $('btn-refresh').addEventListener('click', () => {
    refreshAll().then(() => showToast('Dashboard refreshed'));
  });
  $('btn-export-csv').addEventListener('click', () => downloadExport('csv'));
  $('btn-export-json').addEventListener('click', () => downloadExport('json'));

  document.querySelectorAll('.nav-tab').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.getAttribute('data-tab')));
  });

  $('window-selector').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.days = Number(b.getAttribute('data-days')) || 30;
      $('window-selector').querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      loadReport();
    });
  });

  $('chart-mode').querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.chartMode = b.getAttribute('data-mode');
      $('chart-mode').querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (state.report) renderChart(state.report);
    });
  });

  $('btn-generate-proposal').addEventListener('click', triggerGenerateProposal);
  document.querySelectorAll('.chip').forEach((c) => {
    c.addEventListener('click', () => {
      $('advisor-focus-input').value = c.getAttribute('data-focus') || '';
    });
  });
  $('run-history-select').addEventListener('change', (e) => {
    const id = e.target.value;
    if (id) loadProposals(id);
  });

  $('tx-filter-service').addEventListener('change', (e) => {
    state.txService = e.target.value;
    state.txOffset = 0;
    loadTransactions();
  });
  $('tx-filter-rail').addEventListener('change', (e) => {
    state.txRail = e.target.value;
    state.txOffset = 0;
    loadTransactions();
  });
  $('tx-filter-reset').addEventListener('click', () => {
    state.txService = '';
    state.txRail = '';
    state.txOffset = 0;
    $('tx-filter-service').value = '';
    $('tx-filter-rail').value = '';
    loadTransactions();
  });
  $('tx-prev').addEventListener('click', () => {
    state.txOffset = Math.max(0, state.txOffset - state.txLimit);
    loadTransactions();
  });
  $('tx-next').addEventListener('click', () => {
    state.txOffset += state.txLimit;
    loadTransactions();
  });

  $('agents-filter-status').addEventListener('change', (e) => {
    state.agentFilterStatus = e.target.value || 'all';
    if (state.report) renderAgents(state.report);
  });

  // Auto-unlock if key is saved
  const savedKey = sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
  if (savedKey) {
    unlockWithKey(savedKey, Boolean(localStorage.getItem(STORAGE_KEY)));
  }
})();
</script>
</body>
</html>`;
}
