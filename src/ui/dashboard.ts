export interface DashboardOptions {
  projectName: string;
  version: string;
}

const DASHBOARD_CSS = String.raw`
:root {
  --bg: #070b14;
  --bg-2: #0b1120;
  --panel: #0f1728;
  --panel-2: #131d33;
  --panel-3: #1a2742;
  --border: #213050;
  --border-soft: #18243c;
  --text: #e8eefb;
  --muted: #8b9ab5;
  --faint: #5f6f8c;
  --accent: #8b7cff;
  --accent-2: #5cc8ff;
  --accent-soft: rgba(139, 124, 255, 0.14);
  --success: #33d6a6;
  --success-soft: rgba(51, 214, 166, 0.13);
  --warning: #f4b860;
  --warning-soft: rgba(244, 184, 96, 0.13);
  --danger: #ff6b81;
  --danger-soft: rgba(255, 107, 129, 0.13);
  --running: #6ea8fe;
  --running-soft: rgba(110, 168, 254, 0.14);
  --violet: #c4b5fd;
  --violet-soft: rgba(196, 181, 253, 0.14);
  --neutral-soft: rgba(139, 154, 181, 0.12);
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  --sans: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --radius: 14px;
  --shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; min-height: 100%; }
body {
  background:
    radial-gradient(1200px 500px at 12% -10%, rgba(139, 124, 255, 0.16), transparent 60%),
    radial-gradient(900px 420px at 95% 0%, rgba(92, 200, 255, 0.1), transparent 55%),
    var(--bg);
  color: var(--text);
  font-family: var(--sans);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent-2); text-decoration: none; }
a:hover { text-decoration: underline; }
button, input, select, textarea { font: inherit; color: inherit; }
code, pre, .mono { font-family: var(--mono); }
::selection { background: rgba(139, 124, 255, 0.35); }

.topbar {
  position: sticky; top: 0; z-index: 20;
  display: flex; align-items: center; gap: 18px;
  padding: 14px 28px;
  background: rgba(7, 11, 20, 0.82);
  backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--border-soft);
}
.brand { display: flex; align-items: center; gap: 12px; color: var(--text); text-decoration: none; }
.brand:hover { text-decoration: none; }
.brand-logo {
  width: 38px; height: 38px; border-radius: 11px;
  display: grid; place-items: center;
  background: linear-gradient(140deg, #8b7cff 0%, #5cc8ff 100%);
  color: #07101f; font-size: 19px; font-weight: 900;
  box-shadow: 0 8px 26px rgba(139, 124, 255, 0.4);
}
.brand-name { font-weight: 750; font-size: 18px; letter-spacing: -0.02em; }
.brand-sub { font-size: 11.5px; color: var(--muted); margin-top: -2px; }
.topbar-center { flex: 1; display: flex; align-items: center; gap: 10px; min-width: 0; }
.project-pill {
  display: inline-flex; align-items: center; gap: 8px; max-width: 100%;
  padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--panel); color: var(--muted); font-size: 12px; font-family: var(--mono);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.project-pill strong { color: var(--text); font-weight: 600; }
.topbar-right { display: flex; align-items: center; gap: 12px; }
.worker-pill {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 5px 11px; border-radius: 999px; font-size: 12px; color: var(--muted);
  border: 1px solid var(--border); background: var(--panel);
}
.worker-pill .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--warning); box-shadow: 0 0 0 3px rgba(244, 184, 96, 0.15); }
.worker-pill.online .dot { background: var(--success); box-shadow: 0 0 0 3px rgba(51, 214, 166, 0.15); }
.worker-pill.offline .dot { background: var(--danger); box-shadow: 0 0 0 3px rgba(255, 107, 129, 0.15); }

main { max-width: 1420px; margin: 0 auto; padding: 28px 28px 60px; }
.footer {
  max-width: 1420px; margin: 0 auto; padding: 0 28px 28px;
  display: flex; justify-content: space-between; gap: 12px; color: var(--faint); font-size: 12px;
}

.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 20px; flex-wrap: wrap; }
.page-title { font-size: 26px; font-weight: 750; letter-spacing: -0.025em; margin: 0; }
.page-sub { color: var(--muted); margin: 4px 0 0; font-size: 13.5px; }
.head-actions { display: flex; gap: 10px; flex-wrap: wrap; }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border);
  background: var(--panel-2); color: var(--text); cursor: pointer;
  font-weight: 600; font-size: 13px; transition: all 0.15s ease; white-space: nowrap;
}
.btn:hover { border-color: #33466e; background: var(--panel-3); }
.btn:active { transform: translateY(1px); }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.btn.primary { background: linear-gradient(135deg, #8b7cff, #6aa8ff); border-color: transparent; color: #07101f; }
.btn.primary:hover { filter: brightness(1.08); background: linear-gradient(135deg, #9a8dff, #7bb3ff); }
.btn.success { background: var(--success-soft); border-color: rgba(51, 214, 166, 0.45); color: #9df3da; }
.btn.success:hover { background: rgba(51, 214, 166, 0.22); }
.btn.danger { background: var(--danger-soft); border-color: rgba(255, 107, 129, 0.45); color: #ffb3c0; }
.btn.danger:hover { background: rgba(255, 107, 129, 0.22); }
.btn.ghost { background: transparent; }
.btn.small { padding: 5px 10px; font-size: 12px; border-radius: 8px; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }

.stats-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 14px; margin-bottom: 20px; }
.stat-card {
  background: linear-gradient(180deg, rgba(19, 29, 51, 0.92), rgba(15, 23, 40, 0.92));
  border: 1px solid var(--border-soft); border-radius: var(--radius); padding: 15px 17px;
  position: relative; overflow: hidden;
}
.stat-card::after { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px; background: var(--stat-color, var(--border)); opacity: 0.8; }
.stat-label { color: var(--muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 650; }
.stat-value { font-size: 27px; font-weight: 750; letter-spacing: -0.03em; margin-top: 4px; }
.stat-card.running { --stat-color: var(--running); }
.stat-card.waiting { --stat-color: var(--warning); }
.stat-card.completed { --stat-color: var(--success); }
.stat-card.failed { --stat-color: var(--danger); }
.stat-card.total { --stat-color: var(--violet); }

.panel {
  background: linear-gradient(180deg, rgba(15, 23, 40, 0.94), rgba(11, 17, 32, 0.94));
  border: 1px solid var(--border-soft); border-radius: var(--radius); box-shadow: var(--shadow);
  overflow: hidden;
}
.panel-toolbar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 14px 16px; border-bottom: 1px solid var(--border-soft);
}
.panel-toolbar .grow { flex: 1; }
.search-wrap { position: relative; flex: 1 1 240px; max-width: 380px; }
.search-wrap input[type="search"] { width: 100%; padding-left: 34px; }
.search-wrap::before {
  content: ""; position: absolute; left: 12px; top: 50%; width: 15px; height: 15px; transform: translateY(-56%);
  color: var(--faint); background-color: currentColor; pointer-events: none;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.4' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-3.6-3.6'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.4' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-3.6-3.6'/%3E%3C/svg%3E") center / contain no-repeat;
}
input[type="text"], input[type="search"], select, textarea {
  width: 100%; background: var(--bg-2); border: 1px solid var(--border); border-radius: 10px;
  padding: 8px 11px; color: var(--text); outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(139, 124, 255, 0.16); }
textarea { resize: vertical; font-family: var(--mono); font-size: 12.5px; line-height: 1.55; }
select { min-width: 150px; width: auto; cursor: pointer; }
.filter-label { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th {
  text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em;
  color: var(--faint); font-weight: 650; padding: 11px 16px; border-bottom: 1px solid var(--border-soft);
  background: rgba(7, 11, 20, 0.35); white-space: nowrap;
}
td { padding: 12px 16px; border-bottom: 1px solid rgba(24, 36, 60, 0.65); vertical-align: middle; }
tr:last-child td { border-bottom: none; }
tbody tr.clickable { cursor: pointer; transition: background 0.12s ease; }
tbody tr.clickable:hover { background: rgba(139, 124, 255, 0.06); }
.td-mono { font-family: var(--mono); font-size: 12.5px; }
.td-muted { color: var(--muted); font-size: 12.5px; }
.run-link { font-family: var(--mono); font-size: 12.5px; font-weight: 600; }
.workflow-name { font-weight: 600; }

.badge {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px;
  font-size: 11.5px; font-weight: 650; letter-spacing: 0.01em; border: 1px solid transparent; white-space: nowrap;
}
.badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.badge.pending { background: var(--violet-soft); color: var(--violet); border-color: rgba(196, 181, 253, 0.3); }
.badge.running { background: var(--running-soft); color: var(--running); border-color: rgba(110, 168, 254, 0.35); }
.badge.waiting { background: var(--warning-soft); color: var(--warning); border-color: rgba(244, 184, 96, 0.35); }
.badge.completed { background: var(--success-soft); color: var(--success); border-color: rgba(51, 214, 166, 0.35); }
.badge.failed { background: var(--danger-soft); color: var(--danger); border-color: rgba(255, 107, 129, 0.35); }
.badge.cancelled { background: var(--neutral-soft); color: #a9b6cc; border-color: rgba(139, 154, 181, 0.3); }
.badge.running::before { animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.tag {
  display: inline-flex; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 650;
  background: var(--neutral-soft); color: var(--muted); border: 1px solid var(--border);
}
.tag.custom { background: var(--accent-soft); color: #c9c0ff; border-color: rgba(139, 124, 255, 0.35); }
.tag.builtin { background: var(--running-soft); color: #a9c9ff; border-color: rgba(110, 168, 254, 0.3); }

.empty-state { padding: 56px 20px; text-align: center; color: var(--muted); }
.empty-state .big { font-size: 17px; color: var(--text); font-weight: 650; margin-bottom: 6px; }
.empty-state .emoji { font-size: 30px; display: block; margin-bottom: 8px; opacity: 0.8; }

.workflow-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 16px; }
.workflow-card {
  background: linear-gradient(180deg, rgba(19, 29, 51, 0.94), rgba(13, 20, 36, 0.94));
  border: 1px solid var(--border-soft); border-radius: var(--radius); padding: 18px;
  display: flex; flex-direction: column; gap: 12px; transition: border-color 0.15s ease, transform 0.15s ease;
}
.workflow-card:hover { border-color: #31466f; transform: translateY(-1px); }
.workflow-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.workflow-card-name { font-family: var(--mono); font-weight: 650; font-size: 13.5px; word-break: break-all; }
.workflow-card-desc { color: var(--muted); font-size: 13px; min-height: 38px; }
.workflow-card-meta { font-size: 11.5px; color: var(--faint); font-family: var(--mono); word-break: break-all; }
.workflow-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: auto; padding-top: 4px; }
details.example { border: 1px solid var(--border-soft); border-radius: 9px; background: rgba(7, 11, 20, 0.5); padding: 8px 10px; }
details.example summary { cursor: pointer; color: var(--muted); font-size: 12px; font-weight: 600; }
details.example pre { margin: 8px 0 0; font-size: 11.5px; color: #b9c6dd; overflow: auto; max-height: 150px; }
.alert { border-radius: 12px; padding: 12px 14px; margin-bottom: 16px; border: 1px solid; font-size: 13px; }
.alert.error { background: var(--danger-soft); border-color: rgba(255, 107, 129, 0.35); color: #ffc0ca; }
.alert.warn { background: var(--warning-soft); border-color: rgba(244, 184, 96, 0.35); color: #ffe0b0; }
.alert .alert-title { font-weight: 700; margin-bottom: 4px; }
.alert ul { margin: 6px 0 0; padding-left: 18px; }
.alert li { margin: 3px 0; font-family: var(--mono); font-size: 12px; word-break: break-word; }

.back-link { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; font-weight: 600; margin-bottom: 14px; }
.back-link:hover { color: var(--text); text-decoration: none; }
.run-header {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  background: linear-gradient(180deg, rgba(19, 29, 51, 0.94), rgba(12, 19, 34, 0.94));
  border: 1px solid var(--border-soft); border-radius: var(--radius); padding: 18px 20px; margin-bottom: 16px;
  position: relative; overflow: hidden;
}
.run-header::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 3px; background: linear-gradient(180deg, var(--accent), var(--accent-2)); }
.run-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.run-title { font-size: 19px; font-weight: 720; letter-spacing: -0.02em; }
.run-id-row { display: flex; align-items: center; gap: 8px; margin-top: 7px; flex-wrap: wrap; color: var(--muted); font-size: 12.5px; }
.run-id { font-family: var(--mono); color: #c2d0e8; background: rgba(7, 11, 20, 0.55); border: 1px solid var(--border-soft); padding: 2px 8px; border-radius: 7px; }
.icon-btn { background: transparent; border: 1px solid transparent; color: var(--muted); cursor: pointer; border-radius: 7px; padding: 2px 6px; font-size: 12px; }
.icon-btn:hover { color: var(--text); border-color: var(--border); background: var(--panel-2); }
.run-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.action-banner {
  border-radius: var(--radius); padding: 16px 18px; margin-bottom: 16px;
  background: linear-gradient(120deg, rgba(244, 184, 96, 0.14), rgba(139, 124, 255, 0.1));
  border: 1px solid rgba(244, 184, 96, 0.4);
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
}
.action-banner.signal { border-color: rgba(139, 124, 255, 0.45); background: linear-gradient(120deg, rgba(139, 124, 255, 0.14), rgba(92, 200, 255, 0.08)); }
.action-banner-title { font-weight: 700; font-size: 14.5px; display: flex; align-items: center; gap: 8px; }
.action-banner-desc { color: var(--muted); font-size: 12.5px; margin-top: 3px; }
.action-banner-buttons { display: flex; gap: 9px; flex-wrap: wrap; }

.detail-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.65fr); gap: 16px; margin-bottom: 16px; align-items: start; }
.card { background: linear-gradient(180deg, rgba(15, 23, 40, 0.94), rgba(11, 17, 32, 0.94)); border: 1px solid var(--border-soft); border-radius: var(--radius); overflow: hidden; }
.card-head { padding: 12px 16px; border-bottom: 1px solid var(--border-soft); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.card-title { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 700; }
.card-body { padding: 14px 16px; }
pre.code-block {
  margin: 0; background: rgba(5, 8, 15, 0.7); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 12px 13px; font-size: 12px; line-height: 1.6; color: #c7d5ec; overflow: auto; max-height: 280px; white-space: pre-wrap; word-break: break-word;
}
.error-block { border-color: rgba(255, 107, 129, 0.35); background: rgba(255, 107, 129, 0.07); color: #ffc0ca; }
.kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; }
.kv-item .kv-label { color: var(--faint); font-size: 11px; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 650; }
.kv-item .kv-val { margin-top: 2px; font-size: 12.5px; color: #cfdaee; word-break: break-word; }
.kv-item .kv-val.mono { font-family: var(--mono); font-size: 12px; }
.section-title { font-size: 15px; font-weight: 700; margin: 20px 0 10px; letter-spacing: -0.01em; }
.card + .card { margin-top: 14px; }

.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border-soft); margin-bottom: 0; padding: 0 10px; background: rgba(7, 11, 20, 0.28); overflow-x: auto; }
.tab-btn {
  background: transparent; border: none; border-bottom: 2px solid transparent; color: var(--muted);
  padding: 11px 12px; cursor: pointer; font-weight: 600; font-size: 12.5px; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 7px;
}
.tab-btn:hover { color: var(--text); }
.tab-btn.active { color: var(--text); border-bottom-color: var(--accent); }
.tab-count { background: var(--neutral-soft); color: var(--muted); border-radius: 999px; padding: 1px 7px; font-size: 11px; }
.tab-panel { padding: 16px 18px; }

.timeline { list-style: none; margin: 0; padding: 0; position: relative; }
.timeline::before { content: ""; position: absolute; left: 13px; top: 6px; bottom: 6px; width: 2px; background: linear-gradient(180deg, var(--border), rgba(33, 48, 80, 0.25)); }
.timeline-item { position: relative; display: flex; gap: 13px; padding: 0 0 16px 0; }
.timeline-item:last-child { padding-bottom: 0; }
.timeline-dot {
  flex: 0 0 28px; width: 28px; height: 28px; border-radius: 9px; display: grid; place-items: center;
  background: var(--panel-2); border: 1px solid var(--border); color: var(--muted); font-size: 12px; z-index: 1;
}
.timeline-item.success .timeline-dot { background: var(--success-soft); border-color: rgba(51, 214, 166, 0.35); color: var(--success); }
.timeline-item.danger .timeline-dot { background: var(--danger-soft); border-color: rgba(255, 107, 129, 0.35); color: var(--danger); }
.timeline-item.warning .timeline-dot { background: var(--warning-soft); border-color: rgba(244, 184, 96, 0.35); color: var(--warning); }
.timeline-item.info .timeline-dot { background: var(--running-soft); border-color: rgba(110, 168, 254, 0.35); color: var(--running); }
.timeline-item.violet .timeline-dot { background: var(--accent-soft); border-color: rgba(139, 124, 255, 0.35); color: var(--violet); }
.timeline-body { flex: 1; min-width: 0; padding-top: 3px; }
.timeline-head { display: flex; align-items: baseline; gap: 9px; flex-wrap: wrap; }
.event-type { font-family: var(--mono); font-size: 11.5px; color: #a7b9d8; font-weight: 600; }
.timeline-summary { font-size: 13px; color: #d7e2f5; word-break: break-word; }
.timeline-time { margin-left: auto; color: var(--faint); font-size: 11.5px; white-space: nowrap; }
.event-data { margin-top: 7px; border: 1px solid var(--border-soft); border-radius: 8px; background: rgba(5, 8, 15, 0.45); }
.event-data summary { cursor: pointer; padding: 5px 9px; color: var(--muted); font-size: 11.5px; font-weight: 600; outline: none; }
.event-data pre { margin: 0; padding: 9px 11px; border-top: 1px solid var(--border-soft); font-size: 11.5px; line-height: 1.55; color: #b9c7de; overflow: auto; max-height: 220px; white-space: pre-wrap; word-break: break-word; }

.subtle-empty { color: var(--muted); font-size: 13px; padding: 20px 0; text-align: center; }
.op-name { font-family: var(--mono); font-size: 12px; }

.modal-backdrop {
  position: fixed; inset: 0; z-index: 60; background: rgba(3, 6, 12, 0.72);
  backdrop-filter: blur(5px); display: flex; align-items: flex-start; justify-content: center;
  padding: 7vh 16px 16px; overflow-y: auto;
}
.modal {
  width: min(680px, 100%); background: linear-gradient(180deg, #111a2e, #0c1324);
  border: 1px solid #2a3a5c; border-radius: 18px; box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6);
  animation: modalIn 0.16s ease-out;
}
@keyframes modalIn { from { opacity: 0; transform: translateY(6px) scale(0.99); } to { opacity: 1; transform: none; } }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 17px 20px 14px; border-bottom: 1px solid var(--border-soft); }
.modal-title { font-size: 16px; font-weight: 720; }
.modal-close { background: transparent; border: none; color: var(--muted); cursor: pointer; font-size: 20px; line-height: 1; padding: 2px 6px; border-radius: 8px; }
.modal-close:hover { color: var(--text); background: var(--panel-3); }
.modal-body { padding: 17px 20px; display: flex; flex-direction: column; gap: 13px; }
.modal-foot { display: flex; justify-content: flex-end; gap: 9px; padding: 14px 20px 18px; border-top: 1px solid var(--border-soft); }
.field { display: flex; flex-direction: column; gap: 5px; }
.field label { font-size: 12px; font-weight: 650; color: #b8c7df; }
.field .hint { font-size: 11.5px; color: var(--faint); }
.form-error { color: #ffb3c0; font-size: 12.5px; background: var(--danger-soft); border: 1px solid rgba(255, 107, 129, 0.35); border-radius: 9px; padding: 8px 10px; display: none; }
.form-error.show { display: block; }

#toast-stack { position: fixed; right: 20px; bottom: 20px; z-index: 80; display: flex; flex-direction: column; gap: 8px; max-width: min(380px, calc(100vw - 32px)); }
.toast {
  background: #16223a; border: 1px solid #2b3f66; border-radius: 11px; padding: 10px 13px; font-size: 13px;
  box-shadow: 0 16px 38px rgba(0, 0, 0, 0.45); animation: toastIn 0.2s ease-out;
}
.toast.success { border-color: rgba(51, 214, 166, 0.5); color: #a8f3df; }
.toast.error { border-color: rgba(255, 107, 129, 0.5); color: #ffc0ca; }
@keyframes toastIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

.topnav { display: flex; align-items: center; gap: 3px; padding: 3px; border: 1px solid var(--border); border-radius: 11px; background: rgba(15, 23, 40, 0.72); flex-shrink: 0; }
.topnav-link { padding: 5px 11px; border-radius: 8px; color: var(--muted); font-size: 12.5px; font-weight: 650; text-decoration: none; white-space: nowrap; transition: all 0.15s ease; }
.topnav-link:hover { color: var(--text); background: rgba(255, 255, 255, 0.045); text-decoration: none; }
.topnav-link.active { color: #07101f; background: linear-gradient(135deg, #8b7cff, #6aa8ff); }
.badge.active { background: var(--running-soft); color: var(--running); border-color: rgba(110, 168, 254, 0.35); }
.badge.awaiting-approval { background: var(--warning-soft); color: var(--warning); border-color: rgba(244, 184, 96, 0.35); }
.badge.paused { background: var(--violet-soft); color: var(--violet); border-color: rgba(196, 181, 253, 0.3); }
.badge.blocked { background: var(--danger-soft); color: var(--danger); border-color: rgba(255, 107, 129, 0.35); }
.badge.done { background: var(--success-soft); color: var(--success); border-color: rgba(51, 214, 166, 0.35); }
.badge.abandoned { background: var(--neutral-soft); color: #a9b6cc; border-color: rgba(139, 154, 181, 0.3); }
.badge.doing { background: var(--running-soft); color: var(--running); border-color: rgba(110, 168, 254, 0.35); }
.badge.todo { background: var(--neutral-soft); color: #a9b6cc; border-color: rgba(139, 154, 181, 0.3); }
.badge.skipped { background: var(--neutral-soft); color: var(--faint); border-color: rgba(139, 154, 181, 0.25); }
.badge.met { background: var(--success-soft); color: var(--success); border-color: rgba(51, 214, 166, 0.35); }
.badge.open { background: var(--warning-soft); color: var(--warning); border-color: rgba(244, 184, 96, 0.35); }
.badge.resolved { background: var(--success-soft); color: var(--success); border-color: rgba(51, 214, 166, 0.35); }
.badge.accepted { background: var(--neutral-soft); color: #a9b6cc; border-color: rgba(139, 154, 181, 0.3); }
.badge.pass { background: var(--success-soft); color: var(--success); border-color: rgba(51, 214, 166, 0.35); }
.badge.fail { background: var(--danger-soft); color: var(--danger); border-color: rgba(255, 107, 129, 0.35); }
.badge.blocker, .badge.major { background: var(--danger-soft); color: var(--danger); border-color: rgba(255, 107, 129, 0.35); }
.badge.minor { background: var(--warning-soft); color: var(--warning); border-color: rgba(244, 184, 96, 0.35); }
.badge.nit { background: var(--neutral-soft); color: #a9b6cc; border-color: rgba(139, 154, 181, 0.3); }
.badge.autopilot { background: var(--accent-soft); color: #c9c0ff; border-color: rgba(139, 124, 255, 0.35); }
.badge.guided { background: var(--running-soft); color: #a9c9ff; border-color: rgba(110, 168, 254, 0.3); }
.lifecycle-grid { display: grid; gap: 14px; }
.lifecycle-card {
  display: block; color: inherit; text-decoration: none; padding: 17px 18px;
  background: linear-gradient(180deg, rgba(19, 29, 51, 0.92), rgba(15, 23, 40, 0.94));
  border: 1px solid var(--border-soft); border-radius: var(--radius);
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.lifecycle-card:hover { border-color: rgba(139, 124, 255, 0.5); text-decoration: none; transform: translateY(-1px); }
.lifecycle-card-head { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin-bottom: 5px; }
.lifecycle-card-title { font-weight: 700; font-size: 15.5px; letter-spacing: -0.01em; margin-right: 2px; }
.lifecycle-card-id { font-family: var(--mono); font-size: 11.5px; color: var(--faint); }
.lifecycle-goal { color: var(--muted); font-size: 13px; margin: 6px 0 12px; }
.phase-chain { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 10px 0; }
.phase-step {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: rgba(15, 23, 40, 0.7); color: var(--faint);
  font-size: 11.5px; font-weight: 650; white-space: nowrap;
}
.phase-step.done { color: #9df3da; border-color: rgba(51, 214, 166, 0.3); background: var(--success-soft); }
.phase-step.current { color: #07101f; border-color: transparent; background: linear-gradient(135deg, #8b7cff, #6aa8ff); box-shadow: 0 0 0 3px rgba(139, 124, 255, 0.16); }
.phase-step.phase-debug { color: #ffb3c0; border-color: rgba(255, 107, 129, 0.4); background: var(--danger-soft); }
.phase-arrow { color: var(--faint); font-size: 11px; }
.progress-row { display: flex; gap: 18px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
.progress-item { flex: 1; min-width: 180px; }
.progress-label { display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--muted); margin-bottom: 5px; }
.progress-bar { height: 7px; border-radius: 999px; background: rgba(139, 154, 181, 0.16); overflow: hidden; }
.progress-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #8b7cff, #5cc8ff); transition: width 0.3s ease; }
.progress-fill.success { background: linear-gradient(90deg, #2bbd90, #5cc8ff); }
.lifecycle-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 13px; padding-top: 11px; border-top: 1px solid var(--border-soft); color: var(--faint); font-size: 12px; }
.lifecycle-meta-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.lifecycle-detail-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 16px; align-items: start; }
.lifecycle-section-list { display: flex; flex-direction: column; gap: 9px; }
.lifecycle-item { padding: 10px 12px; border: 1px solid var(--border-soft); border-radius: 11px; background: rgba(15, 23, 40, 0.55); }
.lifecycle-item-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.lifecycle-item-title { font-weight: 600; font-size: 13px; }
.lifecycle-item-detail { color: var(--muted); font-size: 12.5px; margin-top: 4px; white-space: pre-wrap; word-break: break-word; }
.lifecycle-item-meta { color: var(--faint); font-size: 11.5px; margin-top: 4px; }
.artifact-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.artifact-tab { padding: 4px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--panel-2); color: var(--muted); cursor: pointer; font-size: 12px; font-weight: 600; }
.artifact-tab:hover { color: var(--text); border-color: #33466e; }
.artifact-tab.active { color: #07101f; background: linear-gradient(135deg, #8b7cff, #6aa8ff); border-color: transparent; }
.artifact-text { max-height: 520px; overflow: auto; white-space: pre-wrap; word-break: break-word; margin: 0; }
.alert.info { border-color: rgba(110, 168, 254, 0.32); background: rgba(110, 168, 254, 0.08); color: #cfe2ff; }
.lifecycle-banner { padding: 12px 15px; border: 1px solid var(--border); border-radius: 12px; margin-bottom: 16px; font-size: 13px; color: var(--muted); background: rgba(15, 23, 40, 0.65); }
.lifecycle-banner strong { color: var(--text); }
.chat-shell { border: 1px solid var(--border-soft); border-radius: 12px; overflow: hidden; background: rgba(7, 11, 20, 0.52); }
.chat-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 9px 12px; border-bottom: 1px solid var(--border-soft); background: rgba(19, 29, 51, 0.65); }
.chat-head-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.chat-head-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.chat-live { display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 800; letter-spacing: 0.06em; color: #9df3da; background: var(--success-soft); border: 1px solid rgba(51, 214, 166, 0.38); }
.chat-live-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--success); box-shadow: 0 0 0 3px rgba(51, 214, 166, 0.18); animation: chatPulse 1.2s ease-in-out infinite; }
@keyframes chatPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
.chat-status { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 750; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); background: var(--neutral-soft); border: 1px solid var(--border); }
.chat-title { font-size: 12.5px; font-weight: 650; color: var(--text); }
.chat-sub { font-family: var(--mono); font-size: 11px; color: var(--faint); overflow: hidden; text-overflow: ellipsis; }
.chat-sessions { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 9px; }
.chat-session-btn { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 9px; border: 1px solid var(--border); background: var(--panel-2); color: var(--muted); font-size: 12px; font-weight: 600; cursor: pointer; }
.chat-session-btn:hover { color: var(--text); border-color: #33466e; }
.chat-session-btn.active { color: #07101f; background: linear-gradient(135deg, #8b7cff, #6aa8ff); border-color: transparent; }
.chat-session-btn .chat-live-dot { box-shadow: none; }
.chat-log { max-height: 560px; min-height: 110px; overflow-y: auto; padding: 14px 14px 16px; display: flex; flex-direction: column; gap: 13px; scroll-behavior: auto; }
.chat-log:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.chat-loading, .chat-empty, .chat-unavailable { padding: 18px 14px; color: var(--muted); font-size: 13px; display: flex; align-items: center; gap: 8px; }
.chat-unavailable { color: #ffccd4; background: var(--danger-soft); border: 1px solid rgba(255, 107, 129, 0.25); border-radius: 10px; display: block; }
.chat-msg { border-radius: 12px; padding: 10px 12px; border: 1px solid var(--border-soft); background: rgba(15, 23, 40, 0.62); }
.chat-msg.user { background: rgba(139, 124, 255, 0.1); border-color: rgba(139, 124, 255, 0.32); }
.chat-msg.assistant { background: rgba(11, 17, 32, 0.76); }
.chat-msg.synthetic, .chat-msg.system { background: rgba(139, 154, 181, 0.06); border-style: dashed; }
.chat-msg-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.chat-role { font-size: 11px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: var(--accent-2); }
.chat-msg.user .chat-role { color: var(--violet); }
.chat-msg.assistant .chat-role { color: #8ee6d2; }
.chat-msg.synthetic .chat-role, .chat-msg.system .chat-role { color: var(--muted); }
.chat-msg-meta { font-family: var(--mono); font-size: 10.5px; color: var(--faint); }
.chat-finish { font-family: var(--mono); font-size: 10px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
.chat-msg-body { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.chat-text { white-space: pre-wrap; word-break: break-word; color: var(--text); font-size: 13.5px; line-height: 1.58; }
.chat-thinking { border-left: 2px solid rgba(139, 124, 255, 0.45); padding-left: 10px; }
.chat-thinking > summary { cursor: pointer; color: var(--muted); font-size: 12px; font-weight: 650; user-select: none; list-style: none; }
.chat-thinking > summary::-webkit-details-marker { display: none; }
.chat-thinking > summary::before { content: "▸ "; color: var(--faint); }
.chat-thinking[open] > summary::before { content: "▾ "; }
.chat-thinking-body { margin-top: 5px; white-space: pre-wrap; word-break: break-word; color: var(--muted); font-size: 12.5px; line-height: 1.55; font-style: italic; }
.chat-tool { border: 1px solid var(--border); border-radius: 10px; background: rgba(15, 23, 40, 0.78); overflow: hidden; }
.chat-tool.tool-running, .chat-tool.tool-streaming { border-color: rgba(110, 168, 254, 0.5); }
.chat-tool.tool-completed { border-color: rgba(51, 214, 166, 0.3); }
.chat-tool.tool-error { border-color: rgba(255, 107, 129, 0.45); }
.chat-tool-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding: 7px 10px; background: rgba(19, 29, 51, 0.68); }
.chat-tool-icon { font-size: 11px; color: var(--muted); width: 13px; text-align: center; }
.chat-tool-name { font-family: var(--mono); font-size: 12px; font-weight: 700; color: var(--text); }
.chat-tool-title { font-size: 11.5px; color: var(--muted); }
.chat-tool-status { margin-left: auto; }
.chat-tool-dur { font-family: var(--mono); font-size: 10.5px; color: var(--faint); }
.chat-tool-summary { padding: 6px 10px 0; font-size: 12px; color: var(--muted); word-break: break-word; }
.chat-tool-summary code { white-space: pre-wrap; word-break: break-word; }
.chat-tool-detail { padding: 4px 10px 6px; font-size: 12px; }
.chat-tool-detail > summary { cursor: pointer; color: var(--faint); font-size: 11.5px; font-weight: 600; user-select: none; }
.chat-tool-detail pre, .chat-tool-output { margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: rgba(5, 8, 15, 0.75); border: 1px solid var(--border-soft); font-family: var(--mono); font-size: 11.5px; line-height: 1.5; color: #c9d5eb; white-space: pre-wrap; word-break: break-word; max-height: 230px; overflow: auto; }
.chat-tool-output { margin: 0 10px 10px; }
.chat-tool-error { padding: 7px 10px 0; color: #ffb3c0; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
.chat-error { color: #ffb3c0; background: var(--danger-soft); border: 1px solid rgba(255, 107, 129, 0.3); border-radius: 9px; padding: 7px 10px; font-size: 12.5px; white-space: pre-wrap; }
.chat-msg-usage { font-family: var(--mono); font-size: 10.5px; color: var(--faint); }
.chat-foot { padding: 6px 12px; border-top: 1px solid var(--border-soft); color: var(--faint); font-size: 11px; display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.chat-card-body { padding: 0 !important; }
.lifecycle-activity { margin-bottom: 16px; }
.action-banner-inline { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }

@media (max-width: 1050px) {
  .detail-grid { grid-template-columns: 1fr; }
  .stats-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .lifecycle-detail-grid { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .topbar { padding: 11px 15px; flex-wrap: wrap; gap: 10px; }
  .topbar-center { order: 3; flex-basis: 100%; }
  .brand-sub { display: none; }
  main { padding: 18px 15px 46px; }
  .footer { padding: 0 15px 20px; flex-direction: column; gap: 4px; }
  .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .page-title { font-size: 22px; }
  .kv-grid { grid-template-columns: 1fr; }
  .run-header { padding: 15px; }
  .tab-panel { padding: 13px; }
  th, td { padding: 10px 12px; }
  .chat-log { max-height: 480px; padding: 10px; }
  .chat-head { padding: 8px 10px; }
  .chat-msg { padding: 9px 10px; }
}
`;

const DASHBOARD_JS = String.raw`
(function () {
  'use strict';
  var CFG = window.__DURFLOW_CONFIG__ || { projectName: 'project', version: '0.1.0' };
  var state = {
    view: 'runs',
    runs: [],
    total: 0,
    counts: {},
    filters: { search: '', status: '', workflow: '' },
    workflows: [],
    workflowErrors: [],
    workflowFiles: [],
    workflowCounts: { user: 0, builtin: 0 },
    selectedRunId: null,
    detail: null,
    detailTab: 'history',
    openDetails: {},
    modal: null,
    live: true,
    connected: true,
    refreshCount: 0,
    searchTimer: null,
    detailSnapshot: '',
    detailTranscript: null,
    detailTranscriptError: null,
    detailTranscriptRunId: null,
    transcriptSelected: null,
    transcriptBusy: false,
    lifecycleTranscriptBusy: false,
    chatScroll: { run: { pinned: true, top: 0 }, lifecycle: { pinned: true, top: 0 } },
    chatOpen: {},
    lifecycle: { runs: [], total: 0, counts: {}, canStart: false, artifactDir: '', detail: null, detailId: null, artifact: '', snapshot: '', transcript: null, transcriptError: null, transcriptRunId: null, transcriptUnavailable: false }
  };
  var elView = document.getElementById('view');
  var elModal = document.getElementById('modal-root');
  var elToast = document.getElementById('toast-stack');
  var elWorkerPill = document.getElementById('worker-pill');
  var elProjectPill = document.getElementById('project-pill');
  var elFooterLeft = document.getElementById('footer-left');
  var elFooterRight = document.getElementById('footer-right');

  function esc(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function fmtJson(value) {
    if (value === undefined) return '—';
    try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
  }
  function shortJson(value, max) {
    var text = '';
    try { text = typeof value === 'string' ? value : JSON.stringify(value); } catch (e) { text = String(value); }
    if (text === undefined || text === null) text = '';
    text = String(text).replace(/\s+/g, ' ');
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }
  function fmtTime(ts) {
    if (typeof ts !== 'number' || !isFinite(ts)) return '—';
    try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
  }
  function fmtDuration(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '—';
    if (ms < 1000) return Math.round(ms) + 'ms';
    var s = ms / 1000;
    if (s < 60) return s.toFixed(s < 10 ? 2 : 1).replace(/\.0+$/, '') + 's';
    var m = Math.floor(s / 60), rs = Math.round(s % 60);
    if (m < 60) return m + 'm ' + rs + 's';
    var h = Math.floor(m / 60), rm = m % 60;
    return h + 'h ' + rm + 'm';
  }
  function timeAgo(ts) {
    if (typeof ts !== 'number' || !isFinite(ts)) return '—';
    var diff = Date.now() - ts;
    if (diff < 0) diff = 0;
    if (diff < 5000) return 'just now';
    if (diff < 60000) return Math.floor(diff / 1000) + 's ago';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }
  function runDuration(run) {
    var start = run.startedAt || run.createdAt;
    var end = run.finishedAt || Date.now();
    return Math.max(0, end - start);
  }
  function badge(status) {
    return '<span class="badge ' + esc(status) + '">' + esc(status) + '</span>';
  }
  function isTerminal(status) {
    return status === 'completed' || status === 'failed' || status === 'cancelled';
  }
  function toast(message, kind) {
    var node = document.createElement('div');
    node.className = 'toast ' + (kind || '');
    node.textContent = message;
    elToast.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 4200);
  }
  function setConnected(ok) {
    if (state.connected === ok) return;
    state.connected = ok;
    updateChrome();
  }
  function api(path, options) {
    options = options || {};
    var init = { method: options.method || 'GET', headers: {} };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(path, init).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!response.ok) {
          var message = data && data.error && data.error.message ? data.error.message : ('Request failed (' + response.status + ')');
          var error = new Error(message);
          error.status = response.status;
          error.code = data && data.error ? data.error.code : undefined;
          throw error;
        }
        setConnected(true);
        return data;
      });
    }, function (networkError) {
      setConnected(false);
      throw new Error('Cannot reach the Durflow API. Is the OpenCode plugin server running?');
    });
  }

  function updateChrome() {
    elProjectPill.innerHTML = '<strong>Durflow</strong> · ' + esc(CFG.projectName);
    elWorkerPill.className = 'worker-pill ' + (!state.connected ? 'offline' : (CFG.live ? 'online' : ''));
    elWorkerPill.innerHTML = '<span class="dot"></span>' + (!state.connected ? 'API unreachable' : 'Worker online');
    elFooterLeft.textContent = 'Durflow v' + CFG.version + ' · durable execution for OpenCode agents';
    elFooterRight.textContent = 'SQLite journal · deterministic replay · live dashboard';
    var navLinks = document.querySelectorAll('.topnav-link');
    for (var navIndex = 0; navIndex < navLinks.length; navIndex += 1) {
      var navKey = navLinks[navIndex].getAttribute('data-nav');
      var navActive = (navKey === 'runs' && (state.view === 'runs' || state.view === 'detail')) ||
        (navKey === 'workflows' && state.view === 'workflows') ||
        (navKey === 'lifecycle' && (state.view === 'lifecycle' || state.view === 'lifecycle-detail'));
      navLinks[navIndex].classList.toggle('active', !!navActive);
    }
  }

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------
  function parseRoute() {
    var hash = (location.hash || '').replace(/^#\/?/, '');
    var parts = hash.split('/').filter(Boolean);
    if (parts[0] === 'workflows') return { view: 'workflows' };
    if (parts[0] === 'runs' && parts[1]) {
      var id = parts[1];
      try { id = decodeURIComponent(id); } catch (e) { /* keep raw */ }
      return { view: 'detail', id: id };
    }
    if (parts[0] === 'lifecycle' && parts[1]) {
      var lifecycleId = parts[1];
      try { lifecycleId = decodeURIComponent(lifecycleId); } catch (e) { /* keep raw */ }
      return { view: 'lifecycle-detail', id: lifecycleId };
    }
    if (parts[0] === 'lifecycle') return { view: 'lifecycle' };
    return { view: 'runs' };
  }
  function navigate(hash) {
    if (location.hash === hash) handleRoute();
    else location.hash = hash;
  }

  function handleRoute() {
    var route = parseRoute();
    state.view = route.view;
    state.selectedRunId = route.id || null;
    state.detail = null;
    state.detailTab = 'history';
    state.detailSnapshot = '';
    state.detailTranscript = null;
    state.detailTranscriptError = null;
    state.detailTranscriptRunId = null;
    state.transcriptSelected = null;
    state.transcriptBusy = false;
    state.openDetails = {};
    state.lifecycle.detail = null;
    state.lifecycle.detailId = route.view === 'lifecycle-detail' ? route.id : null;
    state.lifecycle.snapshot = '';
    state.lifecycle.artifact = '';
    state.lifecycle.transcript = null;
    state.lifecycle.transcriptError = null;
    state.lifecycle.transcriptRunId = null;
    state.lifecycle.transcriptUnavailable = false;
    state.lifecycleTranscriptBusy = false;
    closeModal();
    updateChrome();
    if (route.view === 'runs') {
      renderRunsShell();
      refreshWorkflowsCache();
      refreshRuns();
    } else if (route.view === 'workflows') {
      renderWorkflowsShell();
      refreshWorkflows();
    } else if (route.view === 'lifecycle') {
      renderLifecycleShell();
      refreshLifecycle();
    } else if (route.view === 'lifecycle-detail') {
      renderLifecycleDetailLoading(route.id);
      refreshLifecycleDetail();
      refreshLifecycleTranscript(route.id);
    } else {
      renderDetailLoading(route.id);
      refreshDetail();
    }
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------------------
  // Runs list
  // ---------------------------------------------------------------------------
  function renderRunsShell() {
    elView.innerHTML =
      '<div class="page-head">' +
        '<div><h1 class="page-title">Workflow runs</h1>' +
        '<p class="page-sub">Every durable execution, replay and signal from this project — live.</p></div>' +
        '<div class="head-actions">' +
          '<button class="btn" data-action="reload-workflows" title="Re-read workflow files">↻ Reload workflows</button>' +
          '<button class="btn primary" data-action="open-start">+ Start workflow</button>' +
        '</div>' +
      '</div>' +
      '<div id="stats-grid" class="stats-grid"></div>' +
      '<div id="errors-slot"></div>' +
      '<div class="panel">' +
        '<div class="panel-toolbar">' +
          '<div class="search-wrap"><input id="search-input" type="search" placeholder="Search run id, workflow or input…" value="' + esc(state.filters.search) + '" aria-label="Search runs"></div>' +
          '<label class="filter-label">Status <select id="status-filter" aria-label="Filter by status">' +
            ['', 'pending', 'running', 'waiting', 'completed', 'failed', 'cancelled'].map(function (s) {
              return '<option value="' + s + '"' + (state.filters.status === s ? ' selected' : '') + '>' + (s === '' ? 'All statuses' : s) + '</option>';
            }).join('') +
          '</select></label>' +
          '<label class="filter-label">Workflow <select id="workflow-filter" aria-label="Filter by workflow"><option value="">All workflows</option></select></label>' +
          '<div class="grow"></div>' +
          '<span class="td-muted" id="runs-total"></span>' +
        '</div>' +
        '<div class="table-wrap"><table>' +
          '<thead><tr><th>Run</th><th>Workflow</th><th>Status</th><th>Started</th><th>Duration</th><th>Updated</th></tr></thead>' +
          '<tbody id="runs-tbody"><tr><td colspan="6" class="td-muted" style="text-align:center;padding:28px">Loading runs…</td></tr></tbody>' +
        '</table></div>' +
      '</div>';
    var search = document.getElementById('search-input');
    var status = document.getElementById('status-filter');
    var workflow = document.getElementById('workflow-filter');
    search.addEventListener('input', function () {
      state.filters.search = search.value;
      if (state.searchTimer) clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(refreshRuns, 220);
    });
    status.addEventListener('change', function () { state.filters.status = status.value; refreshRuns(); });
    workflow.addEventListener('change', function () { state.filters.workflow = workflow.value; refreshRuns(); });
    renderStats();
    renderWorkflowFilterOptions();
  }

  function renderStats() {
    var grid = document.getElementById('stats-grid');
    if (!grid) return;
    var c = state.counts || {};
    var cards = [
      { key: 'running', label: 'Running', value: c.running || 0 },
      { key: 'waiting', label: 'Waiting', value: c.waiting || 0 },
      { key: 'completed', label: 'Completed', value: c.completed || 0 },
      { key: 'failed', label: 'Failed / cancelled', value: (c.failed || 0) + (c.cancelled || 0), title: 'Failed + cancelled' },
      { key: 'total', label: 'Total runs', value: c.total || 0 }
    ];
    grid.innerHTML = cards.map(function (card) {
      return '<div class="stat-card ' + card.key + '"' + (card.title ? ' title="' + esc(card.title) + '"' : '') + '>' +
        '<div class="stat-label">' + esc(card.label) + '</div><div class="stat-value">' + esc(card.value) + '</div></div>';
    }).join('');
  }

  function renderErrorsSlot() {
    var slot = document.getElementById('errors-slot');
    if (!slot) return;
    if (!state.workflowErrors || state.workflowErrors.length === 0) { slot.innerHTML = ''; return; }
    slot.innerHTML = '<div class="alert error"><div class="alert-title">Some workflow files could not be loaded</div><ul>' +
      state.workflowErrors.map(function (item) {
        return '<li><strong>' + esc(shortPath(item.file)) + '</strong> — ' + esc(item.error) + '</li>';
      }).join('') + '</ul></div>';
  }
  function shortPath(file) {
    if (typeof file !== 'string') return '';
    var parts = file.split('/');
    return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : file;
  }

  function renderWorkflowFilterOptions() {
    var select = document.getElementById('workflow-filter');
    if (!select) return;
    var current = state.filters.workflow;
    var names = state.workflows.map(function (w) { return w.name; });
    if (current && names.indexOf(current) === -1) names.push(current);
    select.innerHTML = '<option value="">All workflows</option>' + names.map(function (name) {
      return '<option value="' + esc(name) + '"' + (name === current ? ' selected' : '') + '>' + esc(name) + '</option>';
    }).join('');
  }

  function renderRunRows() {
    var tbody = document.getElementById('runs-tbody');
    if (!tbody) return;
    var totalLabel = document.getElementById('runs-total');
    if (totalLabel) totalLabel.textContent = state.total + (state.total === 1 ? ' run' : ' runs');
    if (!state.runs || state.runs.length === 0) {
      var filtered = state.filters.search || state.filters.status || state.filters.workflow;
      tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="emoji">🛠</span><div class="big">' +
        (filtered ? 'No runs match these filters' : 'No workflow runs yet') + '</div>' +
        (filtered ? 'Try clearing the filters.' : 'Start a workflow to launch your first durable run.') +
        (filtered ? '' : '<div style="margin-top:14px"><button class="btn primary" data-action="open-start">+ Start workflow</button></div>') +
        '</div></td></tr>';
      return;
    }
    tbody.innerHTML = state.runs.map(function (run) {
      var waitingNote = '';
      if (run.status === 'waiting' && run.waitingFor) {
        waitingNote = run.waitingFor.kind === 'signal'
          ? ' <span class="td-muted">· waiting signal: ' + esc(run.waitingFor.name) + '</span>'
          : ' <span class="td-muted">· timer</span>';
      }
      return '<tr class="clickable" data-run-id="' + esc(run.id) + '">' +
        '<td><a class="run-link" href="#/runs/' + encodeURIComponent(run.id) + '">' + esc(run.id) + '</a></td>' +
        '<td><span class="workflow-name">' + esc(run.workflow) + '</span></td>' +
        '<td>' + badge(run.status) + waitingNote + '</td>' +
        '<td class="td-muted" title="' + esc(fmtTime(run.startedAt || run.createdAt)) + '">' + esc(timeAgo(run.startedAt || run.createdAt)) + '</td>' +
        '<td class="td-mono">' + esc(fmtDuration(runDuration(run))) + '</td>' +
        '<td class="td-muted" title="' + esc(fmtTime(run.updatedAt)) + '">' + esc(timeAgo(run.updatedAt)) + '</td>' +
      '</tr>';
    }).join('');
  }

  function refreshRuns() {
    if (state.view !== 'runs') return;
    var params = [];
    if (state.filters.search.trim()) params.push('search=' + encodeURIComponent(state.filters.search.trim()));
    if (state.filters.status) params.push('status=' + encodeURIComponent(state.filters.status));
    if (state.filters.workflow) params.push('workflow=' + encodeURIComponent(state.filters.workflow));
    params.push('limit=200');
    api('/api/runs?' + params.join('&')).then(function (data) {
      if (state.view !== 'runs') return;
      state.runs = data.runs || [];
      state.total = data.total || 0;
      state.counts = data.counts || {};
      renderStats();
      renderRunRows();
    }).catch(function (error) {
      var tbody = document.getElementById('runs-tbody');
      if (tbody && !state.connected) {
        tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="emoji">⚠️</span><div class="big">API unreachable</div>' + esc(error.message) + '</div></td></tr>';
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Workflows
  // ---------------------------------------------------------------------------
  function renderWorkflowsShell() {
    elView.innerHTML =
      '<div class="page-head">' +
        '<div><h1 class="page-title">Workflows</h1>' +
        '<p class="page-sub">Workflows-as-code loaded from <span class="mono">.opencode/durflow/workflows</span> plus built-in demos.</p></div>' +
        '<div class="head-actions">' +
          '<button class="btn" data-action="reload-workflows">↻ Reload workflows</button>' +
          '<button class="btn primary" data-action="open-start">+ Start workflow</button>' +
        '</div>' +
      '</div>' +
      '<div id="workflows-content"><div class="panel"><div class="empty-state">Loading workflows…</div></div></div>';
  }

  function renderWorkflowsContent() {
    var slot = document.getElementById('workflows-content');
    if (!slot) return;
    var html = '';
    if (state.workflowErrors && state.workflowErrors.length) {
      html += '<div class="alert error"><div class="alert-title">Some workflow files could not be loaded</div><ul>' +
        state.workflowErrors.map(function (item) {
          return '<li><strong>' + esc(shortPath(item.file)) + '</strong> — ' + esc(item.error) + '</li>';
        }).join('') + '</ul></div>';
    }
    if (!state.workflows.length) {
      html += '<div class="panel"><div class="empty-state"><span class="emoji">📦</span><div class="big">No workflows registered</div>Add a <span class="mono">.ts</span> or <span class="mono">.js</span> file to <span class="mono">.opencode/durflow/workflows/</span> and reload.</div></div>';
    } else {
      html += '<div class="workflow-grid">' + state.workflows.map(function (wf) {
        var example = wf.inputExample === undefined ? null : wf.inputExample;
        return '<div class="workflow-card">' +
          '<div class="workflow-card-head"><span class="workflow-card-name">' + esc(wf.name) + '</span>' +
            '<span class="tag ' + (wf.builtIn ? 'builtin' : 'custom') + '">' + (wf.builtIn ? 'Built-in' : 'Custom') + '</span></div>' +
          '<div class="workflow-card-desc">' + esc(wf.description || 'No description provided.') + '</div>' +
          (wf.source ? '<div class="workflow-card-meta">' + esc(shortPath(wf.source)) + '</div>' : '') +
          (example !== null ? '<details class="example"><summary>Example input</summary><pre>' + esc(fmtJson(example)) + '</pre></details>' : '') +
          '<div class="workflow-card-foot"><span class="workflow-card-meta">' + (example !== null ? 'JSON input' : 'No input example') + '</span>' +
            '<button class="btn primary small" data-action="start-workflow" data-workflow="' + esc(wf.name) + '">Start run →</button></div>' +
        '</div>';
      }).join('') + '</div>';
    }
    slot.innerHTML = html;
  }

  function refreshWorkflows() {
    return api('/api/workflows').then(function (data) {
      state.workflows = data.workflows || [];
      state.workflowErrors = data.errors || [];
      state.workflowFiles = data.files || [];
      state.workflowCounts = data.counts || { user: 0, builtin: 0 };
      if (state.view === 'workflows') renderWorkflowsContent();
      if (state.view === 'runs') { renderWorkflowFilterOptions(); renderErrorsSlot(); }
    }).catch(function (error) {
      if (state.view === 'workflows') {
        var slot = document.getElementById('workflows-content');
        if (slot && !state.connected) slot.innerHTML = '<div class="panel"><div class="empty-state"><span class="emoji">⚠️</span><div class="big">API unreachable</div>' + esc(error.message) + '</div></div>';
      }
    });
  }
  function refreshWorkflowsCache() {
    api('/api/workflows').then(function (data) {
      state.workflows = data.workflows || [];
      state.workflowErrors = data.errors || [];
      state.workflowFiles = data.files || [];
      state.workflowCounts = data.counts || { user: 0, builtin: 0 };
      if (state.view === 'runs') { renderWorkflowFilterOptions(); renderErrorsSlot(); }
      if (state.view === 'workflows') renderWorkflowsContent();
    }).catch(function () {});
  }
  function reloadWorkflows() {
    api('/api/workflows/reload', { method: 'POST', body: {} }).then(function (data) {
      state.workflows = data.workflows || [];
      state.workflowErrors = data.errors || [];
      state.workflowFiles = data.files || [];
      state.workflowCounts = data.counts || { user: 0, builtin: 0 };
      if (state.view === 'workflows') renderWorkflowsContent();
      if (state.view === 'runs') { renderWorkflowFilterOptions(); renderErrorsSlot(); }
      var n = state.workflows.length;
      toast('Reloaded workflows (' + n + ' available' + (state.workflowErrors.length ? ', ' + state.workflowErrors.length + ' error(s)' : '') + ')', state.workflowErrors.length ? 'error' : 'success');
    }).catch(function (error) { toast(error.message, 'error'); });
  }

  // ---------------------------------------------------------------------------
  // Live agent chat / transcript rendering (Durflow agent steps + Lifecycle)
  // ---------------------------------------------------------------------------
  function fmtClock(ts) {
    if (typeof ts !== 'number' || !isFinite(ts)) return '';
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch (e) { return fmtTime(ts); }
  }
  function chatOpenValue(key, defaultOpen) {
    if (Object.prototype.hasOwnProperty.call(state.chatOpen, key)) return !!state.chatOpen[key];
    return !!defaultOpen;
  }
  function toolBadgeClass(status) {
    if (status === 'error') return 'failed';
    if (status === 'streaming' || status === 'running') return 'running';
    if (status === 'completed') return 'completed';
    return 'pending';
  }
  function toolSummaryText(tool) {
    var input = tool.input;
    var text = '';
    if (typeof input === 'string') text = input;
    else if (input && typeof input === 'object') {
      if (typeof input.command === 'string') text = '$ ' + input.command;
      else if (typeof input.path === 'string') text = input.path;
      else if (typeof input.filePath === 'string') text = input.filePath;
      else if (typeof input.url === 'string') text = input.url;
      else if (typeof input.pattern === 'string') text = input.pattern;
      else if (typeof input.description === 'string') text = input.description;
      else {
        try { text = JSON.stringify(input); } catch (e) { text = String(input); }
      }
    }
    text = String(text || '').replace(/\s+/g, ' ').trim();
    return text.length > 260 ? text.slice(0, 259) + '…' : text;
  }
  function renderToolPart(part, key) {
    var status = part.status || 'pending';
    var summary = toolSummaryText(part);
    var inputText = typeof part.input === 'string' ? part.input : fmtJson(part.input);
    var inputKey = key + ':input';
    var inputOpen = chatOpenValue(inputKey, false);
    var icon = status === 'completed' ? '✓' : status === 'error' ? '✕' : (status === 'running' || status === 'streaming') ? '◌' : '•';
    var html = '<div class="chat-tool tool-' + esc(status) + '">' +
      '<div class="chat-tool-head">' +
        '<span class="chat-tool-icon" aria-hidden="true">' + icon + '</span>' +
        '<span class="chat-tool-name">' + esc(part.name || 'tool') + '</span>' +
        (part.title ? '<span class="chat-tool-title">' + esc(part.title) + '</span>' : '') +
        '<span class="chat-tool-status badge ' + toolBadgeClass(status) + '">' + esc(status) + '</span>' +
        (typeof part.durationMs === 'number' ? '<span class="chat-tool-dur">' + esc(fmtDuration(part.durationMs)) + '</span>' : '') +
      '</div>';
    if (summary) html += '<div class="chat-tool-summary"><code>' + esc(summary) + '</code></div>';
    if (part.input !== undefined) {
      html += '<details class="chat-tool-detail" data-chat-key="' + esc(inputKey) + '"' + (inputOpen ? ' open' : '') + '>' +
        '<summary>Input</summary><pre>' + esc(inputText) + '</pre></details>';
    }
    if (part.error) html += '<div class="chat-tool-error">' + esc(part.error) + '</div>';
    if (part.output) {
      html += '<pre class="chat-tool-output">' + esc(part.output) + (part.outputTruncated ? '\n… [truncated]' : '') + '</pre>';
    }
    html += '</div>';
    return html;
  }
  function renderTranscriptMessages(transcript, kind, live) {
    var messages = transcript && transcript.messages ? transcript.messages : [];
    if (!messages.length) {
      return '<div class="chat-empty">' + (live ? '<span class="chat-live-dot"></span>Waiting for the agent to produce output…' : 'No messages were recorded for this session.') + '</div>';
    }
    var html = '';
    for (var mi = 0; mi < messages.length; mi += 1) {
      var message = messages[mi] || {};
      var role = message.role || 'assistant';
      var label = role === 'user' ? 'You' : role === 'assistant' ? ('Agent' + (message.agent ? ' · ' + message.agent : '')) : (message.label || (role === 'synthetic' ? 'System note' : 'System'));
      var metaBits = [];
      if (message.createdAt) metaBits.push(fmtClock(message.createdAt));
      if (role === 'assistant' && message.model) metaBits.push(message.model);
      var scope = kind + ':' + ((transcript && transcript.sessionID) || '') + ':' + (message.id || mi);
      var streaming = role === 'assistant' && !message.completedAt && !message.finish;
      html += '<article class="chat-msg ' + esc(role) + '">' +
        '<div class="chat-msg-head"><span class="chat-role">' + esc(label) + '</span>' +
          '<span class="chat-msg-meta">' + esc(metaBits.join(' · ')) + '</span>' +
          (role === 'assistant' && message.finish ? '<span class="chat-finish">' + esc(message.finish) + '</span>' : '') +
        '</div><div class="chat-msg-body">';
      var parts = message.parts || [];
      for (var pi = 0; pi < parts.length; pi += 1) {
        var part = parts[pi] || {};
        if (part.type === 'text') {
          html += '<div class="chat-text">' + esc(part.text || '') + '</div>';
        } else if (part.type === 'reasoning') {
          var rkey = scope + ':reasoning:' + pi;
          var openDefault = streaming || (live && mi === messages.length - 1 && role === 'assistant' && !message.completedAt);
          var rOpen = chatOpenValue(rkey, openDefault);
          html += '<details class="chat-thinking" data-chat-key="' + esc(rkey) + '"' + (rOpen ? ' open' : '') + '>' +
            '<summary>Thinking' + (openDefault ? '…' : '') + '</summary>' +
            '<div class="chat-thinking-body">' + esc(part.text || '') + '</div></details>';
        } else if (part.type === 'tool') {
          html += renderToolPart(part, scope + ':tool:' + (part.id || pi) + ':' + pi);
        }
      }
      if (message.error) html += '<div class="chat-error">' + esc(message.error) + '</div>';
      var usageBits = [];
      if (message.tokens) {
        var inTok = message.tokens.input !== undefined ? message.tokens.input : 0;
        var outTok = message.tokens.output !== undefined ? message.tokens.output : 0;
        usageBits.push('tokens in ' + inTok + ' · out ' + outTok);
      }
      if (typeof message.cost === 'number' && message.cost > 0) usageBits.push('cost $' + message.cost);
      if (usageBits.length) html += '<div class="chat-msg-usage">' + esc(usageBits.join(' · ')) + '</div>';
      html += '</div></article>';
    }
    return html;
  }
  function renderChatShell(opts) {
    var t = opts.transcript || {};
    var count = typeof t.totalMessages === 'number' ? t.totalMessages : (t.messages ? t.messages.length : 0);
    var shown = t.messages ? t.messages.length : 0;
    var countText = count + ' message' + (count === 1 ? '' : 's') + (count > shown ? ' (showing last ' + shown + ')' : '');
    var subtitle = [];
    if (opts.sessionID) subtitle.push('session ' + opts.sessionID);
    subtitle.push(countText);
    if (t.updatedAt) subtitle.push('updated ' + timeAgo(t.updatedAt));
    if (t.truncated) subtitle.push('earlier content hidden');
    return '<div class="chat-shell">' +
      '<div class="chat-head"><div class="chat-head-main">' +
        (opts.live ? '<span class="chat-live"><span class="chat-live-dot"></span>LIVE</span>' : '<span class="chat-status">' + esc(opts.idleLabel || 'Transcript') + '</span>') +
        '<span class="chat-title">' + esc(opts.title || 'Agent chat') + '</span>' +
        '<span class="chat-sub">' + esc(subtitle.join(' · ')) + '</span>' +
      '</div><div class="chat-head-actions">' +
        '<button type="button" class="btn small ghost" data-action="chat-latest" data-chat-key="' + esc(opts.chatKey) + '" title="Scroll to newest agent activity">↓ Latest</button>' +
      '</div></div>' +
      '<div class="chat-log" data-chat-scroll="' + esc(opts.chatKey) + '" tabindex="0" role="log" aria-live="polite" aria-label="Agent chat transcript">' + (opts.messagesHtml || '') + '</div>' +
      (opts.foot ? '<div class="chat-foot">' + opts.foot + '</div>' : '') +
    '</div>';
  }
  function applyChatScroll(key) {
    var node = document.querySelector('.chat-log[data-chat-scroll="' + key + '"]');
    if (!node) return;
    var pos = state.chatScroll[key] || { pinned: true, top: 0 };
    if (pos.pinned) node.scrollTop = node.scrollHeight;
    else node.scrollTop = pos.top || 0;
  }
  function hasTranscriptOps(ops) {
    if (!ops) return false;
    for (var i = 0; i < ops.length; i += 1) {
      if (ops[i].kind === 'agent' || ops[i].kind === 'lifecycle') return true;
    }
    return false;
  }
  function opSessionID(op) {
    var progress = op && op.progress && typeof op.progress === 'object' ? op.progress : {};
    var result = op && op.result && typeof op.result === 'object' ? op.result : {};
    var detail = result.detail && typeof result.detail === 'object' ? result.detail : {};
    var run = detail.run && typeof detail.run === 'object' ? detail.run : {};
    var summary = detail.summary && typeof detail.summary === 'object' ? detail.summary : {};
    if (typeof result.sessionID === 'string' && result.sessionID) return result.sessionID;
    if (typeof result.run === 'object' && result.run && typeof result.run.sessionID === 'string' && result.run.sessionID) return result.run.sessionID;
    if (typeof run.sessionID === 'string' && run.sessionID) return run.sessionID;
    if (typeof summary.sessionID === 'string' && summary.sessionID) return summary.sessionID;
    if (typeof progress.sessionID === 'string' && progress.sessionID) return progress.sessionID;
    return '';
  }
  function renderRunTranscriptPanel() {
    if (state.detailTranscriptError) {
      return '<div class="chat-unavailable">Could not load agent activity: ' + esc(state.detailTranscriptError) + '</div>';
    }
    var data = state.detailTranscript;
    if (!data) return '<div class="chat-loading"><span class="chat-live-dot"></span>Connecting to agent activity…</div>';
    var entries = data.transcripts || [];
    if (!entries.length) {
      var ops = (state.detail && state.detail.operations) || [];
      if (!hasTranscriptOps(ops)) return '<div class="chat-unavailable">This run has no agent or lifecycle steps to watch.</div>';
      return '<div class="chat-unavailable">No transcript has been captured yet. If the agent is still starting, messages will stream in here as soon as OpenCode exposes them.</div>';
    }
    var selected = null;
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i].sessionID === state.transcriptSelected) { selected = entries[i]; break; }
    }
    if (!selected) {
      for (var j = 0; j < entries.length; j += 1) if (entries[j].active) { selected = entries[j]; break; }
      if (!selected) selected = entries[0];
      state.transcriptSelected = selected.sessionID;
    }
    var selector = '';
    if (entries.length > 1) {
      selector = '<div class="chat-sessions" role="tablist" aria-label="Agent sessions">' + entries.map(function (entry) {
        var label = entry.kind === 'lifecycle' ? ('Lifecycle' + (entry.lifecycleRunId ? ' · ' + entry.lifecycleRunId : '')) : ('Agent · ' + entry.name + ' #' + entry.seq);
        return '<button type="button" class="chat-session-btn' + (entry.sessionID === selected.sessionID ? ' active' : '') + '" role="tab" aria-selected="' + (entry.sessionID === selected.sessionID ? 'true' : 'false') + '" data-action="transcript-select" data-session="' + esc(entry.sessionID) + '">' +
          (entry.active ? '<span class="chat-live-dot"></span>' : '') + esc(label) + '</button>';
      }).join('') + '</div>';
    }
    var transcript = selected.transcript || {};
    var live = !!selected.active;
    var title = selected.kind === 'lifecycle' ? 'Lifecycle agent activity' : ('Agent · ' + selected.name + ' (step #' + selected.seq + ')');
    var idleLabel = selected.operationStatus === 'failed' ? 'Failed' : 'Completed agent activity';
    var foot = '<span>Operation #' + esc(selected.seq) + ' · ' + esc(selected.operationStatus) + ' · ' + esc(selected.kind) + '</span>' +
      (selected.lifecycleRunId ? '<span>lifecycle run <span class="mono">' + esc(selected.lifecycleRunId) + '</span></span>' : '<span>durable snapshot in SQLite</span>');
    var messagesHtml = renderTranscriptMessages(transcript, 'run', live);
    return selector + renderChatShell({
      chatKey: 'run',
      live: live,
      title: title,
      idleLabel: idleLabel,
      sessionID: selected.sessionID || transcript.sessionID,
      transcript: transcript,
      messagesHtml: messagesHtml,
      foot: foot
    });
  }
  function renderLifecycleTranscriptBody() {
    var st = state.lifecycle;
    if (st.transcriptUnavailable || st.transcriptError) {
      return '<div class="chat-unavailable">Live agent chat is unavailable for this Lifecycle run: ' + esc(st.transcriptError || 'session transcript unavailable') + '</div>';
    }
    if (!st.transcript) return '<div class="chat-loading"><span class="chat-live-dot"></span>Connecting to the Lifecycle agent session…</div>';
    var data = st.transcript || {};
    var transcript = data.transcript || {};
    var summary = st.detail && st.detail.summary ? st.detail.summary : {};
    var runStatus = data.lifecycleStatus || summary.status || '';
    var live = runStatus === 'active' || runStatus === 'awaiting-approval';
    var title = 'Lifecycle agent activity' + (data.phase ? ' · phase ' + data.phase : '');
    var messagesHtml = renderTranscriptMessages(transcript, 'lifecycle', live);
    var foot = '<span>lifecycle run <span class="mono">' + esc(data.lifecycleRunId || summary.id || '') + '</span> · status ' + esc(runStatus || 'unknown') + '</span>' +
      '<span>' + (live ? 'live polling every 0.65s' : 'transcript from OpenCode session') + '</span>';
    return renderChatShell({
      chatKey: 'lifecycle',
      live: live,
      title: title,
      idleLabel: runStatus === 'done' ? 'Completed' : 'Transcript',
      sessionID: data.sessionID || transcript.sessionID,
      transcript: transcript,
      messagesHtml: messagesHtml,
      foot: foot
    });
  }
  function updateRunChatSlot() {
    var slot = document.getElementById('agent-chat');
    if (!slot) return;
    slot.innerHTML = renderRunTranscriptPanel();
    applyChatScroll('run');
  }
  function updateLifecycleChatSlot() {
    var slot = document.getElementById('lifecycle-chat-slot');
    if (!slot) return;
    slot.innerHTML = renderLifecycleTranscriptBody();
    applyChatScroll('lifecycle');
  }
  function refreshRunTranscript(runId) {
    if (!runId || state.transcriptBusy) return Promise.resolve();
    state.transcriptBusy = true;
    if (state.detailTranscriptRunId !== runId) {
      state.detailTranscript = null;
      state.detailTranscriptError = null;
      state.detailTranscriptRunId = runId;
      state.transcriptSelected = null;
    }
    return api('/api/runs/' + encodeURIComponent(runId) + '/transcript').then(function (data) {
      state.transcriptBusy = false;
      if (state.view !== 'detail' || state.selectedRunId !== runId) return;
      state.detailTranscript = data;
      state.detailTranscriptError = null;
      if (state.detailTab === 'activity') updateRunChatSlot();
    }).catch(function (error) {
      state.transcriptBusy = false;
      if (state.view !== 'detail' || state.selectedRunId !== runId) return;
      state.detailTranscriptError = error.message;
      if (state.detailTab === 'activity') updateRunChatSlot();
    });
  }
  function refreshLifecycleTranscript(runId) {
    if (!runId || state.lifecycleTranscriptBusy) return Promise.resolve();
    state.lifecycleTranscriptBusy = true;
    if (state.lifecycle.transcriptRunId !== runId) {
      state.lifecycle.transcript = null;
      state.lifecycle.transcriptError = null;
      state.lifecycle.transcriptRunId = runId;
      state.lifecycle.transcriptUnavailable = false;
    }
    return api('/api/lifecycle/runs/' + encodeURIComponent(runId) + '/transcript').then(function (data) {
      state.lifecycleTranscriptBusy = false;
      if (state.view !== 'lifecycle-detail' || state.selectedRunId !== runId) return;
      state.lifecycle.transcript = data;
      state.lifecycle.transcriptError = null;
      state.lifecycle.transcriptUnavailable = false;
      updateLifecycleChatSlot();
    }).catch(function (error) {
      state.lifecycleTranscriptBusy = false;
      if (state.view !== 'lifecycle-detail' || state.selectedRunId !== runId) return;
      if (error.status === 501 || error.status === 404) {
        state.lifecycle.transcriptUnavailable = true;
        state.lifecycle.transcript = null;
      }
      state.lifecycle.transcriptError = error.message;
      updateLifecycleChatSlot();
    });
  }

  // ---------------------------------------------------------------------------
  // Run detail
  // ---------------------------------------------------------------------------
  function renderDetailLoading(runId) {
    elView.innerHTML = '<a class="back-link" href="#/">← All runs</a><div class="panel"><div class="empty-state">Loading run <span class="mono">' + esc(runId) + '</span>…</div></div>';
  }

  function eventClass(type) {
    if (type === 'run.failed' || type === 'step.failed') return 'danger';
    if (type === 'run.cancelled' || type === 'cancel.requested') return 'neutral';
    if (type === 'run.suspended' || type === 'step.retrying' || type === 'signal.waiting' || type === 'timer.scheduled') return 'warning';
    if (type === 'run.completed' || type === 'step.completed' || type === 'timer.fired' || type === 'signal.consumed') return 'success';
    if (type === 'signal.received' || type === 'run.resumed' || type === 'run.reclaimed' || type === 'run.started' || type === 'step.started' || type === 'run.created') return 'info';
    if (type === 'log') return 'neutral';
    return 'info';
  }
  function eventIcon(type) {
    if (type.endsWith('.completed') || type === 'timer.fired' || type === 'signal.consumed') return '✓';
    if (type.endsWith('.failed')) return '✕';
    if (type === 'run.cancelled' || type === 'cancel.requested') return '⊘';
    if (type === 'run.suspended' || type === 'signal.waiting') return '⏸';
    if (type === 'timer.scheduled') return '◷';
    if (type === 'signal.received') return '⚡';
    if (type === 'step.retrying') return '↻';
    if (type === 'run.created') return '✦';
    if (type === 'run.resumed' || type === 'run.reclaimed') return '↻';
    if (type === 'log') return '•';
    return '▶';
  }
  function eventSummary(ev) {
    var d = ev.data || {};
    switch (ev.type) {
      case 'run.created': return 'Workflow "' + (d.workflow || '') + '" queued';
      case 'run.started': return 'Worker ' + (d.owner || '') + ' started execution';
      case 'run.resumed': return d.reason ? 'Resumed (' + d.reason + ')' : 'Resumed from durable history';
      case 'run.reclaimed': return 'Reclaimed expired lease by ' + (d.owner || 'worker');
      case 'run.suspended': return d.kind === 'signal' ? 'Waiting for signal "' + (d.name || '') + '"' : 'Waiting for timer' + (typeof d.dueAt === 'number' ? ' until ' + fmtTime(d.dueAt) : '');
      case 'run.completed': return 'Completed' + (typeof d.durationMs === 'number' ? ' in ' + fmtDuration(d.durationMs) : '');
      case 'run.failed': return 'Failed: ' + ((d.error && d.error.message) || 'unknown error');
      case 'run.cancelled': return 'Cancelled: ' + (d.reason || '');
      case 'cancel.requested': return 'Cancellation requested: ' + (d.reason || '');
      case 'step.started': return (d.kind || 'step') + ' "' + (d.name || '') + '" started' + (d.attempt > 1 ? ' (attempt ' + d.attempt + ')' : '');
      case 'step.completed': return (d.kind || 'step') + ' "' + (d.name || '') + '" completed' + (typeof d.durationMs === 'number' ? ' in ' + fmtDuration(d.durationMs) : '');
      case 'step.failed': return (d.kind || 'step') + ' "' + (d.name || '') + '" failed: ' + ((d.error && d.error.message) || '');
      case 'step.retrying': return (d.kind || 'step') + ' "' + (d.name || '') + '" retry ' + (d.attempt || 1) + ' in ' + fmtDuration(d.delayMs || 0) + ': ' + ((d.error && d.error.message) || '');
      case 'timer.scheduled': return 'Timer scheduled until ' + fmtTime(d.wakeAt);
      case 'timer.fired': return 'Timer fired';
      case 'signal.waiting': return 'Waiting for signal "' + (d.name || '') + '"' + (d.description ? ' — ' + d.description : '');
      case 'signal.received': return 'Signal "' + (d.name || '') + '" received';
      case 'signal.consumed': return 'Signal "' + (d.name || '') + '" delivered to workflow';
      case 'log': return d.message || '';
      default: return ev.type;
    }
  }
  function renderTimeline(events) {
    if (!events || events.length === 0) return '<div class="subtle-empty">No events recorded yet.</div>';
    return '<ul class="timeline">' + events.map(function (ev) {
      var key = 'evt-' + ev.id;
      var cls = eventClass(ev.type);
      var hasData = ev.data !== undefined && ev.data !== null;
      var open = state.openDetails[key] ? ' open' : '';
      var details = hasData
        ? '<details class="event-data" data-detail-id="' + esc(key) + '"' + open + '><summary>Event payload</summary><pre>' + esc(fmtJson(ev.data)) + '</pre></details>'
        : '';
      var summary = eventSummary(ev);
      return '<li class="timeline-item ' + cls + '">' +
        '<div class="timeline-dot" aria-hidden="true">' + eventIcon(ev.type) + '</div>' +
        '<div class="timeline-body"><div class="timeline-head">' +
          '<span class="event-type">' + esc(ev.type) + '</span>' +
          '<span class="timeline-summary">' + esc(summary) + '</span>' +
          '<span class="timeline-time" title="' + esc(fmtTime(ev.createdAt)) + '">' + esc(timeAgo(ev.createdAt)) + '</span>' +
        '</div>' + details + '</div></li>';
    }).join('') + '</ul>';
  }

  function renderOperations(ops) {
    if (!ops || ops.length === 0) return '<div class="subtle-empty">No operations journaled yet.</div>';
    return '<div class="table-wrap"><table><thead><tr><th>#</th><th>Kind</th><th>Name</th><th>Status</th><th>Attempts</th><th>Duration</th><th>Result / progress</th></tr></thead><tbody>' +
      ops.map(function (op) {
        var dur = op.completedAt && op.startedAt ? fmtDuration(Math.max(0, op.completedAt - op.startedAt)) : '—';
        var kindClass = op.kind === 'agent' ? 'custom' : 'builtin';
        var detail = '';
        if (op.error) detail = '<span style="color:#ffb3c0">' + esc(op.error.name + ': ' + op.error.message) + '</span>';
        else if (op.result !== undefined) detail = '<code class="op-name">' + esc(shortJson(op.result, 160)) + '</code>';
        else if (op.progress !== undefined) detail = '<span class="td-muted">progress: ' + esc(shortJson(op.progress, 120)) + '</span>';
        else detail = '<span class="td-muted">—</span>';
        var canWatch = op.kind === 'agent' || op.kind === 'lifecycle';
        var watchSession = canWatch ? opSessionID(op) : '';
        var watchBtn = canWatch
          ? ' <button type="button" class="btn small ghost" data-action="open-activity" data-seq="' + esc(op.seq) + '" data-session="' + esc(watchSession) + '">' + (op.status === 'running' ? '● Watch live' : 'View chat') + '</button>'
          : '';
        return '<tr><td class="td-mono">' + esc(op.seq) + '</td>' +
          '<td><span class="tag ' + kindClass + '">' + esc(op.kind) + '</span></td>' +
          '<td class="op-name">' + esc(op.name) + '</td>' +
          '<td>' + badge(op.status === 'running' ? 'running' : op.status === 'completed' ? 'completed' : 'failed') + '</td>' +
          '<td class="td-mono">' + esc(op.attempts) + '</td>' +
          '<td class="td-mono">' + esc(dur) + '</td>' +
          '<td class="td-muted">' + detail + watchBtn + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function renderSignals(signals) {
    if (!signals || signals.length === 0) return '<div class="subtle-empty">No signals received for this run yet.</div>';
    return '<div class="table-wrap"><table><thead><tr><th>ID</th><th>Signal</th><th>Payload</th><th>Status</th><th>Received</th><th>Consumed</th></tr></thead><tbody>' +
      signals.map(function (sig) {
        return '<tr><td class="td-mono">' + esc(sig.id) + '</td>' +
          '<td class="op-name">' + esc(sig.name) + '</td>' +
          '<td><code class="op-name">' + esc(shortJson(sig.payload, 120)) + '</code></td>' +
          '<td>' + (sig.consumedSeq !== undefined ? '<span class="badge completed">consumed</span>' : '<span class="badge waiting">queued</span>') + '</td>' +
          '<td class="td-muted" title="' + esc(fmtTime(sig.createdAt)) + '">' + esc(timeAgo(sig.createdAt)) + '</td>' +
          '<td class="td-muted">' + (sig.consumedAt ? esc(fmtTime(sig.consumedAt)) : '—') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function approvalSignal(name) {
    return name === 'approval' || name.indexOf('approve') === 0 || name.indexOf('approval') === 0;
  }

  function buildDetailHtml(data) {
    var run = data.run;
    var ops = data.operations || [];
    var events = data.events || [];
    var signals = data.signals || [];
    var terminal = isTerminal(run.status);
    var waitingSignal = run.status === 'waiting' && run.waitingFor && run.waitingFor.kind === 'signal' ? run.waitingFor : null;
    var html = '<a class="back-link" href="#/">← All runs</a>';
    html += '<div class="run-header"><div>' +
      '<div class="run-title-row"><span class="run-title">' + esc(run.workflow) + '</span>' + badge(run.status) + '</div>' +
      '<div class="run-id-row"><span class="run-id">' + esc(run.id) + '</span>' +
        '<button class="icon-btn" data-action="copy" data-copy="' + esc(run.id) + '" title="Copy run id">⧉ copy</button>' +
        '<span>·</span><span title="' + esc(fmtTime(run.createdAt)) + '">created ' + esc(timeAgo(run.createdAt)) + '</span>' +
        (run.startedAt ? '<span>· started ' + esc(timeAgo(run.startedAt)) + '</span>' : '') +
        (run.finishedAt ? '<span>· finished ' + esc(timeAgo(run.finishedAt)) + '</span>' : '') +
      '</div></div>' +
      '<div class="run-actions">' +
        (!terminal ? '<button class="btn" data-action="open-signal">Send signal</button>' : '') +
        (!terminal ? '<button class="btn danger" data-action="cancel-run">Cancel run</button>' : '') +
      '</div></div>';

    if (waitingSignal) {
      html += '<div class="action-banner ' + (approvalSignal(waitingSignal.name) ? '' : 'signal') + '">' +
        '<div><div class="action-banner-title">' + (approvalSignal(waitingSignal.name) ? '✋ Approval required' : '📡 Waiting for signal') + ': <span class="mono">' + esc(waitingSignal.name) + '</span></div>' +
        '<div class="action-banner-desc">' + esc(waitingSignal.description || 'Send the signal payload to let this run continue.') + '</div></div>' +
        '<div class="action-banner-buttons">' +
          (approvalSignal(waitingSignal.name)
            ? '<button class="btn success" data-action="approve-run">✓ Approve</button><button class="btn danger" data-action="reject-run">✕ Reject</button>'
            : '<button class="btn primary" data-action="open-signal">Send signal</button>') +
        '</div></div>';
    } else if (run.status === 'waiting' && run.waitingFor && run.waitingFor.kind === 'timer') {
      html += '<div class="action-banner"><div><div class="action-banner-title">◷ Timer waiting</div>' +
        '<div class="action-banner-desc">Resumes automatically at ' + esc(fmtTime(run.waitingFor.dueAt)) + ' (' + esc(timeAgo(run.waitingFor.dueAt).replace(' ago', '')) + ').</div></div></div>';
    }

    html += '<div class="detail-grid">';
    html += '<div class="card"><div class="card-head"><span class="card-title">Input</span></div><div class="card-body"><pre class="code-block">' + esc(fmtJson(run.input)) + '</pre></div></div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Run details</span></div><div class="card-body"><div class="kv-grid">' +
      '<div class="kv-item"><div class="kv-label">Workflow</div><div class="kv-val mono">' + esc(run.workflow) + '</div></div>' +
      '<div class="kv-item"><div class="kv-label">Status</div><div class="kv-val">' + esc(run.status) + '</div></div>' +
      '<div class="kv-item"><div class="kv-label">Created</div><div class="kv-val">' + esc(fmtTime(run.createdAt)) + '</div></div>' +
      '<div class="kv-item"><div class="kv-label">Started</div><div class="kv-val">' + esc(run.startedAt ? fmtTime(run.startedAt) : '—') + '</div></div>' +
      '<div class="kv-item"><div class="kv-label">Finished</div><div class="kv-val">' + esc(run.finishedAt ? fmtTime(run.finishedAt) : '—') + '</div></div>' +
      '<div class="kv-item"><div class="kv-label">Duration</div><div class="kv-val mono">' + esc(fmtDuration(runDuration(run))) + '</div></div>' +
      (run.waitingFor ? '<div class="kv-item"><div class="kv-label">Waiting for</div><div class="kv-val mono">' + esc(run.waitingFor.kind === 'signal' ? 'signal: ' + run.waitingFor.name : 'timer: ' + fmtTime(run.waitingFor.dueAt)) + '</div></div>' : '') +
      (run.metadata ? '<div class="kv-item"><div class="kv-label">Metadata</div><div class="kv-val mono">' + esc(shortJson(run.metadata, 140)) + '</div></div>' : '') +
    '</div></div></div>';
    html += '</div>';

    if (run.output !== undefined) {
      html += '<div class="card" style="margin-bottom:16px"><div class="card-head"><span class="card-title">Output</span></div><div class="card-body"><pre class="code-block">' + esc(fmtJson(run.output)) + '</pre></div></div>';
    }
    if (run.error) {
      html += '<div class="card" style="margin-bottom:16px;border-color:rgba(255,107,129,0.35)"><div class="card-head"><span class="card-title" style="color:#ffb3c0">Error</span></div><div class="card-body"><pre class="code-block error-block">' + esc(fmtJson(run.error)) + '</pre></div></div>';
    }

    var transcriptOps = [];
    var activeTranscriptOp = null;
    for (var opIndex = 0; opIndex < ops.length; opIndex += 1) {
      var candidate = ops[opIndex];
      if (candidate.kind !== 'agent' && candidate.kind !== 'lifecycle') continue;
      transcriptOps.push(candidate);
      if (!activeTranscriptOp && candidate.status === 'running') activeTranscriptOp = candidate;
    }
    if (activeTranscriptOp && state.detailTab !== 'activity') {
      html += '<div class="action-banner waiting"><div class="action-banner-inline"><span class="chat-live-dot" aria-hidden="true"></span>' +
        '<div><div class="action-banner-title">Agent is working' + (activeTranscriptOp.kind === 'agent' ? ' · ' + esc(activeTranscriptOp.name) : ' · lifecycle session') + '</div>' +
        '<div class="action-banner-desc">Watch reasoning, streamed text and tool calls as they happen in the OpenCode chat log.</div></div></div>' +
        '<div class="action-banner-buttons"><button class="btn primary" data-action="detail-tab" data-tab="activity">Watch agent live →</button></div></div>';
    }
    var tabs = [
      { id: 'history', label: 'History', count: events.length },
      { id: 'operations', label: 'Operations', count: ops.length },
      { id: 'signals', label: 'Signals', count: signals.length }
    ];
    if (transcriptOps.length) tabs.push({ id: 'activity', label: activeTranscriptOp ? 'Agent activity · LIVE' : 'Agent activity', count: null, live: !!activeTranscriptOp });
    tabs.push({ id: 'raw', label: 'Raw JSON', count: null });
    html += '<div class="card"><div class="tabs">' + tabs.map(function (tab) {
      return '<button class="tab-btn' + (state.detailTab === tab.id ? ' active' : '') + '" data-action="detail-tab" data-tab="' + tab.id + '">' +
        (tab.live ? '<span class="chat-live-dot" style="margin-right:6px"></span>' : '') +
        esc(tab.label) + (tab.count !== null ? '<span class="tab-count">' + tab.count + '</span>' : '') + '</button>';
    }).join('') + '</div><div class="tab-panel">';
    if (state.detailTab === 'operations') html += renderOperations(ops);
    else if (state.detailTab === 'signals') html += renderSignals(signals);
    else if (state.detailTab === 'activity') html += '<div id="agent-chat">' + renderRunTranscriptPanel() + '</div>';
    else if (state.detailTab === 'raw') html += '<pre class="code-block">' + esc(fmtJson(data)) + '</pre>';
    else html += renderTimeline(events);
    html += '</div></div>';
    return html;
  }

  function bindDetailDetails() {
    var root = document.getElementById('detail-root');
    if (!root) return;
    var nodes = root.querySelectorAll('details[data-detail-id]');
    for (var i = 0; i < nodes.length; i++) {
      (function (node) {
        node.addEventListener('toggle', function () {
          var key = node.getAttribute('data-detail-id');
          if (node.open) state.openDetails[key] = true;
          else delete state.openDetails[key];
        });
      })(nodes[i]);
    }
  }

  function renderDetail() {
    var root = document.getElementById('detail-root');
    if (!root || !state.detail) return;
    var signature = JSON.stringify([state.detail, state.detailTab]);
    if (state.detailSnapshot === signature) return;
    state.detailSnapshot = signature;
    root.innerHTML = buildDetailHtml(state.detail);
    bindDetailDetails();
    if (state.detailTab === 'activity') applyChatScroll('run');
  }

  function refreshDetail() {
    if (state.view !== 'detail' || !state.selectedRunId) return;
    var runId = state.selectedRunId;
    api('/api/runs/' + encodeURIComponent(runId)).then(function (data) {
      if (state.view !== 'detail' || state.selectedRunId !== runId) return;
      state.detail = data;
      if (!document.getElementById('detail-root')) {
        elView.innerHTML = '<div id="detail-root"></div>';
      }
      renderDetail();
      if (hasTranscriptOps(data.operations)) refreshRunTranscript(runId);
    }).catch(function (error) {
      if (state.view !== 'detail' || state.selectedRunId !== runId) return;
      elView.innerHTML = '<a class="back-link" href="#/">← All runs</a><div class="panel"><div class="empty-state"><span class="emoji">🔍</span><div class="big">' +
        (error.status === 404 ? 'Run not found' : 'Could not load run') + '</div>' + esc(error.message) + '</div></div>';
    });
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied ' + text, 'success'); }, function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied ' + text, 'success'); } catch (e) { toast('Copy failed', 'error'); }
    document.body.removeChild(ta);
  }

  function cancelSelectedRun() {
    if (!state.selectedRunId) return;
    var runId = state.selectedRunId;
    if (!window.confirm('Cancel run ' + runId + '? Running steps stop at the next durable boundary.')) return;
    api('/api/runs/' + encodeURIComponent(runId) + '/cancel', { method: 'POST', body: { reason: 'Cancelled from Durflow dashboard' } }).then(function (data) {
      toast(data.immediate ? 'Run cancelled' : 'Cancellation requested — waiting for the current step to reach a safe boundary', 'success');
      refreshDetail();
    }).catch(function (error) { toast(error.message, 'error'); });
  }

  function sendSignal(runId, name, payload) {
    return api('/api/runs/' + encodeURIComponent(runId) + '/signal', { method: 'POST', body: { name: name, payload: payload } }).then(function () {
      toast('Signal "' + name + '" sent', 'success');
      refreshDetail();
    }).catch(function (error) { toast(error.message, 'error'); throw error; });
  }

  function quickApproval(approved) {
    if (!state.selectedRunId || !state.detail) return;
    var wf = state.detail.run.waitingFor;
    if (!wf || wf.kind !== 'signal') return;
    if (approved) {
      sendSignal(state.selectedRunId, wf.name, { approved: true, approver: 'dashboard' });
    } else {
      openSignalModal({ name: wf.name, payload: { approved: false, note: 'Rejected from Durflow dashboard', approver: 'dashboard' } });
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle (opencode-lifecycle integration)
  // ---------------------------------------------------------------------------
  function fmtIso(value) {
    if (!value || typeof value !== 'string') return '—';
    var ts = Date.parse(value);
    if (!isFinite(ts)) return value;
    return fmtTime(ts);
  }
  function isoAgo(value) {
    if (!value || typeof value !== 'string') return '—';
    var ts = Date.parse(value);
    return isFinite(ts) ? timeAgo(ts) : value;
  }
  function renderPhaseChain(summary) {
    var html = '<div class="phase-chain" aria-label="Phase chain">';
    var phases = summary.phases || [];
    for (var i = 0; i < phases.length; i += 1) {
      var step = phases[i];
      html += '<span class="phase-step ' + esc(step.state) + '">' + (step.state === 'done' ? '✓ ' : '') + esc(step.label) + '</span>';
      if (i < phases.length - 1) html += '<span class="phase-arrow" aria-hidden="true">→</span>';
    }
    if (summary.debug) {
      html += '<span class="phase-arrow" aria-hidden="true">·</span><span class="phase-step phase-debug">⟳ Debug' + (summary.debug.round ? ' #' + esc(summary.debug.round) : '') + '</span>';
    }
    html += '</div>';
    return html;
  }
  function renderProgressBars(summary) {
    var p = summary.progress || {};
    var tasksPct = p.tasksTotal > 0 ? Math.round((p.tasksDone / p.tasksTotal) * 100) : 0;
    var criteriaPct = p.criteriaTotal > 0 ? Math.round((p.criteriaMet / p.criteriaTotal) * 100) : 0;
    return '<div class="progress-row">' +
      '<div class="progress-item"><div class="progress-label"><span>Tasks</span><span>' + esc(p.tasksDone) + ' / ' + esc(p.tasksTotal) + (p.tasksDoing ? ' · ' + esc(p.tasksDoing) + ' doing' : '') + '</span></div>' +
        '<div class="progress-bar"><div class="progress-fill success" style="width:' + tasksPct + '%"></div></div></div>' +
      '<div class="progress-item"><div class="progress-label"><span>Acceptance criteria</span><span>' + esc(p.criteriaMet) + ' / ' + esc(p.criteriaTotal) + '</span></div>' +
        '<div class="progress-bar"><div class="progress-fill" style="width:' + criteriaPct + '%"></div></div></div>' +
    '</div>';
  }
  function renderLifecycleActions() {
    var slot = document.getElementById('lifecycle-head-actions');
    if (!slot) return;
    var canStart = !!state.lifecycle.canStart;
    slot.innerHTML = '<button class="btn" data-action="refresh-lifecycle" title="Reload lifecycle runs from disk">↻ Refresh</button>' +
      '<button class="btn primary" data-action="lifecycle-start-open"' + (canStart ? '' : ' disabled title="Requires opencode-lifecycle >= 0.3.0 with RPC"') + '>+ Start lifecycle run</button>';
  }
  function renderLifecycleShell() {
    elView.innerHTML =
      '<div class="page-head">' +
        '<div><h1 class="page-title">Lifecycle runs</h1>' +
        '<p class="page-sub">opencode-lifecycle SDLC &amp; Autopilot runs — phases, gates, tasks, evidence and artifacts alongside your durable Durflow runs.</p></div>' +
        '<div class="head-actions" id="lifecycle-head-actions"></div>' +
      '</div>' +
      '<div id="lifecycle-stats" class="stats-grid"></div>' +
      '<div id="lifecycle-banner"></div>' +
      '<div id="lifecycle-content" class="lifecycle-grid"><div class="panel"><div class="empty-state">Loading lifecycle runs…</div></div></div>';
    renderLifecycleActions();
  }
  function renderLifecycleContent() {
    var content = document.getElementById('lifecycle-content');
    var stats = document.getElementById('lifecycle-stats');
    var banner = document.getElementById('lifecycle-banner');
    if (!content) return;
    renderLifecycleActions();
    var lc = state.lifecycle;
    if (banner) {
      if (!state.connected) {
        banner.innerHTML = '<div class="alert error"><div class="alert-title">API unreachable</div>Could not load lifecycle runs from the Durflow plugin.</div>';
      } else if (!lc.canStart) {
        banner.innerHTML = '<div class="lifecycle-banner"><strong>Read-only integration.</strong> Existing opencode-lifecycle runs are read from <span class="mono">' + esc(lc.artifactDir || '.opencode/lifecycle/runs') + '</span>. To start Lifecycle runs from Durflow, enable <span class="mono">opencode-lifecycle &gt;= 0.3.0</span> alongside this plugin.</div>';
      } else {
        banner.innerHTML = '<div class="lifecycle-banner"><strong>Lifecycle RPC connected.</strong> Start an Autopilot or Guided opencode-lifecycle run here or with <span class="mono">durflow lifecycle-start</span> / the <span class="mono">durflow</span> tool. Runs execute in an OpenCode background session and can be tracked in both dashboards.</div>';
      }
    }
    if (stats) {
      var c = lc.counts || {};
      var cards = [
        { key: 'running', label: 'Active', value: c.active || 0 },
        { key: 'waiting', label: 'Awaiting approval', value: c['awaiting-approval'] || 0 },
        { key: 'failed', label: 'Blocked / paused', value: (c.blocked || 0) + (c.paused || 0) },
        { key: 'completed', label: 'Done', value: c.done || 0 },
        { key: 'total', label: 'Total lifecycle runs', value: c.total || 0 }
      ];
      stats.innerHTML = cards.map(function (card) {
        return '<div class="stat-card ' + card.key + '"><div class="stat-label">' + esc(card.label) + '</div><div class="stat-value">' + esc(card.value) + '</div></div>';
      }).join('');
    }
    if (!lc.runs || lc.runs.length === 0) {
      content.innerHTML = '<div class="panel"><div class="empty-state"><span class="emoji">🧭</span><div class="big">No lifecycle runs yet</div>' +
        (lc.canStart
          ? 'Start a lifecycle run to let an autonomous agent plan, build, verify, review and release — or use <span class="mono">durflow/lifecycle-run</span> from Durflow workflows.'
          : 'Install or upgrade <span class="mono">opencode-lifecycle</span> (&gt;= 0.3.0) to start runs here, or start one in OpenCode with <span class="mono">/goal</span>.') +
        (lc.canStart ? '<div style="margin-top:14px"><button class="btn primary" data-action="lifecycle-start-open">+ Start lifecycle run</button></div>' : '') +
        '</div></div>';
      return;
    }
    content.innerHTML = lc.runs.map(function (run) {
      var p = run.progress || {};
      var evidenceNote = (p.evidenceCount || 0) + ' evidence (' + (p.evidencePassed || 0) + ' pass, ' + (p.evidenceFailed || 0) + ' fail) · ' + (p.findingsOpen || 0) + ' open finding(s)';
      return '<a class="lifecycle-card" href="#/lifecycle/' + encodeURIComponent(run.id) + '" data-lifecycle-id="' + esc(run.id) + '">' +
        '<div class="lifecycle-card-head">' +
          '<span class="lifecycle-card-title">' + esc(run.title) + '</span>' +
          badge(run.status) +
          '<span class="badge running">phase: ' + esc(run.phase) + '</span>' +
          '<span class="badge ' + esc(run.autonomy) + '">' + esc(run.autonomy) + '</span>' +
          '<span class="tag builtin">target: ' + esc(run.target) + '</span>' +
          '<span class="lifecycle-card-id">' + esc(run.id) + '</span>' +
        '</div>' +
        '<div class="lifecycle-goal">' + esc(run.goal) + '</div>' +
        renderPhaseChain(run) +
        renderProgressBars(run) +
        '<div class="lifecycle-foot"><span>' + esc(evidenceNote) + '</span><span>updated ' + esc(isoAgo(run.updatedAt)) + ' · open details →</span></div>' +
      '</a>';
    }).join('');
  }
  function refreshLifecycle() {
    if (state.view !== 'lifecycle') return;
    api('/api/lifecycle/runs').then(function (data) {
      if (state.view !== 'lifecycle') return;
      state.lifecycle.runs = data.runs || [];
      state.lifecycle.total = data.total || 0;
      state.lifecycle.counts = data.counts || {};
      state.lifecycle.canStart = !!data.canStart;
      state.lifecycle.artifactDir = data.artifactDir || '';
      renderLifecycleContent();
    }).catch(function (error) {
      state.lifecycle.counts = {};
      state.lifecycle.runs = [];
      if (state.view === 'lifecycle') renderLifecycleContent();
      var banner = document.getElementById('lifecycle-banner');
      if (banner && !state.connected) banner.innerHTML = '<div class="alert error"><div class="alert-title">API unreachable</div>' + esc(error.message) + '</div>';
    });
  }
  function renderLifecycleDetailLoading(runId) {
    elView.innerHTML = '<a class="back-link" href="#/lifecycle">← Lifecycle runs</a><div class="panel"><div class="empty-state">Loading lifecycle run <span class="mono">' + esc(runId) + '</span>…</div></div>';
  }
  function refreshLifecycleDetail() {
    if (state.view !== 'lifecycle-detail' || !state.selectedRunId) return;
    var runId = state.selectedRunId;
    api('/api/lifecycle/runs/' + encodeURIComponent(runId)).then(function (data) {
      if (state.view !== 'lifecycle-detail' || state.selectedRunId !== runId) return;
      state.lifecycle.detail = data;
      state.lifecycle.detailId = runId;
      state.lifecycle.artifactDir = data.artifactDir || state.lifecycle.artifactDir;
      renderLifecycleDetail();
    }).catch(function (error) {
      if (state.view !== 'lifecycle-detail' || state.selectedRunId !== runId) return;
      elView.innerHTML = '<a class="back-link" href="#/lifecycle">← Lifecycle runs</a><div class="panel"><div class="empty-state"><span class="emoji">🔍</span><div class="big">' +
        (error.status === 404 ? 'Lifecycle run not found' : 'Could not load lifecycle run') + '</div>' + esc(error.message) + '</div></div>';
    });
  }
  function renderLifecycleDetail() {
    if (state.view !== 'lifecycle-detail') return;
    var data = state.lifecycle.detail;
    if (!data) return;
    var artifacts = data.artifacts || {};
    var artifactNames = Object.keys(artifacts);
    if (!state.lifecycle.artifact || artifacts[state.lifecycle.artifact] === undefined) {
      state.lifecycle.artifact = artifactNames.length ? artifactNames[0] : '';
    }
    var signature = JSON.stringify([data.run, data.summary, data.artifacts, state.lifecycle.artifact]);
    if (state.lifecycle.snapshot === signature && document.getElementById('lifecycle-detail-root')) return;
    state.lifecycle.snapshot = signature;
    elView.innerHTML = '<div id="lifecycle-detail-root">' + buildLifecycleDetailHtml(data) + '</div>';
    applyChatScroll('lifecycle');
  }
  function buildLifecycleDetailHtml(data) {
    var run = data.run || {};
    var summary = data.summary || {};
    var artifacts = data.artifacts || {};
    var names = Object.keys(artifacts);
    var html = '<a class="back-link" href="#/lifecycle">← Lifecycle runs</a>';
    html += '<section class="run-header">' +
      '<div class="run-title-row"><span class="run-title">' + esc(summary.title || run.title || run.goal || 'Lifecycle run') + '</span>' + badge(summary.status || run.status) + '</div>' +
      '<div class="run-id-row"><span class="run-id">' + esc(run.id) + '</span><span>·</span><span class="badge ' + esc(summary.autonomy) + '">' + esc(summary.autonomy) + '</span><span class="tag builtin">target: ' + esc(summary.target) + '</span><span class="badge running">phase: ' + esc(summary.phase) + '</span></div>' +
      '<div class="lifecycle-goal" style="margin-top:10px;color:var(--text);white-space:pre-wrap">' + esc(run.goal) + '</div>' +
      renderPhaseChain(summary) +
      renderProgressBars(summary) +
      '<div class="kv-grid" style="margin-top:14px">' +
        '<div class="kv-item"><div class="kv-label">Status</div><div class="kv-val">' + esc(summary.status) + (summary.statusReason ? ' — ' + esc(summary.statusReason) : '') + '</div></div>' +
        '<div class="kv-item"><div class="kv-label">Created</div><div class="kv-val">' + esc(fmtIso(run.createdAt)) + '</div></div>' +
        '<div class="kv-item"><div class="kv-label">Updated</div><div class="kv-val" title="' + esc(fmtIso(run.updatedAt)) + '">' + esc(isoAgo(run.updatedAt)) + '</div></div>' +
        '<div class="kv-item"><div class="kv-label">Finished</div><div class="kv-val">' + esc(fmtIso(run.finishedAt)) + '</div></div>' +
        (run.sessionID ? '<div class="kv-item"><div class="kv-label">OpenCode session</div><div class="kv-val mono">' + esc(run.sessionID) + '</div></div>' : '') +
        (summary.pendingApproval && summary.pendingApproval.gate ? '<div class="kv-item"><div class="kv-label">Pending approval</div><div class="kv-val">' + esc(summary.pendingApproval.gate) + '</div></div>' : '') +
      '</div>' +
    '</section>';
    if (summary.pendingApproval && summary.pendingApproval.gate) {
      html += '<div class="action-banner waiting"><div class="action-banner-title">✋ Awaiting human approval: ' + esc(summary.pendingApproval.gate) + '</div><div class="action-banner-desc">Answer the approval form in OpenCode or use /lifecycle approve or /lifecycle reject.</div></div>';
    }
    if (summary.debug) {
      html += '<div class="card" style="margin-bottom:16px"><div class="card-head"><span class="card-title">Debug loop' + (summary.debug.round ? ' · round ' + esc(summary.debug.round) : '') + '</span></div><div class="card-body">' +
        (summary.debug.symptom ? '<div class="lifecycle-item-detail"><strong>Symptom:</strong> ' + esc(summary.debug.symptom) + '</div>' : '') +
        (summary.debug.rootCause ? '<div class="lifecycle-item-detail"><strong>Root cause:</strong> ' + esc(summary.debug.rootCause) + '</div>' : '') +
        (summary.debug.reproduction ? '<div class="lifecycle-item-detail"><strong>Reproduction:</strong> ' + esc(summary.debug.reproduction) + '</div>' : '') +
        (summary.debug.fixPlan ? '<div class="lifecycle-item-detail"><strong>Fix plan:</strong> ' + esc(summary.debug.fixPlan) + '</div>' : '') +
      '</div></div>';
    }
    html += '<div class="card lifecycle-activity"><div class="card-head"><span class="card-title">Agent activity</span>' +
      '<span class="td-muted td-mono">' + (summary.sessionID ? 'session ' + esc(summary.sessionID) : 'no OpenCode session') + '</span></div>' +
      '<div class="card-body chat-card-body" id="lifecycle-chat-slot">' + renderLifecycleTranscriptBody() + '</div></div>';
    html += '<div class="lifecycle-detail-grid">';
    // Left column
    html += '<div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Tasks (' + esc((summary.progress || {}).tasksTotal || 0) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.tasks || []).length ? (run.tasks || []).map(function (task) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top"><span class="mono td-muted">' + esc(task.id) + '</span><span class="lifecycle-item-title">' + esc(task.title) + '</span>' + badge(task.status) + '</div>' +
          (task.detail ? '<div class="lifecycle-item-detail">' + esc(task.detail) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No tasks recorded yet.</div>') +
    '</div></div></div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Evidence (' + esc((run.evidence || []).length) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.evidence || []).length ? (run.evidence || []).map(function (item) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top"><span class="lifecycle-item-title">' + esc(item.name || item.kind || 'evidence') + '</span>' + badge(item.status || 'open') + (item.kind ? '<span class="tag custom">' + esc(item.kind) + '</span>' : '') + (item.phase ? '<span class="td-muted td-mono">' + esc(item.phase) + '</span>' : '') + '</div>' +
          (item.command ? '<div class="lifecycle-item-detail"><span class="mono">' + esc(item.command) + '</span>' + (item.exitCode !== undefined ? ' → exit ' + esc(item.exitCode) : '') + '</div>' : '') +
          (item.summary ? '<div class="lifecycle-item-detail">' + esc(item.summary) + '</div>' : '') +
          (item.at ? '<div class="lifecycle-item-meta">' + esc(fmtIso(item.at)) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No evidence recorded yet.</div>') +
    '</div></div></div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Transitions (' + esc((run.transitions || []).length) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.transitions || []).length ? (run.transitions || []).map(function (item) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top"><span class="lifecycle-item-title mono">' + esc(item.from) + ' → ' + esc(item.to) + '</span>' + (item.via ? '<span class="tag custom">' + esc(item.via) + '</span>' : '') + '</div>' +
          (item.reason ? '<div class="lifecycle-item-detail">' + esc(item.reason) + '</div>' : '') +
          (item.at ? '<div class="lifecycle-item-meta">' + esc(fmtIso(item.at)) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No phase transitions yet.</div>') +
    '</div></div></div>';
    html += '</div>';
    // Right column
    html += '<div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Acceptance criteria (' + esc((summary.progress || {}).criteriaTotal || 0) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.criteria || []).length ? (run.criteria || []).map(function (item) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top"><span class="mono td-muted">' + esc(item.id) + '</span><span class="lifecycle-item-title">' + esc(item.text) + '</span>' + badge(item.status) + '</div>' +
          (item.evidence ? '<div class="lifecycle-item-detail">' + esc(item.evidence) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No criteria recorded yet.</div>') +
    '</div></div></div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Findings (' + esc((run.findings || []).length) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.findings || []).length ? (run.findings || []).map(function (item) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top">' + (item.severity ? badge(item.severity) : '') + '<span class="lifecycle-item-title">' + esc(item.title) + '</span>' + badge(item.status || 'open') + '</div>' +
          (item.detail ? '<div class="lifecycle-item-detail">' + esc(item.detail) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No findings recorded.</div>') +
    '</div></div></div>';
    html += '<div class="card"><div class="card-head"><span class="card-title">Decisions (' + esc((run.decisions || []).length) + ')</span></div><div class="card-body"><div class="lifecycle-section-list">' +
      ((run.decisions || []).length ? (run.decisions || []).map(function (item) {
        return '<div class="lifecycle-item"><div class="lifecycle-item-top"><span class="lifecycle-item-title">' + esc(item.title) + '</span>' + (item.at ? '<span class="lifecycle-item-meta">' + esc(isoAgo(item.at)) + '</span>' : '') + '</div>' +
          (item.choice ? '<div class="lifecycle-item-detail"><strong>Choice:</strong> ' + esc(item.choice) + '</div>' : '') +
          (item.rationale ? '<div class="lifecycle-item-detail">' + esc(item.rationale) + '</div>' : '') + '</div>';
      }).join('') : '<div class="td-muted">No decisions recorded yet.</div>') +
    '</div></div></div>';
    html += '</div></div>';
    // Artifacts
    html += '<div class="card"><div class="card-head"><span class="card-title">Artifacts (' + names.length + ')</span>' +
      '<span class="td-muted td-mono">' + esc(state.lifecycle.artifactDir || '.opencode/lifecycle/runs') + '/runs/' + esc(run.id) + '</span></div><div class="card-body">';
    if (names.length) {
      var selected = state.lifecycle.artifact && artifacts[state.lifecycle.artifact] !== undefined ? state.lifecycle.artifact : names[0];
      state.lifecycle.artifact = selected;
      html += '<div class="artifact-tabs" role="tablist" aria-label="Lifecycle artifacts">' + names.map(function (name) {
        return '<button type="button" class="artifact-tab' + (name === selected ? ' active' : '') + '" role="tab" aria-selected="' + (name === selected ? 'true' : 'false') + '" data-action="lifecycle-artifact" data-artifact="' + esc(name) + '">' + esc(name) + '</button>';
      }).join('') + '</div>' +
      '<pre class="code-block artifact-text" aria-label="' + esc(selected) + '">' + esc(artifacts[selected] || '') + '</pre>';
    } else {
      html += '<div class="td-muted">No artifacts written yet (brief.md, plan.md, tasks.md, review.md, … appear as the run progresses).</div>';
    }
    html += '</div></div>';
    html += '<details class="card" style="margin-top:14px"><summary style="cursor:pointer;padding:12px 16px;list-style:none"><span class="card-title">Raw state.json</span></summary><div class="card-body"><pre class="code-block artifact-text">' + esc(fmtJson(run)) + '</pre></div></details>';
    return html;
  }
  function openLifecycleStartModal() {
    if (!state.lifecycle.canStart) {
      toast('Starting Lifecycle runs requires opencode-lifecycle >= 0.3.0 with RPC. Existing runs remain viewable read-only.', 'error');
      return;
    }
    state.modal = { type: 'lifecycle-start', goal: '', target: 'implemented', autonomy: 'autopilot', title: '' };
    renderModal();
  }
  function submitLifecycleStartForm(event) {
    event.preventDefault();
    if (!state.modal) return;
    var goal = document.getElementById('lifecycle-goal').value.trim();
    if (!goal) { showFormError('lifecycle-start-error', 'A goal is required to start a Lifecycle run.'); return; }
    var target = document.getElementById('lifecycle-target').value;
    var autonomy = document.getElementById('lifecycle-autonomy').value;
    var title = document.getElementById('lifecycle-title').value.trim();
    var body = { goal: goal, target: target, autonomy: autonomy };
    if (title) body.title = title;
    var button = event.target.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    api('/api/lifecycle/runs', { method: 'POST', body: body }).then(function (data) {
      closeModal();
      toast('Started lifecycle run ' + data.runId + ' (' + autonomy + ', target ' + target + ')', 'success');
      if (state.view === 'lifecycle') refreshLifecycle();
      navigate('#/lifecycle/' + encodeURIComponent(data.runId));
    }).catch(function (error) {
      if (button) button.disabled = false;
      showFormError('lifecycle-start-error', error.message);
    });
  }

  // ---------------------------------------------------------------------------
  // Modals
  // ---------------------------------------------------------------------------
  function findWorkflow(name) {
    for (var i = 0; i < state.workflows.length; i++) if (state.workflows[i].name === name) return state.workflows[i];
    return null;
  }
  function openStartModal(workflowName) {
    var selected = workflowName && findWorkflow(workflowName) ? workflowName : (state.workflows[0] ? state.workflows[0].name : '');
    var wf = findWorkflow(selected);
    state.modal = {
      type: 'start',
      workflow: selected,
      inputText: wf && wf.inputExample !== undefined ? JSON.stringify(wf.inputExample, null, 2) : '{\n  \n}'
    };
    renderModal();
  }
  function openSignalModal(preset) {
    if (!state.selectedRunId) return;
    var waiting = state.detail && state.detail.run.waitingFor && state.detail.run.waitingFor.kind === 'signal' ? state.detail.run.waitingFor : null;
    var name = preset && preset.name ? preset.name : (waiting ? waiting.name : '');
    var payload = preset && preset.payload !== undefined ? preset.payload : (approvalSignal(name) ? { approved: true, approver: 'dashboard' } : {});
    state.modal = { type: 'signal', runId: state.selectedRunId, name: name, payloadText: JSON.stringify(payload, null, 2) };
    renderModal();
  }
  function closeModal() {
    state.modal = null;
    elModal.innerHTML = '';
  }
  function renderModal() {
    if (!state.modal) { elModal.innerHTML = ''; return; }
    if (state.modal.type === 'start') {
      var wfList = state.workflows.map(function (wf) {
        return '<option value="' + esc(wf.name) + '"' + (wf.name === state.modal.workflow ? ' selected' : '') + '>' + esc(wf.name) + (wf.builtIn ? ' · built-in' : '') + '</option>';
      }).join('');
      var selected = findWorkflow(state.modal.workflow);
      elModal.innerHTML = '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<div class="modal-head"><div class="modal-title" id="modal-title">Start workflow run</div><button class="modal-close" data-action="close-modal" aria-label="Close">×</button></div>' +
        '<form id="start-form" novalidate><div class="modal-body">' +
          '<div class="field"><label for="start-workflow-select">Workflow</label><select id="start-workflow-select">' + wfList + '</select>' +
            '<div class="hint" id="start-workflow-desc">' + esc(selected && selected.description ? selected.description : 'Choose a registered workflow.') + '</div></div>' +
          '<div class="field"><label for="start-input">Input (JSON)</label><textarea id="start-input" rows="8" spellcheck="false">' + esc(state.modal.inputText) + '</textarea>' +
            '<div class="hint">Stored in the durable journal and passed to <span class="mono">handler(ctx, input)</span>.</div></div>' +
          '<div class="field"><label for="start-id">Custom run id <span class="hint">(optional)</span></label><input id="start-id" type="text" placeholder="leave empty for auto-generated id" autocomplete="off"></div>' +
          '<div class="form-error" id="start-error"></div>' +
        '</div><div class="modal-foot"><button type="button" class="btn ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Start run →</button></div></form>' +
      '</div></div>';
      var select = document.getElementById('start-workflow-select');
      select.addEventListener('change', function () {
        state.modal.workflow = select.value;
        var wf = findWorkflow(select.value);
        state.modal.inputText = wf && wf.inputExample !== undefined ? JSON.stringify(wf.inputExample, null, 2) : '{\n  \n}';
        document.getElementById('start-input').value = state.modal.inputText;
        document.getElementById('start-workflow-desc').textContent = wf && wf.description ? wf.description : 'Choose a registered workflow.';
      });
      document.getElementById('start-form').addEventListener('submit', submitStartForm);
      var first = document.getElementById('start-workflow-select');
      if (first) setTimeout(function () { try { first.focus(); } catch (e) {} }, 20);
    } else if (state.modal.type === 'signal') {
      var waiting = state.detail && state.detail.run.waitingFor && state.detail.run.waitingFor.kind === 'signal' ? state.detail.run.waitingFor : null;
      var desc = waiting && waiting.name === state.modal.name && waiting.description ? waiting.description : 'Deliver a signal to run ' + state.modal.runId + '.';
      elModal.innerHTML = '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<div class="modal-head"><div class="modal-title" id="modal-title">Send signal</div><button class="modal-close" data-action="close-modal" aria-label="Close">×</button></div>' +
        '<form id="signal-form" novalidate><div class="modal-body">' +
          '<div class="hint">' + esc(desc) + '</div>' +
          '<div class="field"><label for="signal-name">Signal name</label><input id="signal-name" type="text" value="' + esc(state.modal.name) + '" placeholder="e.g. approval" autocomplete="off"></div>' +
          '<div class="field"><label for="signal-payload">Payload (JSON)</label><textarea id="signal-payload" rows="6" spellcheck="false">' + esc(state.modal.payloadText) + '</textarea></div>' +
          '<div class="form-error" id="signal-error"></div>' +
        '</div><div class="modal-foot"><button type="button" class="btn ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Send signal →</button></div></form>' +
      '</div></div>';
      document.getElementById('signal-form').addEventListener('submit', submitSignalForm);
      var nameInput = document.getElementById('signal-name');
      if (nameInput) setTimeout(function () { try { nameInput.focus(); } catch (e) {} }, 20);
    } else if (state.modal.type === 'lifecycle-start') {
      elModal.innerHTML = '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<div class="modal-head"><div class="modal-title" id="modal-title">Start Lifecycle run</div><button class="modal-close" data-action="close-modal" aria-label="Close">×</button></div>' +
        '<form id="lifecycle-start-form" novalidate><div class="modal-body">' +
          '<div class="hint">Launches an <span class="mono">opencode-lifecycle</span> run in a background OpenCode session. The Lifecycle plugin drives the agent through Plan → Build → Verify → Review → Release; this run can later be tracked from the Durflow dashboard and workflows.</div>' +
          '<div class="field"><label for="lifecycle-goal">Goal</label><textarea id="lifecycle-goal" rows="4" placeholder="e.g. Add a README section describing the CLI and keep tests green" spellcheck="false">' + esc(state.modal.goal) + '</textarea></div>' +
          '<div class="field"><label for="lifecycle-title">Title <span class="hint">(optional)</span></label><input id="lifecycle-title" type="text" value="' + esc(state.modal.title) + '" placeholder="Short run title" autocomplete="off"></div>' +
          '<div class="field"><label for="lifecycle-target">Definition of done (target)</label><select id="lifecycle-target">' +
            '<option value="implemented"' + (state.modal.target === 'implemented' ? ' selected' : '') + '>implemented — Plan → Build → Verify → Review</option>' +
            '<option value="released"' + (state.modal.target === 'released' ? ' selected' : '') + '>released — also Release</option>' +
            '<option value="operated"' + (state.modal.target === 'operated' ? ' selected' : '') + '>operated — also Operate</option>' +
          '</select></div>' +
          '<div class="field"><label for="lifecycle-autonomy">Autonomy</label><select id="lifecycle-autonomy">' +
            '<option value="autopilot"' + (state.modal.autonomy === 'autopilot' ? ' selected' : '') + '>autopilot — keeps going until done (single agent, no prompts)</option>' +
            '<option value="guided"' + (state.modal.autonomy === 'guided' ? ' selected' : '') + '>guided — human approval gates per phase</option>' +
          '</select></div>' +
          '<div class="form-error" id="lifecycle-start-error"></div>' +
        '</div><div class="modal-foot"><button type="button" class="btn ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Start Lifecycle run →</button></div></form>' +
      '</div></div>';
      document.getElementById('lifecycle-start-form').addEventListener('submit', submitLifecycleStartForm);
      var goalInput = document.getElementById('lifecycle-goal');
      if (goalInput) setTimeout(function () { try { goalInput.focus(); } catch (e) {} }, 20);
    }
  }
  function showFormError(id, message) {
    var node = document.getElementById(id);
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
  }
  function parseJsonField(text, label, allowEmpty) {
    var trimmed = (text || '').trim();
    if (!trimmed) {
      if (allowEmpty) return { ok: true, value: undefined };
      return { ok: false, error: label + ' is required.' };
    }
    try { return { ok: true, value: JSON.parse(trimmed) }; }
    catch (e) { return { ok: false, error: label + ' is not valid JSON: ' + e.message }; }
  }
  function submitStartForm(event) {
    event.preventDefault();
    if (!state.modal) return;
    var workflow = document.getElementById('start-workflow-select').value;
    var parsed = parseJsonField(document.getElementById('start-input').value, 'Input', true);
    if (!parsed.ok) { showFormError('start-error', parsed.error); return; }
    var id = document.getElementById('start-id').value.trim();
    var body = { workflow: workflow };
    if (parsed.value !== undefined) body.input = parsed.value;
    if (id) body.id = id;
    var button = event.target.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    api('/api/runs', { method: 'POST', body: body }).then(function (data) {
      closeModal();
      toast('Started ' + data.run.workflow + ' · ' + data.run.id, 'success');
      navigate('#/runs/' + encodeURIComponent(data.run.id));
    }).catch(function (error) {
      if (button) button.disabled = false;
      showFormError('start-error', error.message);
    });
  }
  function submitSignalForm(event) {
    event.preventDefault();
    if (!state.modal) return;
    var name = document.getElementById('signal-name').value.trim();
    if (!name) { showFormError('signal-error', 'Signal name is required.'); return; }
    var parsed = parseJsonField(document.getElementById('signal-payload').value, 'Payload', true);
    if (!parsed.ok) { showFormError('signal-error', parsed.error); return; }
    var button = event.target.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    api('/api/runs/' + encodeURIComponent(state.modal.runId) + '/signal', { method: 'POST', body: { name: name, payload: parsed.value } }).then(function () {
      var runId = state.modal.runId;
      closeModal();
      toast('Signal "' + name + '" sent', 'success');
      if (state.view === 'detail' && state.selectedRunId === runId) refreshDetail();
    }).catch(function (error) {
      if (button) button.disabled = false;
      showFormError('signal-error', error.message);
    });
  }

  // ---------------------------------------------------------------------------
  // Global events
  // ---------------------------------------------------------------------------
  document.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) {
      if (event.target && event.target.getAttribute && event.target.getAttribute('data-modal-backdrop')) closeModal();
      var row = event.target && event.target.closest ? event.target.closest('tr[data-run-id]') : null;
      if (row) {
        var link = event.target.closest('a');
        if (!link) navigate('#/runs/' + encodeURIComponent(row.getAttribute('data-run-id')));
      }
      return;
    }
    var action = target.getAttribute('data-action');
    if (action === 'open-start') openStartModal('');
    else if (action === 'start-workflow') openStartModal(target.getAttribute('data-workflow') || '');
    else if (action === 'close-modal') closeModal();
    else if (action === 'copy') copyText(target.getAttribute('data-copy') || '');
    else if (action === 'detail-tab') {
      state.detailTab = target.getAttribute('data-tab') || 'history';
      if (state.detailTab === 'activity') state.chatScroll.run = { pinned: true, top: 0 };
      renderDetail();
      if (state.detailTab === 'activity' && state.selectedRunId) refreshRunTranscript(state.selectedRunId);
    }
    else if (action === 'open-activity') {
      state.detailTab = 'activity';
      var selectedSession = target.getAttribute('data-session') || '';
      if (selectedSession) state.transcriptSelected = selectedSession;
      state.chatScroll.run = { pinned: true, top: 0 };
      renderDetail();
      if (state.selectedRunId) refreshRunTranscript(state.selectedRunId);
    }
    else if (action === 'transcript-select') {
      state.transcriptSelected = target.getAttribute('data-session') || '';
      state.chatScroll.run = { pinned: true, top: 0 };
      updateRunChatSlot();
    }
    else if (action === 'chat-latest') {
      var chatKey = target.getAttribute('data-chat-key') || 'run';
      state.chatScroll[chatKey] = { pinned: true, top: 0 };
      applyChatScroll(chatKey);
      if (chatKey === 'run' && state.selectedRunId) refreshRunTranscript(state.selectedRunId);
      if (chatKey === 'lifecycle' && state.selectedRunId) refreshLifecycleTranscript(state.selectedRunId);
    }
    else if (action === 'cancel-run') cancelSelectedRun();
    else if (action === 'open-signal') openSignalModal();
    else if (action === 'approve-run') quickApproval(true);
    else if (action === 'reject-run') quickApproval(false);
    else if (action === 'reload-workflows') reloadWorkflows();
    else if (action === 'lifecycle-start-open') openLifecycleStartModal();
    else if (action === 'refresh-lifecycle') refreshLifecycle();
    else if (action === 'lifecycle-artifact') { state.lifecycle.artifact = target.getAttribute('data-artifact') || ''; renderLifecycleDetail(); }
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.modal) closeModal();
    if (event.key === '/' && state.view === 'runs' && !state.modal) {
      var active = document.activeElement;
      var tag = active && active.tagName ? active.tagName.toLowerCase() : '';
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        var search = document.getElementById('search-input');
        if (search) { event.preventDefault(); search.focus(); }
      }
    }
  });

  // Remember chat scroll/follow preference and toggled reasoning/tool details.
  elView.addEventListener('scroll', function (event) {
    var t = event.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-chat-scroll')) return;
    var key = t.getAttribute('data-chat-scroll');
    var pos = state.chatScroll[key] || { pinned: true, top: 0 };
    pos.top = t.scrollTop;
    pos.pinned = (t.scrollHeight - t.scrollTop - t.clientHeight) < 48;
    state.chatScroll[key] = pos;
  }, true);
  elView.addEventListener('toggle', function (event) {
    var t = event.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-chat-key')) return;
    state.chatOpen[t.getAttribute('data-chat-key')] = !!t.open;
  }, true);

  // Polling loop
  function tick() {
    if (document.hidden) return;
    state.refreshCount += 1;
    if (state.view === 'runs') refreshRuns();
    else if (state.view === 'detail') refreshDetail();
    else if (state.view === 'workflows' && state.refreshCount % 6 === 0) refreshWorkflows();
    else if (state.view === 'lifecycle' && state.refreshCount % 2 === 0) refreshLifecycle();
    else if (state.view === 'lifecycle-detail') refreshLifecycleDetail();
  }

  window.addEventListener('hashchange', handleRoute);
  updateChrome();
  handleRoute();
  setInterval(tick, 1600);
  // Faster live polling for agent chat while viewing activity.
  setInterval(function () {
    if (document.hidden) return;
    if (state.view === 'detail' && state.detailTab === 'activity' && state.selectedRunId) {
      refreshRunTranscript(state.selectedRunId);
    } else if (state.view === 'lifecycle-detail' && state.selectedRunId && !state.lifecycle.transcriptUnavailable) {
      var d = state.lifecycle.detail;
      var s = d && d.summary;
      var active = s && (s.status === 'active' || s.status === 'awaiting-approval');
      if (active || !state.lifecycle.transcript) refreshLifecycleTranscript(state.selectedRunId);
    }
  }, 650);
})();
`;

export function renderDashboard(options: DashboardOptions): string {
  const config = JSON.stringify({
    projectName: options.projectName || "project",
    version: options.version || "0.2.0",
    live: true,
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Durflow · Durable Execution for AI Agents</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%238b7cff'/%3E%3Cstop offset='1' stop-color='%235cc8ff'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='64' height='64' rx='16' fill='url(%23g)'/%3E%3Cpath d='M32 11 50 53H41.5L32 29.5 22.5 53H14z' fill='%2307101f'/%3E%3C/svg%3E">
<style>${DASHBOARD_CSS}</style>
</head>
<body>
<header class="topbar">
  <a class="brand" href="#/">
    <span class="brand-logo" aria-hidden="true">◆</span>
    <div><div class="brand-name">Durflow</div><div class="brand-sub">Durable execution for AI agents</div></div>
  </a>
  <div class="topbar-center">
    <nav class="topnav" aria-label="Sections">
      <a class="topnav-link" data-nav="runs" href="#/">Runs</a>
      <a class="topnav-link" data-nav="workflows" href="#/workflows">Workflows</a>
      <a class="topnav-link" data-nav="lifecycle" href="#/lifecycle">Lifecycle</a>
    </nav>
    <span class="project-pill" id="project-pill">Durflow</span>
  </div>
  <div class="topbar-right">
    <span class="worker-pill" id="worker-pill"><span class="dot"></span>connecting</span>
    <button class="btn primary" data-action="open-start">+ Start workflow</button>
  </div>
</header>
<main id="view"></main>
<footer class="footer"><span id="footer-left"></span><span id="footer-right"></span></footer>
<div id="toast-stack" aria-live="polite"></div>
<div id="modal-root"></div>
<script>window.__DURFLOW_CONFIG__ = ${config};</script>
<script>${DASHBOARD_JS}</script>
</body>
</html>`;
}

export function dashboardAssets(): { css: string; js: string } {
  return { css: DASHBOARD_CSS, js: DASHBOARD_JS };
}
