// ==================== Cloudflare 部署工具 - CSS 程序 ====================
// 部署为独立 Worker 并绑定子域（例如 css.example.com），在主程序开头配置其地址。
// 根据 ?p= 页面参数返回：全局样式 + 对应页面的专属样式，保证与原内联样式完全一致。
const GLOBAL_STYLE = `
  :root {
    --primary: #f38020; --primary-hover: #e06c11;
    --bg: #f0f2f5; --card-bg: #ffffff;
    --text: #2c3e50; --text-light: #7f8c8d;
    --border: #eaedf1; --shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
    --radius: 12px; --btn-radius: 8px;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg); color: var(--text);
    min-height: 100vh; display: flex; align-items: flex-start; justify-content: center; padding: 15px;
    -webkit-font-smoothing: antialiased;
  }
  .container { width: 100%; max-width: 1060px; margin: auto 0; }
  .card { background: var(--card-bg); border-radius: var(--radius); box-shadow: var(--shadow); padding: 25px; position: relative; }
  .page-top-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; gap: 10px; }
  .page-top-spacer { width: 96px; flex-shrink: 0; }
  .page-top-bar h2 { margin-bottom: 0; flex: 1; text-align: center; }
  .guide-top-btn {
    padding: 7px 12px; font-size: 12.5px; background: #fff7ed; color: #c2410c;
    border: 1px solid #fed7aa; border-radius: 8px; text-decoration: none;
    font-weight: 500; white-space: nowrap; cursor: pointer; transition: 0.2s;
    display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;
  }
  .guide-top-btn:hover { background: var(--primary); color: #fff; border-color: var(--primary); }
  h2 { font-size: 20px; font-weight: 600; margin-bottom: 20px; color: #1e293b; text-align: center; }

  input:not([type="checkbox"]):not([type="file"]):not([type="radio"]), select {
    width: 100%; padding: 10px 14px; border: 1px solid var(--border); border-radius: 6px; font-size: 13px;
    outline: none; transition: border-color 0.2s, box-shadow 0.2s; background: #fafbfc;
  }
  input:not([type="checkbox"]):not([type="file"]):not([type="radio"]):focus, select:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(243, 128, 32, 0.1); background: #fff; }
  select:disabled { background: #f1f2f6; color: #a4b0be; cursor: not-allowed; }

  input[type="checkbox"], input[type="radio"] { width: auto; accent-color: var(--primary); cursor: pointer; transform: scale(1.1); margin-right: 6px; padding: 0; }

  button {
    border: none; border-radius: var(--btn-radius); cursor: pointer; font-size: 14px; font-weight: 500;
    transition: all 0.2s; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  }
  .btn-primary { background: var(--primary); color: #fff; }
  .btn-primary:hover { background: var(--primary-hover); transform: translateY(-1px); }
  .btn-danger { background: #e74c3c; color: #fff; }
  .btn-danger:hover { background: #c0392b; transform: translateY(-1px); }
  .btn-icon {
    background: transparent; color: var(--text-light); padding: 6px; border-radius: 6px;
  }
  .btn-icon:hover:not(:disabled) { background: #f1f2f6; color: var(--primary); }
  .btn-icon:disabled { opacity: 0.3; cursor: not-allowed; }

  .nav-links { text-align: center; margin-top: 20px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .nav-links a { display: inline-block; padding: 9px 16px; background: #fff; color: var(--text); border: 1px solid var(--border); border-radius: 8px; text-decoration: none; font-weight: 500; font-size: 13px; transition: 0.2s; box-shadow: 0 2px 4px rgba(0,0,0,0.02); }
  .nav-links a:hover { border-color: var(--primary); color: var(--primary); }
  .nav-links a.active-nav { border-color: var(--primary); background: #fff7ed; color: #c2410c; font-weight: 600; }
  .nav-links a.danger-link { color: #e74c3c; }
  .nav-links a.danger-link:hover { border-color: #e74c3c; background: #fff5f5; }

  .version-footer { text-align: center; margin-top: 12px; display: flex; justify-content: center; align-items: center; }
  .version-pill {
    display: inline-block; font-size: 12px; padding: 5px 14px; border-radius: 999px;
    border: 1px solid #eaedf1; background: #fafbfc; color: #7f8c8d; text-decoration: none;
    transition: 0.2s; cursor: default;
  }
  .version-pill.has-update { background: #10b981; color: #fff; border-color: #10b981; cursor: pointer; font-weight: 500; }
  .version-pill.has-update:hover { background: #059669; }

  textarea { width: 100%; height: 320px; background: #1e293b; color: #4ade80; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 12px; padding: 15px; border-radius: 8px; border: none; resize: vertical; outline: none; line-height: 1.5; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }

  .modal { display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(15,23,42,0.5); justify-content: center; align-items: center; z-index: 1000; padding: 15px; backdrop-filter: blur(2px); }
  .modal.active { display: flex; }
  .modal-content { background: #fff; padding: 20px; border-radius: 12px; width: 100%; max-width: 820px; max-height: 90vh; overflow-y: auto; box-shadow: 0 10px 25px rgba(0,0,0,0.1); }

  .pwd-wrap { position: relative; display: flex; align-items: center; width: 100%; }
  .pwd-wrap input { padding-right: 36px !important; }
  .pwd-toggle { position: absolute; right: 10px; cursor: pointer; color: var(--text-light); display: flex; align-items: center; justify-content: center; transition: 0.2s; }
  .pwd-toggle:hover { color: var(--primary); }

  .guide-section { margin-bottom: 16px; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; background: #fafbfc; }
  .guide-section h4 { font-size: 14px; font-weight: 600; color: #1e293b; margin-bottom: 8px; }
  .guide-section p, .guide-section li { font-size: 12.5px; color: #475569; line-height: 1.65; }
  .guide-section ul { padding-left: 18px; }
  .guide-section pre { background: #1e293b; color: #e2e8f0; padding: 10px 12px; border-radius: 6px; overflow-x: auto; font-size: 11.5px; line-height: 1.5; margin-top: 8px; }

  @media (max-width: 600px) {
    .page-top-spacer { display: none; }
    .page-top-bar h2 { text-align: left; font-size: 17px; }
  }
`;

const PAGE_CSS = {
  login: `    body { background: #f0f2f5; align-items: center; }
    .login-card { max-width: 360px; text-align: center; margin: auto; }
    .form-group { margin-bottom: 20px; text-align: left; }
    button { width: 100%; padding: 12px; font-size: 15px; }
    .error { color: #e74c3c; font-size: 13px; margin-bottom: 15px; background: #fff5f5; padding: 10px; border-radius: 6px; border: 1px solid #fed7d7; }`,
  projects: `    .group-section { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .group-header {
      background: #fafbfc; padding: 12px 16px; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s;
    }
    .group-header:hover { background: #f1f2f6; }
    .group-header-left { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; color: #1e293b; flex-wrap: wrap; }
    .group-badge { font-size: 11px; padding: 2px 8px; border-radius: 99px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-weight: 500; }
    .group-badge.all-badge { background: #eff6ff; color: #1d4ed8; border-color: #dbeafe; }

    .group-body { display: none; padding: 12px 14px; border-top: 1px solid var(--border); background: #fcfcfd; }
    .group-body.active { display: block; }

    .proj-node { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .proj-node:last-child { margin-bottom: 0; }
    .proj-node-header {
      padding: 10px 14px; background: #fff; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s; gap: 8px;
    }
    .proj-node-header:hover { background: #f8fafc; }
    .proj-node-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap; }
    .proj-name-title { font-size: 13.5px; font-weight: 600; color: #1e293b; }
    .type-pill { font-size: 11px; padding: 1px 7px; border-radius: 4px; font-weight: 500; }
    .type-pill.w { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .type-pill.p { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }
    .meta-hint { font-size: 11.5px; color: #64748b; }

    .proj-node-body { display: none; padding: 12px; border-top: 1px solid #e2e8f0; background: #f8fafc; }
    .proj-node-body.active { display: block; }

    .three-cards-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .detail-subcard {
      background: #fff; border: 1px solid #e2e8f0; border-radius: 8px;
      padding: 12px; display: flex; flex-direction: column; min-width: 0;
    }
    .detail-subcard-title {
      font-size: 13px; font-weight: 600; color: #1e293b;
      padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid #f1f5f9;
      display: flex; justify-content: space-between; align-items: center;
    }
    .mini-label { display: block; font-size: 11.5px; font-weight: 500; color: #475569; margin-bottom: 4px; }
    .mini-input, .mini-select {
      padding: 6px 8px !important; font-size: 12px !important; border-radius: 5px !important;
    }
    .mini-row { display: flex; gap: 4px; align-items: center; margin-bottom: 6px; }
    .mini-add-btn {
      background: #e2e8f0; color: #475569; padding: 4px 9px; font-size: 11.5px;
      border-radius: 5px; margin-top: 2px;
    }
    .mini-add-btn:hover { background: #cbd5e1; }
    .mini-save-btn {
      background: #10b981; color: #fff; padding: 6px 12px; font-size: 12px;
      border-radius: 6px; width: 100%; margin-top: 8px;
    }
    .mini-save-btn:hover { background: #059669; }

    .srv-check-list { max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .srv-check-item {
      display: flex; align-items: flex-start; gap: 6px; padding: 6px 8px;
      border: 1px solid #eaedf1; border-radius: 6px; background: #fafbfc;
      font-size: 12px; color: #334155; cursor: pointer; transition: 0.15s;
    }
    .srv-check-item:hover { border-color: var(--primary); background: #fff; }
    .srv-hidden-flag { font-size: 10.5px; color: #dc2626; background: #fef2f2; border: 1px solid #fecaca; padding: 1px 5px; border-radius: 4px; }
    .srv-sub-line { font-size: 11px; color: #94a3b8; margin-top: 2px; word-break: break-all; }

    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }
    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 15px; }

    @media (max-width: 860px) {
      .three-cards-grid { grid-template-columns: 1fr; }
    }`,
  dashboard: `    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .account-name { font-size: 14px; font-weight: 600; color: #1e293b; }
    .account-domain-tag { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-cf-tag { font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 500; }
    .account-cf-tag.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .account-cf-tag.off { color: #64748b; background: #f1f5f9; }

    .project-list { display: none; padding: 12px; border-top: 1px solid var(--border); }
    .project-list.active { display: block; }

    .project-columns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 12px; }
    .project-column { background: #fff; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; min-width: 0; }
    .column-header { background: #f8fafc; padding: 10px 10px; font-size: 12.5px; font-weight: 600; cursor: pointer; display: flex; align-items: center; border-bottom: 1px solid var(--border); color: #1e293b; }
    .column-content { padding: 6px 10px 10px 10px; }

    .dash-grp-block { border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fafbfc; overflow: hidden; }
    .dash-grp-block:last-child { margin-bottom: 0; }
    .dash-grp-header { display: flex; justify-content: space-between; align-items: center; padding: 7px 8px; background: #f1f5f9; cursor: pointer; font-size: 12px; font-weight: 600; color: #334155; user-select: none; }
    .dash-grp-header:hover { background: #e2e8f0; }
    .dash-grp-body { display: none; padding: 6px 8px; background: #fff; border-top: 1px solid #e2e8f0; }
    .dash-grp-body.active { display: block; }
    .dash-grp-sublabel { font-size: 10px; color: #94a3b8; margin: 4px 0 2px; font-weight: 600; }

    .project-item { padding: 6px 0; border-bottom: 1px solid #f1f2f6; }
    .project-item:last-child { border-bottom: none; }
    .project-title { display: flex; align-items: center; cursor: pointer; font-size: 12.5px; color: #334155; }
    .project-details { display: none; margin-top: 4px; padding-left: 20px; font-size: 11px; color: #94a3b8; line-height: 1.5; word-break: break-all; }
    .project-details.active { display: block; }

    .temp-deploy-block { background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px; padding: 10px; display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 8px; align-items: center; }
    .temp-cb-wrap { font-size: 13px; font-weight: 500; color: #475569; display: flex; align-items: center; }

    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }

    .cf-usage-box { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; margin-left: 8px; }
    .cf-usage-inner { display: inline-flex; flex-direction: column; min-width: 148px; }
    .cf-usage-bar { width: 100%; height: 8px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 999px; overflow: hidden; display: flex; }
    .cf-usage-worker { height: 100%; background: #10b981; transition: width 0.3s ease; }
    .cf-usage-pages { height: 100%; background: #3b82f6; transition: width 0.3s ease; }
    .cf-usage-text { font-size: 10.5px; color: #475569; line-height: 1.3; margin-top: 2px; font-variant-numeric: tabular-nums; white-space: nowrap; }

    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 15px; }
    @media (max-width: 780px) {
      .project-columns { grid-template-columns: 1fr; gap: 8px; }
      .temp-deploy-block { grid-template-columns: 1fr 1fr; }
    }`,
  single: `    .form-group { margin-bottom: 14px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .radio-group { display: flex; gap: 20px; align-items: center; padding: 4px 0; }
    .radio-label { display: inline-flex; align-items: center; cursor: pointer; font-size: 13px; margin-bottom: 0; }
    .code-editor-textarea {
      height: 210px; background: #0f172a; color: #f8fafc;
      border: 1px solid #cbd5e1; font-size: 12.5px; line-height: 1.5;
    }
    .code-editor-textarea:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(243, 128, 32, 0.1); }
    .file-upload-box {
      border: 1px dashed #cbd5e1; border-radius: 8px; padding: 10px 12px;
      background: #f8fafc; display: flex; align-items: center; justify-content: space-between;
      gap: 10px; flex-wrap: wrap;
    }
    .file-meta-text { font-size: 12px; color: #64748b; word-break: break-all; }
    .clear-file-btn {
      background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;
      border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer;
    }
    .clear-file-btn:hover { background: #e2e8f0; color: #1e293b; }
    .env-row { display: flex; gap: 8px; margin-bottom: 8px; align-items: center; }
    .env-row input { flex: 2; padding: 8px 10px !important; font-size: 12px !important; }
    .env-row select { flex: 1; padding: 8px 6px !important; font-size: 12px !important; }
    .remove-env-btn { background: #ef4444; color: #fff; border: none; border-radius: 6px; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; font-size: 12px; }
    .remove-env-btn:hover { background: #dc2626; }
    .add-env-btn { background: #e2e8f0; color: #475569; border: none; border-radius: 6px; padding: 6px 12px; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin-top: 2px; }
    .add-env-btn:hover { background: #cbd5e1; }
    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }
    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 10px; }`,
  autodeploy: `    .status-banner {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
      padding: 12px 14px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; margin-bottom: 14px; font-size: 12.5px; color: #334155;
    }
    .status-pill-on { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .status-pill-off { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; padding: 2px 8px; border-radius: 999px; font-weight: 600; }

    .group-section { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .group-header {
      background: #fafbfc; padding: 12px 16px; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s;
    }
    .group-header:hover { background: #f1f2f6; }
    .group-header-left { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; color: #1e293b; flex-wrap: wrap; }
    .group-badge { font-size: 11px; padding: 2px 8px; border-radius: 99px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-weight: 500; }
    .group-badge.all-badge { background: #eff6ff; color: #1d4ed8; border-color: #dbeafe; }

    .group-body { display: none; padding: 12px 14px; border-top: 1px solid var(--border); background: #fcfcfd; }
    .group-body.active { display: block; }

    .proj-node { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .proj-node:last-child { margin-bottom: 0; }
    .proj-node-header {
      padding: 10px 14px; background: #fff; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s; gap: 8px;
    }
    .proj-node-header:hover { background: #f8fafc; }
    .proj-node-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap; }
    .proj-name-title { font-size: 13.5px; font-weight: 600; color: #1e293b; }
    .type-pill { font-size: 11px; padding: 1px 7px; border-radius: 4px; font-weight: 500; }
    .type-pill.w { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .type-pill.p { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }
    .auto-active-tag { font-size: 11px; padding: 1px 7px; border-radius: 4px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-weight: 600; }
    .meta-hint { font-size: 11.5px; color: #64748b; }

    .proj-node-body { display: none; padding: 12px; border-top: 1px solid #e2e8f0; background: #f8fafc; }
    .proj-node-body.active { display: block; }

    .three-cards-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .detail-subcard {
      background: #fff; border: 1px solid #e2e8f0; border-radius: 8px;
      padding: 12px; display: flex; flex-direction: column; min-width: 0;
    }
    .detail-subcard-title {
      font-size: 13px; font-weight: 600; color: #1e293b;
      padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid #f1f5f9;
      display: flex; justify-content: space-between; align-items: center;
    }
    .mini-label { display: block; font-size: 11.5px; font-weight: 500; color: #475569; margin-bottom: 4px; }
    .mini-input, .mini-select {
      padding: 6px 8px !important; font-size: 12px !important; border-radius: 5px !important;
    }
    .mini-row { display: flex; gap: 4px; align-items: center; margin-bottom: 6px; }
    .mini-add-btn {
      background: #e2e8f0; color: #475569; padding: 4px 9px; font-size: 11.5px;
      border-radius: 5px; margin-top: 2px;
    }
    .mini-add-btn:hover { background: #cbd5e1; }
    .mini-save-btn {
      background: #10b981; color: #fff; padding: 6px 12px; font-size: 12px;
      border-radius: 6px; width: 100%; margin-top: 8px;
    }
    .mini-save-btn:hover { background: #059669; }

    .srv-check-list { max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .srv-check-item {
      display: flex; align-items: flex-start; gap: 6px; padding: 6px 8px;
      border: 1px solid #eaedf1; border-radius: 6px; background: #fafbfc;
      font-size: 12px; color: #334155; cursor: pointer; transition: 0.15s;
    }
    .srv-check-item:hover { border-color: var(--primary); background: #fff; }
    .srv-hidden-flag { font-size: 10.5px; color: #dc2626; background: #fef2f2; border: 1px solid #fecaca; padding: 1px 5px; border-radius: 4px; }
    .srv-sub-line { font-size: 11px; color: #94a3b8; margin-top: 2px; word-break: break-all; }

    .btn-row-auto { display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap; }
    .deploy-btn { flex: 2; min-width: 200px; padding: 12px; font-size: 15px; }
    .run-now-btn { flex: 1; min-width: 160px; padding: 12px; font-size: 14px; background: #3b82f6; color: #fff; }
    .run-now-btn:hover { background: #2563eb; transform: translateY(-1px); }

    @media (max-width: 860px) {
      .three-cards-grid { grid-template-columns: 1fr; }
    }`,
  accounts: `    .action-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 20px; }
    .action-bar button { padding: 10px; font-size: 13px; }

    .zone-card { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 16px; background: #fff; overflow: hidden; }
    .zone-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; background: #fafbfc; cursor: pointer; user-select: none; transition: 0.2s; }
    .zone-header:hover { background: #f1f2f6; }
    .zone-title { font-size: 15px; font-weight: 600; color: #1e293b; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .zone-badge { font-size: 11px; background: #fff7ed; color: var(--primary); border: 1px solid #fed7aa; padding: 2px 8px; border-radius: 99px; font-weight: 500; }
    .zone-header-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
    .zone-arrow { color: #94a3b8; font-size: 12px; width: 16px; text-align: center; }
    .zone-body { display: none; padding: 16px 18px; border-top: 1px solid var(--border); background: #fff; }
    .zone-body.active { display: block; }

    .hidden-proj-wrapper { margin-top: 12px; border: 1px dashed #cbd5e1; border-radius: 8px; background: #f8fafc; overflow: hidden; }
    .hidden-proj-header { padding: 8px 12px; font-size: 12px; font-weight: 500; color: #64748b; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .hidden-proj-header:hover { background: #f1f5f9; color: #334155; }
    .hidden-proj-body { display: none; padding: 8px 10px; border-top: 1px dashed #cbd5e1; background: #fff; }
    .hidden-proj-body.active { display: block; }

    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; }
    .account-item:last-child { margin-bottom: 0; }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .account-header-left { flex: 1; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .account-header-left h3 { font-size: 15px; font-weight: 600; margin: 0; color: #1e293b; }
    .account-header-right { display: flex; gap: 4px; flex-shrink: 0; align-items: center; }

    .project-list { display: none; padding: 15px; border-top: 1px solid var(--border); }
    .project-list.active { display: block; }

    .project-detail { background: #fafbfc; border: 1px solid #eaedf1; padding: 10px 12px; margin: 6px 0; border-radius: 6px; font-size: 12px; display: flex; justify-content: space-between; align-items: center; }
    .project-detail:first-child { margin-top: 0; }
    .project-detail:last-child { margin-bottom: 0; }
    .project-detail-info { flex: 1; min-width: 0; color: #64748b; line-height: 1.5; }
    .project-detail-info b { color: #334155; font-size: 13px; }
    .project-detail-actions { display: flex; gap: 4px; flex-shrink: 0; margin-left: 10px; }

    .pgrp-card { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .pgrp-card:last-child { margin-bottom: 0; }
    .pgrp-header { display: flex; justify-content: space-between; align-items: center; padding: 11px 14px; background: #fafbfc; cursor: pointer; user-select: none; transition: 0.2s; }
    .pgrp-header:hover { background: #f1f2f6; }
    .pgrp-header-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
    .pgrp-name-text { font-size: 14px; font-weight: 600; color: #1e293b; }
    .pgrp-header-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .pgrp-body { display: none; padding: 12px 14px; border-top: 1px solid #e2e8f0; background: #fff; }
    .pgrp-body.active { display: block; }
    .pgrp-bound-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .bound-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 3px 8px; border-radius: 6px; background: #f8fafc; border: 1px solid #cbd5e1; color: #334155; }
    .bound-chip .unbind-x { color: #ef4444; cursor: pointer; font-weight: 700; padding: 0 2px; }
    .bound-chip .unbind-x:hover { color: #b91c1c; }

    .att-grp-block { border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fff; overflow: hidden; }
    .att-grp-header { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; background: #f1f5f9; cursor: pointer; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .att-grp-body { display: none; padding: 8px 10px; border-top: 1px solid #e2e8f0; background: #fafbfc; }
    .att-grp-body.active { display: block; }

    .tag-pill { display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 4px; background: #f1f5f9; color: #475569; margin-right: 4px; margin-top: 3px; }
    .tag-pill.worker { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .tag-pill.page { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }
    .tag-pill.grp { background: #f3e8ff; color: #6d28d9; border: 1px solid #ddd6fe; }
    .tag-pill.domain { background: #ecfdf5; color: #047857; border: 1px solid #d1fae5; }
    .tag-pill.cf-on { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
    .tag-pill.cf-off { background: #f1f5f9; color: #64748b; }

    .attach-box { background: #f8fafc; padding: 10px; border: 1px solid #e2e8f0; border-radius: 6px; max-height: 220px; overflow-y: auto; }
    .attach-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; }
    .attach-item { display: flex; align-items: center; font-size: 13px; color: #334155; cursor: pointer; padding: 4px 6px; border-radius: 4px; background: #fff; border: 1px solid #eaedf1; }
    .attach-item:hover { border-color: var(--primary); }

    .srv-bind-card { border: 1px solid #e2e8f0; border-radius: 8px; background: #fafbfc; overflow: hidden; margin-top: 8px; }
    .srv-bind-card.active { display: block; }
    .srv-bind-half { border-bottom: 1px dashed #cbd5e1; }
    .srv-bind-half:last-child { border-bottom: none; }
    .srv-bind-half-header { padding: 8px 12px; background: #f1f5f9; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .srv-bind-half-header:hover { background: #e2e8f0; }
    .srv-bind-half-body { display: none; padding: 10px; background: #fff; }
    .srv-bind-half-body.active { display: block; }

    .prefix-manage-row { display: flex; gap: 6px; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; padding: 8px 10px; border-radius: 8px; margin-bottom: 8px; }
    .prefix-manage-row input { flex: 1; padding: 7px 10px !important; font-size: 12px !important; background: #fff !important; }

    .auto-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; }
    .auto-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; }
    .auto-interval-box { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: #475569; margin: 0; white-space: nowrap; flex-shrink: 0; min-width: 195px; }
    .auto-interval-box input[type="number"] { width: 86px; padding: 7px 8px; font-size: 13px; background: #fff; }
    .auto-btn-group { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .btn-clear-plans { background: #d97706; color: #fff; padding: 7px 14px; font-size: 12.5px; }
    .btn-clear-plans:hover { background: #b45309; transform: translateY(-1px); }
    .btn-clear-plans.confirm-danger { background: #ef4444; color: #fff; }
    .btn-clear-plans.confirm-danger:hover { background: #dc2626; transform: translateY(-1px); }

    .form-group { margin-bottom: 12px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .add-btn { background: #e2e8f0; color: #475569; padding: 8px 12px; font-size: 13px; margin-top: 4px; }
    .add-btn:hover { background: #cbd5e1; }

    .id-desc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; }
    @media (max-width: 600px) { .id-desc-grid { grid-template-columns: 1fr; } }

    .sub-collapse { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .sub-collapse-header { background: #f8fafc; padding: 10px 14px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; color: #1e293b; user-select: none; }
    .sub-collapse-header:hover { background: #f1f5f9; }
    .sub-collapse-body { display: none; padding: 12px 14px; border-top: 1px solid #e2e8f0; background: #fafbfc; }
    .sub-collapse-body.active { display: block; }

    .two-col-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 600px) { .two-col-grid { grid-template-columns: 1fr; } }

    .sub-inner-box { border: 1px dashed #cbd5e1; border-radius: 8px; background: #fff; margin-top: 10px; overflow: hidden; }
    .sub-inner-header { padding: 8px 12px; background: #f1f5f9; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .sub-inner-body { display: none; padding: 10px 12px; border-top: 1px dashed #cbd5e1; }
    .sub-inner-body.active { display: block; }

    .list-item-card { display: flex; gap: 6px; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; padding: 7px 8px; border-radius: 6px; margin-bottom: 6px; flex-wrap: wrap; }
	
	/* 防止 flex / grid 子元素因内容过长撑破容器 */
	#zoneRecordSettingBody .auto-controls > * { max-width: 100%; min-width: 0; }
	#zoneRecordSettingBody .auto-interval-box input,
	#zoneRecordSettingBody .auto-interval-box select { max-width: 100%; box-sizing: border-box; }

	@media (max-width: 600px) {
	  #zoneRecordSettingBody .auto-row { flex-direction: column; align-items: stretch; padding: 10px 12px; gap: 10px; }
	  #zoneRecordSettingBody .auto-controls { flex-direction: column; align-items: stretch; gap: 10px; width: 100%; }
	  #zoneRecordSettingBody .auto-interval-box { display: flex; justify-content: space-between; align-items: center; width: 100%; min-width: 0 !important; white-space: normal; flex-shrink: 1; gap: 8px; }
	  #zoneRecordSettingBody .auto-interval-box > span { flex: 1; min-width: 0; line-height: 1.35; }
	  #zoneRecordSettingBody .auto-interval-box input[type="number"],
	  #zoneRecordSettingBody .auto-interval-box select { width: 104px !important; flex-shrink: 0; }
	  #zoneRecordSettingBody .auto-btn-group { width: 100%; }
	  #zoneRecordSettingBody .auto-btn-group button { width: 100%; }
	}`,
  records: `    .toolbar-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: nowrap; margin-bottom: 14px; width: 100%; }
    .filter-group { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; flex: 1 1 auto; min-width: 0; }
    .filter-group input#recSearchInput { flex: 1 1 200px; width: auto; min-width: 140px; max-width: 320px; padding: 7px 10px; font-size: 12.5px; background: #fff; height: 34px; box-sizing: border-box; }
    .filter-group select#recStatusFilter { width: 112px; min-width: 96px; flex-shrink: 0; padding: 7px 8px; font-size: 12.5px; background: #fff; height: 34px; box-sizing: border-box; }
    .filter-group button#btnRefreshRecords { height: 34px; padding: 0 12px; margin: 0; font-size: 12px; white-space: nowrap; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; }

    .page-size-bar { display: inline-flex; align-items: center; gap: 4px; flex-wrap: nowrap; background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; padding: 2px; height: 34px; box-sizing: border-box; flex-shrink: 0; margin: 0 4px; }
    .page-size-btn { height: 28px; line-height: 28px; padding: 0 8px; margin: 0; font-size: 11.5px; background: transparent; color: #475569; border: none; border-radius: 6px; white-space: nowrap; cursor: pointer; transition: 0.15s; box-shadow: none; }
    .page-size-btn:hover { background: #eef2ff; color: var(--primary); }
    .page-size-btn.active { background: var(--primary); color: #fff; font-weight: 600; }

    .export-group { display: inline-flex; align-items: center; gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
    .export-group button { height: 34px; padding: 0 11px; margin: 0; font-size: 12px; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; }

    @media (max-width: 1024px) {
      .toolbar-row { flex-wrap: wrap; gap: 8px; }

      /* 第 1 行：导出按钮 */
      .export-group { order: 1; width: 100%; margin-left: 0; justify-content: flex-end; }
      .export-group button { flex: 1; }

      /* 第 2 行：搜索栏 + 状态筛选 + 刷新 */
      .filter-group { order: 2; flex-wrap: nowrap; gap: 6px; width: 100%; flex: none; }
      .filter-group input#recSearchInput { flex: 1 1 auto; width: auto; min-width: 0; }
      .filter-group select#recStatusFilter { width: 96px; min-width: 88px; }
      .filter-group button#btnRefreshRecords { padding: 0 10px; }

      /* 第 3 行：每页显示条数按钮 */
      .page-size-bar { order: 3; width: 100%; display: flex; justify-content: space-between; overflow-x: visible; height: 34px; }
      .page-size-btn { flex: 1 1 0; min-width: 0; padding: 0 4px; font-size: 11.5px; text-align: center; }
    }

    .pagination-bar { display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap; margin-top: 16px; padding-top: 12px; border-top: 1px solid #f1f5f9; }
    .pagination-bar button { height: 30px; line-height: 1; padding: 0 11px; margin: 0; font-size: 12px; background: #fff; color: var(--text); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; transition: 0.15s; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; }
    .pagination-bar button:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); background: #fff7ed; }
    .pagination-bar button:disabled { opacity: 0.42; cursor: not-allowed; }
    .pagination-info { font-size: 12px; color: #64748b; padding: 0 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }

    .record-list { display: flex; flex-direction: column; gap: 8px; }
    .record-item { border: 1px solid var(--border); border-radius: 10px; background: #fff; overflow: hidden; transition: border-color 0.2s, box-shadow 0.2s; }
    .record-item:hover { border-color: #cbd5e1; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04); }

    /* 标签式收起条 */
    .record-tag-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; background: #fafbfc; cursor: pointer; user-select: none; transition: background 0.15s; }
    .record-tag-bar:hover { background: #f1f5f9; }
    .record-tag-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1; min-width: 0; }
    .record-tag-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

    .rec-pill { display: inline-flex; align-items: center; font-size: 12px; line-height: 1.3; padding: 3px 8px; border-radius: 999px; background: #f1f5f9; color: #334155; border: 1px solid #e2e8f0; white-space: nowrap; }
    .rec-pill.seq { background: #eef2ff; color: #3730a3; border-color: #c7d2fe; font-weight: 600; font-variant-numeric: tabular-nums; }
    .rec-pill.time { background: #f8fafc; color: #475569; font-variant-numeric: tabular-nums; }
    .rec-pill.proj { background: #fff7ed; color: #c2410c; border-color: #fed7aa; font-weight: 600; }
    .rec-pill.srv { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
    .rec-pill.mode { background: #f3e8ff; color: #6d28d9; border-color: #ddd6fe; }
    .rec-pill.dom { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
    .rec-pill.st-ok { background: #ecfdf5; color: #047857; border-color: #a7f3d0; font-weight: 600; }
    .rec-pill.st-err { background: #fef2f2; color: #b91c1c; border-color: #fecaca; font-weight: 600; }
    .rec-pill.st-run { background: #fffbeb; color: #b45309; border-color: #fde68a; font-weight: 600; }
    .rec-arrow { color: #94a3b8; font-size: 12px; width: 14px; text-align: center; }

    /* 展开后的卡片式详情 */
    .record-card-detail { display: none; padding: 14px 16px; border-top: 1px solid var(--border); background: #fff; }
    .record-card-detail.active { display: block; }
    .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    .detail-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; }
    .detail-box.wide { grid-column: 1 / -1; }
    .detail-label { font-size: 11px; color: #64748b; margin-bottom: 3px; word-break: break-all; }
    .detail-val { font-size: 12.5px; color: #1e293b; word-break: break-all; line-height: 1.5; white-space: pre-wrap; }
    .detail-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
    .detail-actions button { padding: 6px 12px; font-size: 12px; }`,
};

export default {
  async fetch(request) {
    const page = new URL(request.url).searchParams.get("p") || "projects";
    const extra = Object.prototype.hasOwnProperty.call(PAGE_CSS, page) ? PAGE_CSS[page] : PAGE_CSS.projects;
    const body = GLOBAL_STYLE + "\n" + extra + "\n  ";
    return new Response(body, {
      headers: {
        "Content-Type": "text/css; charset=UTF-8",
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*"
      }
    });
  }
};
