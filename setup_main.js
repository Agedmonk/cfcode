const CURRENT_VERSION = "1.7.202612181646"; // 当前版本号，置于顶部方便随时修改

// ==================== 静态资源源地址（请自行修改） ====================
// 三个 Worker 部署在同一主域的不同子域，页面引用均为同源，不存在跨域问题。
// CSS 程序地址（子域 A，例如 https://css.example.com/style.css）
const CSS_SOURCE_URL = "https://assets.qingyuan.city/style.css";
// JavaScript 程序地址（子域 B，例如 https://js.example.com/app.js）
const JS_SOURCE_URL = "https://assets.qingyuan.city/app.js";
// ================================================================

// 按页面拼接带页面参数的静态资源地址
function getCssUrl(pageKey) { return `${CSS_SOURCE_URL}?p=${pageKey}`; }
function getJsUrl(pageKey) { return `${JS_SOURCE_URL}?p=${pageKey}`; }


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const PASSWORD = ''; // 输入自定义密码

    // ==================== 登录鉴权拦截 ====================
    const expectedPassword = env.PASSWORD || PASSWORD; // 从 CF 环境变量读取密码或使用自定义密码
    if (expectedPassword) {
      const cookies = request.headers.get("Cookie") || "";
      const authHeader = request.headers.get("Authorization") || "";
      const queryPwd = url.searchParams.get("pwd");

      const isAuthed =
        cookies.includes(`cf_auth=${expectedPassword}`) ||
        authHeader === `Bearer ${expectedPassword}` ||
        queryPwd === expectedPassword;

      if (path === "/login" && request.method === "POST") {
        const formData = await request.formData().catch(() => new FormData());
        const pass = formData.get("password");
        if (pass === expectedPassword) {
          return new Response("登录成功", {
            status: 302,
            headers: {
              "Location": "/",
              "Set-Cookie": `cf_auth=${expectedPassword}; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax`
            }
          });
        }
        return new Response(getLoginPage("密码错误，请重试"), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      if (path === "/logout") {
        return new Response("已退出", {
          status: 302,
          headers: {
            "Location": "/",
            "Set-Cookie": `cf_auth=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax`
          }
        });
      }

      if (!isAuthed) {
        if (path.startsWith("/api/")) {
          return new Response(JSON.stringify({ success: false, error: "未授权，请提供正确的密码或登录" }), {
            status: 401, headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(getLoginPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }
    }
    // ======================================================

    if (path === "/api/deploy") {
      if (request.method === "POST") return handleUnifiedDeploy(request, env);
      if (request.method === "GET") return handleGetDeploy(url, env);
    }
    if (path === "/api/deploy-worker" && request.method === "POST") return handleDeployWorker(request, env);
    if (path === "/api/deploy-pages" && request.method === "POST") return handleDeployPages(request, env);
    if (path === "/api/config" && request.method === "POST") return handleSaveConfig(request, env);

    // 自动部署设置与规则 API
    if (path === "/api/automatic") {
      if (request.method === "GET") return handleGetAutoDeploy(env);
      if (request.method === "POST") return handleSaveAutoDeployRules(request, env);
      if (request.method === "DELETE") return handleClearAutoDeployRules(env);
    }
    if (path === "/api/automatic/settings" && request.method === "POST") {
      return handleSaveAutoDeploySettings(request, env);
    }
    if (path === "/api/automatic/run" && request.method === "POST") {
      return handleManualTriggerAutoDeploy(env);
    }

    if (path === "/api/records") {
      if (request.method === "GET") return handleGetRecords(env);
      if (request.method === "DELETE") return handleClearRecords(env);
    }

    if (path === "/api/usage" && request.method === "GET") return handleGetUsage(url, env);

    if (path === "/api/system") {
      if (request.method === "GET") return handleGetAccounts(env);
      if (request.method === "POST") return handlePostAccount(request, env);
      if (request.method === "DELETE") return handleDeleteAccount(url, env);
    }
    if (path === "/api/system/reorder" && request.method === "POST") {
      try {
        const body = await request.json();
        await saveAccountsList(env, body.accounts);
        return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ success: false }), { status: 500 });
      }
    }
    if (path === "/api/projects" && request.method === "POST") {
      return handleSaveGlobalProjects(request, env);
    }

    if (path === "/api/system/backup") {
      if (request.method === "GET") return handleListBackups(env);
      if (request.method === "POST") return handleCreateBackup(env);
    }
    if (path === "/api/system/restore" && request.method === "POST") return handleRestoreBackup(request, env);
    if (path === "/api/system/export" && request.method === "GET") return handleExportAll(env);
    if (path === "/api/system/import" && request.method === "POST") return handleImportAll(request, env);

    // 页面路由
    if (path === "/" || path === "/index.html" || path === "/projects") {
      return new Response(getProjectDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/servers") {
      return new Response(getDashboardPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/automatic") {
      return new Response(getAutoDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/manual") {
      return new Response(getSingleDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/system") {
      return new Response(getAccountsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/records") {
      return new Response(getRecordsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }

    return new Response(getProjectDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAutoDeployCheck(env, false));
  }
};

// ==================== 常量 ====================
const DEFAULT_WORKER_CODE_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/_worker.js";
const DEFAULT_PAGES_ZIP_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/worker.zip";
const ACCOUNTS_KEY = "accounts";
const DEPLOY_RECORDS_KEY = "deploy_records";
const AUTO_DEPLOY_KEY = "auto_deploy_config";
const DEFAULT_MAX_DEPLOY_RECORDS = 200;

// ==================== 自动运行 Cron 表达式转换与 Cloudflare 写入 ====================
function normalizeWorkerCronConfig(cronCfg) {
  if (!cronCfg || typeof cronCfg !== "object") {
    return { enabled: false, value: "", unit: "minute" };
  }
  const allowedUnits = ["minute", "hour", "day", "week", "month", "year"];
  const unit = allowedUnits.includes(cronCfg.unit) ? cronCfg.unit : "minute";
  const rawVal = String(cronCfg.value ?? "").trim();
  return {
    enabled: cronCfg.enabled === true,
    value: rawVal,
    unit
  };
}

function buildCloudflareCronExpression(cronCfg) {
  const cfg = normalizeWorkerCronConfig(cronCfg);
  if (!cfg.enabled || !cfg.value) return "";
  const num = parseInt(cfg.value, 10);
  if (isNaN(num) || num <= 0) return "";

  switch (cfg.unit) {
    case "minute": {
      if (num >= 60) {
        const hrs = Math.max(1, Math.min(23, Math.floor(num / 60)));
        return `0 */${hrs} * * *`;
      }
      return `*/${num} * * * *`;
    }
    case "hour": {
      const hrs = Math.min(23, num);
      return `0 */${hrs} * * *`;
    }
    case "day": {
      const days = Math.min(31, num);
      return days === 1 ? "0 0 * * *" : `0 0 */${days} * *`;
    }
    case "week": {
      if (num === 1) return "0 0 * * 1";
      const approxDays = Math.min(28, num * 7);
      return `0 0 */${approxDays} * *`;
    }
    case "month": {
      const months = Math.min(12, num);
      return months === 1 ? "0 0 1 * *" : `0 0 1 */${months} *`;
    }
    case "year": {
      return "0 0 1 1 *";
    }
    default:
      return "";
  }
}

async function applyWorkerCronTrigger(accountId, headers, workerName, cronCfg, log) {
  const cfg = normalizeWorkerCronConfig(cronCfg);
  if (!cfg.enabled || !cfg.value) return;
  const cronExpr = buildCloudflareCronExpression(cfg);
  if (!cronExpr) {
    log(`[警告] 自动运行频率参数无效 (${cfg.value} ${cfg.unit})，跳过写入 Cron 触发器`);
    return;
  }

  const unitLabelMap = { minute: "分钟", hour: "小时", day: "天", week: "周", month: "月", year: "年" };
  log(`[自动运行] 正在为 Worker [${workerName}] 写入 Cron 触发器: 每 ${cfg.value} ${unitLabelMap[cfg.unit] || cfg.unit} (${cronExpr})...`);

  try {
    let existingCrons = [];
    const getRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/schedules`,
      { headers },
      15000
    );
    if (getRes.ok) {
      const getData = await getRes.json();
      if (getData.success && Array.isArray(getData.result?.schedules)) {
        existingCrons = getData.result.schedules.map(s => s.cron).filter(Boolean);
      }
    }

    const merged = Array.from(new Set([...existingCrons, cronExpr]));
    const putPayload = merged.map(c => ({ cron: c }));
    const putRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/schedules`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify(putPayload)
      },
      15000
    );
    const putData = await putRes.json();
    if (putData.success) {
      log(`[成功] Worker 自动运行 Cron 触发器已写入: ${merged.join(", ")}`);
    } else {
      log(`[警告] 写入 Worker Cron 触发器失败: ${JSON.stringify(putData.errors)}`);
    }
  } catch (err) {
    log(`[警告] 写入 Worker Cron 触发器异常: ${err.message}`);
  }
}

// ==================== 工具函数 ====================
function formatBeijingTime(date = new Date()) {
  const d = new Date(date.getTime() + 8 * 3600000);
  const pad = n => n.toString().padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function base64ToArrayBuffer(base64) {
  const clean = String(base64 || "").replace(/^data:.*;base64,/, "").replace(/\s+/g, "");
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function normalizePrefixSlash(prefix) {
  const s = String(prefix || "").trim();
  if (!s) return "";
  return s.endsWith("/") ? s : `${s}/`;
}

function normalizeKvConfigs(kvs = [], kvName = "", kvAction = "keep", kvBinding = "") {
  const list = [];
  if (Array.isArray(kvs)) {
    kvs.forEach(item => {
      if (!item || typeof item !== "object") return;
      const name = String(item.name || item.kvName || item.repo || "").trim();
      const binding = String(item.binding || item.kvBinding || item.var || "").trim();
      const action = item.action === "clear" ? "clear" : "keep";
      if (name || binding) {
        list.push({ binding, name, action });
      }
    });
  }
  if (list.length === 0 && (String(kvName || "").trim() || String(kvBinding || "").trim())) {
    list.push({
      binding: String(kvBinding || "").trim(),
      name: String(kvName || "").trim(),
      action: kvAction === "clear" ? "clear" : "keep"
    });
  }
  return list;
}

function normalizeProjectGroups(groups = []) {
  if (!Array.isArray(groups)) return [];
  return groups
    .filter(g => g && typeof g === "object")
    .map((g, idx) => ({
      id: String(g.id || `grp_${Date.now()}_${idx}`),
      name: String(g.name || `分组 ${idx + 1}`).trim(),
      workerIds: Array.from(new Set(Array.isArray(g.workerIds) ? g.workerIds.filter(Boolean) : [])),
      pageIds: Array.from(new Set(Array.isArray(g.pageIds) ? g.pageIds.filter(Boolean) : []))
    }));
}

function normalizeCustomDomainsList(rawDomains) {
  if (!Array.isArray(rawDomains)) return [];
  return rawDomains.map((item, idx) => {
    if (typeof item === "string") {
      const domain = item.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
      return { id: `dom_${idx}`, domain, show: true };
    }
    if (!item || typeof item !== "object") return null;
    const domain = String(item.domain || item.name || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
    return {
      id: String(item.id || `dom_${idx}_${Math.random().toString(36).slice(2, 6)}`),
      domain,
      show: item.show === true
    };
  }).filter(d => d && d.domain);
}

function normalizeApiTokensList(rawTokens, fallbackToken = "") {
  if (Array.isArray(rawTokens) && rawTokens.length > 0) {
    const list = rawTokens.map((item, idx) => {
      if (typeof item === "string") {
        return { id: `tok_${idx}`, name: `Token ${idx + 1}`, value: item.trim(), active: idx === 0 };
      }
      if (!item || typeof item !== "object") return null;
      return {
        id: String(item.id || `tok_${idx}_${Math.random().toString(36).slice(2, 6)}`),
        name: String(item.name || `Token ${idx + 1}`).trim(),
        value: String(item.value || item.token || "").trim(),
        active: item.active === true
      };
    }).filter(t => t && (t.name || t.value));
    if (list.length > 0 && !list.some(t => t.active)) list[0].active = true;
    return list;
  }
  if (String(fallbackToken || "").trim()) {
    return [{ id: "tok_default", name: "默认 Token", value: String(fallbackToken).trim(), active: true }];
  }
  return [];
}

function getActiveApiToken(acc) {
  if (!acc) return "";
  const list = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  const active = list.find(t => t.active) || list[0];
  return active ? active.value : (acc.token || "");
}

function buildFullCustomDomains(subdomain, selectedDomains) {
  const sub = String(subdomain || "").trim().replace(/^\.+|\.+$/g, "").toLowerCase();
  if (!sub) return [];
  const list = Array.isArray(selectedDomains) ? selectedDomains : [];
  const result = [];
  list.forEach(d => {
    const cleanRoot = String(typeof d === "string" ? d : (d?.domain || "")).trim().replace(/^https?:\/\//i, "").replace(/^\.+|\.+$/g, "").toLowerCase();
    if (!cleanRoot) return;
    const full = cleanRoot.startsWith(sub + ".") ? cleanRoot : `${sub}.${cleanRoot}`;
    if (!result.includes(full)) result.push(full);
  });
  return result;
}

async function fetchWithTimeout(url, options = {}, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ==================== 自动部署配置存储与源码指纹侦测 ====================
async function getAutoDeployData(env) {
  try {
    const raw = await env.KV.get(AUTO_DEPLOY_KEY);
    if (!raw) {
      return {
        enabled: false,
        intervalMinutes: 30,
        lastCheckAt: 0,
        lastCheckTimeStr: "",
        tasks: [],
        hashes: {}
      };
    }
    const parsed = JSON.parse(raw);
    const interval = Math.max(1, parseInt(parsed.intervalMinutes, 10) || 30);
    return {
      enabled: parsed.enabled === true,
      intervalMinutes: interval,
      lastCheckAt: Number(parsed.lastCheckAt) || 0,
      lastCheckTimeStr: String(parsed.lastCheckTimeStr || ""),
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      hashes: (parsed.hashes && typeof parsed.hashes === "object") ? parsed.hashes : {}
    };
  } catch {
    return {
      enabled: false,
      intervalMinutes: 30,
      lastCheckAt: 0,
      lastCheckTimeStr: "",
      tasks: [],
      hashes: {}
    };
  }
}

async function saveAutoDeployData(env, autoData) {
  await env.KV.put(AUTO_DEPLOY_KEY, JSON.stringify(autoData));
}

async function computeSourceFingerprint(type, resolvedUrl) {
  const t = String(type || "").toLowerCase();
  if (t === "worker") {
    const res = await fetchWithTimeout(resolvedUrl, {}, 15000);
    if (!res.ok) throw new Error(`拉取 Worker 源码失败: HTTP ${res.status}`);
    const text = await res.text();
    if (!text || !text.trim()) throw new Error("拉取到的 Worker 源码为空");
    const normalized = text.replace(/\r\n/g, "\n");
    const bytes = new TextEncoder().encode(normalized);
    return await sha256Hex(bytes);
  } else {
    const res = await fetchWithTimeout(resolvedUrl, {}, 30000);
    if (!res.ok) throw new Error(`下载 Pages ZIP 失败: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw new Error("下载到的 Pages ZIP 为空");
    const files = await extractZip(buf);
    files.sort((a, b) => a.path.localeCompare(b.path));
    const manifestLines = [];
    for (const f of files) {
      const fHash = await sha256Hex(f.data);
      manifestLines.push(`${f.path}:${f.data.length}:${fHash}`);
    }
    const manifestBytes = new TextEncoder().encode(manifestLines.join("\n"));
    return await sha256Hex(manifestBytes);
  }
}

async function handleGetAutoDeploy(env) {
  const autoData = await getAutoDeployData(env);
  return new Response(JSON.stringify({ success: true, ...autoData }), {
    headers: { "Content-Type": "application/json" }
  });
}

async function handleSaveAutoDeploySettings(request, env) {
  try {
    const body = await request.json();
    const autoData = await getAutoDeployData(env);
    if (typeof body.enabled === "boolean") autoData.enabled = body.enabled;
    if (body.intervalMinutes !== undefined) {
      const mins = parseInt(body.intervalMinutes, 10);
      autoData.intervalMinutes = isNaN(mins) || mins < 1 ? 30 : mins;
    }
    await saveAutoDeployData(env, autoData);
    return new Response(JSON.stringify({
      success: true,
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleSaveAutoDeployRules(request, env) {
  try {
    const body = await request.json();
    const rawTasks = Array.isArray(body.tasks) ? body.tasks : [];
    const autoData = await getAutoDeployData(env);
    const stored = await getStoredData(env);
    const prefix = stored.defaultPrefix || "";

    const cleanedTasks = rawTasks.map(t => ({
      type: String(t.type || "worker").toLowerCase() === "page" ? "page" : "worker",
      projId: String(t.projId || "").trim(),
      projName: String(t.projName || "").trim(),
      kvs: normalizeKvConfigs(t.kvs, t.kvName, t.kvAction, t.kvBinding),
      envs: Array.isArray(t.envs) ? t.envs.filter(e => e && e.name) : [],
      subdomain: String(t.subdomain || "").trim(),
      codeUrl: String(t.codeUrl || "").trim(),
      accountIdentifiers: Array.from(new Set(Array.isArray(t.accountIdentifiers) ? t.accountIdentifiers.filter(Boolean) : []))
    })).filter(t => t.projId && t.accountIdentifiers.length > 0);

    // 为新加入的任务初始化当前源码指纹作为基线，避免首次保存后立即误判为变更
    const nextHashes = { ...(autoData.hashes || {}) };
    const initLogs = [];
    for (const task of cleanedTasks) {
      const projList = task.type === "worker" ? stored.workerProjects : stored.pageProjects;
      const latestProj = projList.find(p => p.id === task.projId) || {};
      const rawSrc = task.codeUrl || latestProj.codeUrl || (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL);
      const resolvedUrl = processSourceUrl(rawSrc === "default" ? (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL) : rawSrc, prefix);
      const fpKey = `${task.type}:${task.projId}:${resolvedUrl}`;
      if (!nextHashes[fpKey]) {
        try {
          const fp = await computeSourceFingerprint(task.type, resolvedUrl);
          nextHashes[fpKey] = fp;
          initLogs.push(`[基线已记录] ${task.projName} (${resolvedUrl}) -> ${fp.slice(0, 12)}...`);
        } catch (err) {
          initLogs.push(`[警告] ${task.projName} 初次获取指纹失败，将在下次侦测时重试: ${err.message}`);
        }
      } else {
        initLogs.push(`[已存在基线] ${task.projName} -> ${nextHashes[fpKey].slice(0, 12)}...`);
      }
    }

    autoData.tasks = cleanedTasks;
    autoData.hashes = nextHashes;
    await saveAutoDeployData(env, autoData);

    return new Response(JSON.stringify({
      success: true,
      tasks: cleanedTasks,
      logs: initLogs,
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleClearAutoDeployRules(env) {
  try {
    const autoData = await getAutoDeployData(env);
    autoData.tasks = [];
    await saveAutoDeployData(env, autoData);
    return new Response(JSON.stringify({
      success: true,
      tasks: [],
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}

async function handleManualTriggerAutoDeploy(env) {
  const result = await runAutoDeployCheck(env, true);
  return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
}

async function runAutoDeployCheck(env, forceRun = false) {
  const logs = [];
  const log = (msg) => logs.push(msg);

  try {
    const autoData = await getAutoDeployData(env);
    if (!forceRun && !autoData.enabled) {
      return { success: true, skipped: true, reason: "全局自动部署开关已关闭", logs: ["[跳过] 全局自动部署开关已关闭"] };
    }

    const now = Date.now();
    const intervalMs = Math.max(1, autoData.intervalMinutes || 30) * 60 * 1000;
    // 预留 15 秒误差，兼容 Cloudflare Cron 触发的微小秒级抖动
    if (!forceRun && autoData.lastCheckAt > 0 && (now - autoData.lastCheckAt) < (intervalMs - 15000)) {
      return { success: true, skipped: true, reason: "未到设定侦测间隔", logs: ["[跳过] 未到设定侦测间隔"] };
    }

    autoData.lastCheckAt = now;
    autoData.lastCheckTimeStr = formatBeijingTime(new Date(now));

    if (!autoData.tasks || autoData.tasks.length === 0) {
      await saveAutoDeployData(env, autoData);
      return { success: true, skipped: false, deployedCount: 0, logs: ["[提示] 未配置任何自动部署项目"] };
    }

    const stored = await getStoredData(env);
    const prefix = stored.defaultPrefix || "";
    const fpCache = new Map();
    let deployedCount = 0;

    log(`[自动部署侦测] 时间: ${autoData.lastCheckTimeStr} | 任务数: ${autoData.tasks.length}`);

    for (const task of autoData.tasks) {
      const projList = task.type === "worker" ? stored.workerProjects : stored.pageProjects;
      const latestProj = projList.find(p => p.id === task.projId);
      const projName = task.projName || (latestProj ? latestProj.name : "");
      if (!projName) {
        log(`[跳过] 未找到项目 (${task.projId})`);
        continue;
      }

      const rawCodeUrl = (task.codeUrl && task.codeUrl.trim())
        ? task.codeUrl.trim()
        : (latestProj && latestProj.codeUrl ? latestProj.codeUrl.trim() : "default");

      const effectiveSource = rawCodeUrl === "default"
        ? (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL)
        : processSourceUrl(rawCodeUrl, prefix);

      const fpKey = `${task.type}:${task.projId}:${effectiveSource}`;
      let currentFp = "";
      try {
        if (fpCache.has(fpKey)) {
          currentFp = fpCache.get(fpKey);
        } else {
          currentFp = await computeSourceFingerprint(task.type, effectiveSource);
          fpCache.set(fpKey, currentFp);
        }
      } catch (err) {
        log(`[错误] 项目 [${projName}] 侦测源码失败 (${effectiveSource}): ${err.message}`);
        continue;
      }

      const prevFp = autoData.hashes[fpKey] || "";
      if (!prevFp) {
        autoData.hashes[fpKey] = currentFp;
        log(`[基线] 项目 [${projName}] 初次记录指纹: ${currentFp.slice(0, 12)}...`);
        continue;
      }

      if (prevFp === currentFp) {
        log(`[无变更] 项目 [${projName}] 源码未更新 (${currentFp.slice(0, 12)}...)`);
        continue;
      }

      log(`[发现更新] 项目 [${projName}] 源码已变化 (${prevFp.slice(0, 8)} -> ${currentFp.slice(0, 8)})，开始自动部署到 ${task.accountIdentifiers.length} 台服务器...`);

      const kvs = (task.kvs && task.kvs.length > 0)
        ? task.kvs
        : (latestProj ? normalizeKvConfigs(latestProj.kvs, latestProj.kvName, latestProj.kvAction, latestProj.kvBinding) : []);
      const firstKv = kvs[0] || { binding: "", name: "", action: "keep" };
      const envs = (task.envs && task.envs.length > 0)
        ? task.envs
        : (latestProj && Array.isArray(latestProj.envs) ? latestProj.envs : []);
      const subdomain = task.subdomain !== undefined && task.subdomain !== ""
        ? task.subdomain
        : (latestProj ? (latestProj.subdomain || "") : "");
      const cronTrigger = task.type === "worker"
        ? normalizeWorkerCronConfig(task.cronTrigger || (latestProj ? latestProj.cronTrigger : null))
        : null;

      let allTargetsOk = true;
      for (const accIden of task.accountIdentifiers) {
        const acc = stored.accounts.find(a => a.identifier === accIden || a.accountId === accIden);
        if (!acc) {
          log(`  - [跳过] 未找到目标服务器: ${accIden}`);
          allTargetsOk = false;
          continue;
        }

        const startTime = Date.now();
        const activeToken = getActiveApiToken(acc);
        const visibleDomSet = new Set((acc.customDomains || []).filter(d => d && d.show && d.domain).map(d => d.domain.trim().toLowerCase()));
        const selectedDoms = Array.isArray(acc.selectedDomains) && acc.selectedDomains.length > 0
          ? acc.selectedDomains.filter(d => visibleDomSet.has(String(d).trim().toLowerCase()))
          : Array.from(visibleDomSet);
        const fullDomains = buildFullCustomDomains(subdomain, selectedDoms);
        const accCfEnabled = acc.cfDomain === true;
        const serverDisplay = `${acc.identifier}${acc.description ? ' - ' + acc.description : ''} (${acc.accountId})`;

        const result = await deployByType(
          task.type,
          acc.accountId,
          activeToken,
          firstKv.name,
          projName,
          effectiveSource,
          firstKv.action,
          envs,
          firstKv.binding,
          fullDomains,
          accCfEnabled,
          kvs,
          cronTrigger
        );

        const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";
        await appendDeployRecord(env, {
          time: formatBeijingTime(),
          status: result.success ? "成功" : "失败",
          server: serverDisplay,
          method: task.type === "worker" ? "Worker" : "Pages",
          projectName: projName,
          kvItems: result.kvItems || [],
          envItems: result.envItems || [],
          subdomain: subdomain || "",
          customDomains: boundDomainsStr,
          cfDomain: result.cfDomain || "",
          sourceUrl: result.resolvedSourceUrl || effectiveSource,
          triggerSource: "自动部署",
          duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
          logs: result.logs || []
        });

        if (result.success) {
          deployedCount++;
          log(`  - [成功] ${projName} -> ${acc.identifier}`);
        } else {
          allTargetsOk = false;
          log(`  - [失败] ${projName} -> ${acc.identifier}: ${result.error || "未知错误"}`);
        }
      }

      // 全部目标服务器部署成功后更新指纹，若某台失败则保留旧指纹以便下次继续补发
      if (allTargetsOk) {
        autoData.hashes[fpKey] = currentFp;
      }
    }

    await saveAutoDeployData(env, autoData);
    log(`[侦测结束] 本轮共完成 ${deployedCount} 项自动部署`);
    return { success: true, skipped: false, deployedCount, logs };
  } catch (err) {
    log(`[异常] 自动部署侦测异常: ${err.message}`);
    return { success: false, error: err.message, logs };
  }
}
// ==================== 查询用量函数 ====================
async function fetchAccountCfUsage(accountId, apiToken) {
  const limit = 100000;
  if (!accountId || !apiToken) {
    return { workerCount: 0, pagesCount: 0, totalCount: 0, limit, percentage: "0.00" };
  }

  const now = new Date();
  const sinceIso = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const untilIso = now.toISOString();
  const gqlHeaders = {
    "Authorization": `Bearer ${apiToken}`,
    "Content-Type": "application/json"
  };

  let workerCount = 0;
  let pagesCount = 0;

  try {
    const workerQuery = {
      query: `query GetWorkerUsage($accountTag: String!, $since: Time!, $until: Time!) {
        viewer {
          accounts(filter: { accountTag: $accountTag }) {
            workersInvocationsAdaptive(
              limit: 1000
              filter: { datetime_geq: $since, datetime_leq: $until }
            ) {
              sum { requests }
            }
          }
        }
      }`,
      variables: { accountTag: accountId, since: sinceIso, until: untilIso }
    };
    const wRes = await fetchWithTimeout("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: gqlHeaders,
      body: JSON.stringify(workerQuery)
    }, 12000);
    if (wRes.ok) {
      const wData = await wRes.json();
      const rows = wData?.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive || [];
      workerCount = rows.reduce((acc, r) => acc + (Number(r?.sum?.requests) || 0), 0);
    }
  } catch {}

  try {
    const pagesQuery = {
      query: `query GetPagesUsage($accountTag: String!, $since: Time!, $until: Time!) {
        viewer {
          accounts(filter: { accountTag: $accountTag }) {
            pagesFunctionsInvocationsAdaptive(
              limit: 1000
              filter: { datetime_geq: $since, datetime_leq: $until }
            ) {
              sum { requests }
            }
          }
        }
      }`,
      variables: { accountTag: accountId, since: sinceIso, until: untilIso }
    };
    const pRes = await fetchWithTimeout("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: gqlHeaders,
      body: JSON.stringify(pagesQuery)
    }, 12000);
    if (pRes.ok) {
      const pData = await pRes.json();
      const rows = pData?.data?.viewer?.accounts?.[0]?.pagesFunctionsInvocationsAdaptive || [];
      pagesCount = rows.reduce((acc, r) => acc + (Number(r?.sum?.requests) || 0), 0);
    }
  } catch {}

  const totalCount = workerCount + pagesCount;
  const pctNum = Math.min(100, (totalCount / limit) * 100);
  return {
    workerCount,
    pagesCount,
    totalCount,
    limit,
    percentage: pctNum.toFixed(2)
  };
}

async function handleGetUsage(url, env) {
  const identifier = (url.searchParams.get("identifier") || "").trim();
  const accountIdParam = (url.searchParams.get("accountId") || "").trim();
  const data = await getStoredData(env);

  let acc = null;
  if (identifier) {
    acc = data.accounts.find(a => a.identifier === identifier) || null;
  }
  if (!acc && accountIdParam) {
    acc = data.accounts.find(a => a.accountId === accountIdParam) || null;
  }

  const targetAccId = acc ? acc.accountId : accountIdParam;
  const targetToken = acc ? getActiveApiToken(acc) : "";

  if (!targetAccId || !targetToken) {
    return new Response(JSON.stringify({
      success: false,
      error: "未找到对应账户或未配置有效 API Token"
    }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const usage = await fetchAccountCfUsage(targetAccId, targetToken);
  return new Response(JSON.stringify({ success: true, usage }), {
    headers: { "Content-Type": "application/json" }
  });
}

// ==================== 部署记录存储函数 ====================
async function getDeployRecords(env) {
  try {
    const raw = await env.KV.get(DEPLOY_RECORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendDeployRecord(env, record) {
  try {
    const [records, storedData] = await Promise.all([
      getDeployRecords(env),
      getStoredData(env)
    ]);
    const maxLimit = Number.isInteger(storedData.maxDeployRecords)
      ? storedData.maxDeployRecords
      : DEFAULT_MAX_DEPLOY_RECORDS;

    const kvItems = Array.isArray(record.kvItems) ? record.kvItems : [];
    const envItems = Array.isArray(record.envItems) ? record.envItems : [];

    const entry = {
      id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: record.time || formatBeijingTime(),
      status: record.status || "成功",
      server: record.server || "",
      method: record.method || "Worker",
      projectName: record.projectName || "",
      kvItems,
      envItems,
      kvVar: record.kvVar || kvItems.map(k => k.name).join(", "),
      kvRepo: record.kvRepo || kvItems.map(k => `${k.repo}${k.action ? ` (${k.action})` : ''}`).join(", "),
      envVars: record.envVars || envItems.map(e => e.name).join(", "),
      envValues: record.envValues || envItems.map(e => e.value ?? "").join(", "),
      subdomain: record.subdomain || "",
      customDomains: record.customDomains || "",
      cfDomain: record.cfDomain || "",
      sourceUrl: record.sourceUrl || "",
      triggerSource: record.triggerSource || "单独部署",
      duration: record.duration || "",
      logs: Array.isArray(record.logs) ? record.logs.slice(-120) : []
    };
    records.unshift(entry);
    if (maxLimit > 0 && records.length > maxLimit) {
      records.length = maxLimit;
    }
    await env.KV.put(DEPLOY_RECORDS_KEY, JSON.stringify(records));
  } catch (e) {
    console.error("保存部署记录失败:", e);
  }
}

async function handleGetRecords(env) {
  const [records, storedData] = await Promise.all([
    getDeployRecords(env),
    getStoredData(env)
  ]);
  return new Response(JSON.stringify({
    success: true,
    records,
    defaultRecordPageSize: storedData.defaultRecordPageSize || 20,
    maxDeployRecords: Number.isInteger(storedData.maxDeployRecords) ? storedData.maxDeployRecords : DEFAULT_MAX_DEPLOY_RECORDS
  }), { headers: { "Content-Type": "application/json" } });
}

async function handleClearRecords(env) {
  try {
    await env.KV.put(DEPLOY_RECORDS_KEY, JSON.stringify([]));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function fetchAllKvNamespacesMap(accountId, headers) {
  const map = new Map();
  let page = 1;
  while (page <= 10) {
    try {
      const res = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
        { headers },
        12000
      );
      if (!res.ok) break;
      const kvList = await res.json();
      if (!kvList.success) break;
      const list = kvList.result || [];
      list.forEach(item => {
        if (item && item.id) map.set(item.id, item.title || item.id);
      });
      const totalPages = kvList.result_info?.total_pages || 1;
      if (page >= totalPages || list.length < 100) break;
      page++;
    } catch {
      break;
    }
  }
  return map;
}

async function findKvNamespaceByTitle(accountId, headers, targetTitle) {
  const normalizedTarget = targetTitle.trim().toLowerCase();
  let page = 1;
  while (page <= 10) {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
      { headers },
      15000
    );
    const kvList = await res.json();
    if (!kvList.success) throw new Error(`查询 KV 失败: ${JSON.stringify(kvList.errors)}`);
    const list = kvList.result || [];
    const found = list.find(i => (i.title || "").trim().toLowerCase() === normalizedTarget);
    if (found) return found;
    const totalPages = kvList.result_info?.total_pages || 1;
    if (page >= totalPages || list.length < 100) break;
    page++;
  }
  return null;
}

async function resolveKvNamespaceId(accountId, headers, targetKvName, kvAction, log) {
  let existing = await findKvNamespaceByTitle(accountId, headers, targetKvName);
  if (existing) {
    if (kvAction === 'keep') {
      log(`[提示] 找到已存在同名 KV [${existing.title}]，执行保留策略...`);
      return existing.id;
    } else {
      log(`[提示] 找到已存在同名 KV [${existing.title}]，执行清空策略 (先删后建)...`);
      const del = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${existing.id}`, { method: "DELETE", headers }, 15000)).json();
      if (!del.success) throw new Error(`删除旧 KV 失败: ${JSON.stringify(del.errors)}`);
      const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, { method: "POST", headers, body: JSON.stringify({ title: targetKvName }) }, 15000)).json();
      if (!create.success) throw new Error(`创建 KV 失败: ${JSON.stringify(create.errors)}`);
      return create.result.id;
    }
  } else {
    log(`[提示] 未找到同名 KV [${targetKvName}]，新建...`);
    const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, { method: "POST", headers, body: JSON.stringify({ title: targetKvName }) }, 15000)).json();
    if (!create.success) {
      if (create.errors && create.errors.some(e => e.code === 10014)) {
        log(`[提示] 检测到同名 KV 已存在，正在重新定位并复用...`);
        existing = await findKvNamespaceByTitle(accountId, headers, targetKvName);
        if (existing) return existing.id;
      }
      throw new Error(`创建 KV 失败: ${JSON.stringify(create.errors)}`);
    }
    return create.result.id;
  }
}

async function getWorkersSubdomain(accountId, headers) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`,
      { headers },
      10000
    );
    if (!res.ok) return "";
    const data = await res.json();
    if (data.success && data.result && data.result.subdomain) {
      return `${data.result.subdomain}.workers.dev`;
    }
  } catch {}
  return "";
}

async function fetchWorkerBoundCustomDomains(accountId, headers, workerName) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/domains`,
      { headers },
      12000
    );
    if (!res.ok) return [];
    const data = await res.json();
    if (data.success && Array.isArray(data.result)) {
      return data.result
        .filter(d => d.service === workerName && d.hostname)
        .map(d => `https://${d.hostname}`);
    }
  } catch {}
  return [];
}

async function fetchPagesBoundCustomDomains(accountId, headers, projectName, fallbackDomains = []) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/domains`,
      { headers },
      12000
    );
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.result)) {
        const list = data.result
          .map(d => (typeof d === "string" ? d : d.name))
          .filter(name => name && !name.endsWith(".pages.dev"))
          .map(name => (name.startsWith("http") ? name : `https://${name}`));
        if (list.length > 0) return list;
      }
    }
  } catch {}

  if (Array.isArray(fallbackDomains) && fallbackDomains.length > 0) {
    return fallbackDomains
      .filter(name => name && !name.endsWith(".pages.dev"))
      .map(name => (name.startsWith("http") ? name : `https://${name}`));
  }
  return [];
}

async function configureWorkerDevDomain(accountId, headers, workerName, enableCfDomain, log) {
  const payload = enableCfDomain
    ? { enabled: true, previews_enabled: false }
    : { enabled: false, previews_enabled: false };

  log(`[CF域名] 正在${enableCfDomain ? '开启' : '关闭'} Worker [${workerName}] 的 workers.dev (Production: ${enableCfDomain ? '开启' : '关闭'}, Preview: 关闭)...`);
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/subdomain`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      },
      15000
    );
    const data = await res.json();
    if (data.success) {
      const subHost = await getWorkersSubdomain(accountId, headers);
      const cfUrl = subHost ? `https://${workerName}.${subHost}` : `${workerName}.workers.dev`;
      if (enableCfDomain) {
        log(`[CF域名][已开启] workers.dev (Production: 开启, Preview: 关闭) -> ${cfUrl}`);
        return cfUrl;
      } else {
        log(`[CF域名][已关闭] workers.dev (Production: 关闭, Preview: 关闭)`);
        return "";
      }
    } else {
      log(`[警告] 设置 workers.dev 状态失败: ${JSON.stringify(data.errors)}`);
      return enableCfDomain ? `${workerName}.workers.dev` : "";
    }
  } catch (err) {
    log(`[警告] 设置 workers.dev 状态异常: ${err.message}`);
    return enableCfDomain ? `${workerName}.workers.dev` : "";
  }
}

async function findZoneIdForHostname(accountId, headers, cleanHost) {
  const parts = cleanHost.split('.');
  for (let i = 0; i <= parts.length - 2; i++) {
    const candidateZone = parts.slice(i).join('.');
    const zRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(candidateZone)}&account.id=${accountId}`,
      { headers },
      15000
    );
    const zData = await zRes.json();
    if (zData.success && Array.isArray(zData.result) && zData.result.length > 0) {
      return zData.result[0].id;
    }
  }
  return null;
}

async function bindWorkerCustomDomain(accountId, headers, workerName, hostname, log) {
  const cleanHost = String(hostname || "").trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (!cleanHost || !cleanHost.includes('.')) {
    log(`[警告] 自定义域名格式无效 (${hostname})，跳过绑定`);
    return "";
  }

  log(`[附加] 正在为 Worker [${workerName}] 绑定自定义域: ${cleanHost}...`);
  try {
    const zoneId = await findZoneIdForHostname(accountId, headers, cleanHost);
    if (!zoneId) {
      log(`[警告] 未在当前账户下找到域名 [${cleanHost}] 对应的 Zone，请确认域名已托管在 Cloudflare`);
      return "";
    }

    const domRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/domains`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          environment: "production",
          hostname: cleanHost,
          service: workerName,
          zone_id: zoneId
        })
      },
      15000
    );
    const domData = await domRes.json();
    if (domData.success) {
      log(`[成功] Worker 自定义域已绑定: https://${cleanHost}`);
      return `https://${cleanHost}`;
    } else {
      log(`[警告] Worker 自定义域绑定失败 (${cleanHost}): ${JSON.stringify(domData.errors)}`);
      return "";
    }
  } catch (err) {
    log(`[警告] Worker 自定义域绑定异常 (${cleanHost}): ${err.message}`);
    return "";
  }
}

async function bindPagesCustomDomain(accountId, headers, projectName, hostname, log) {
  const cleanHost = String(hostname || "").trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (!cleanHost || !cleanHost.includes('.')) {
    log(`[警告] 自定义域名格式无效 (${hostname})，跳过绑定`);
    return "";
  }

  log(`[附加] 正在为 Pages [${projectName}] 绑定自定义域: ${cleanHost}...`);
  try {
    const domRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/domains`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: cleanHost })
      },
      15000
    );
    const domData = await domRes.json();
    if (domData.success) {
      log(`[成功] Pages 自定义域已绑定: https://${cleanHost}`);
      return `https://${cleanHost}`;
    } else {
      const errStr = JSON.stringify(domData.errors || domData);
      if (errStr.includes("already") || errStr.includes("8000018")) {
        log(`[提示] Pages 自定义域已存在，视为已绑定: https://${cleanHost}`);
        return `https://${cleanHost}`;
      }
      log(`[警告] Pages 自定义域绑定失败 (${cleanHost}): ${errStr}`);
      return "";
    }
  } catch (err) {
    log(`[警告] Pages 自定义域绑定异常 (${cleanHost}): ${err.message}`);
    return "";
  }
}

function parseCustomDomainsInput(customDomainInput) {
  if (Array.isArray(customDomainInput)) {
    return customDomainInput.map(d => String(d || "").trim()).filter(Boolean);
  }
  if (typeof customDomainInput === "string" && customDomainInput.trim()) {
    return customDomainInput.split(/[\s,;，；]+/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

async function fetchZoneIdsForAccount(accountId, headers) {
  const zoneIds = [];
  let page = 1;
  while (page <= 10) {
    try {
      const res = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/zones?account.id=${accountId}&per_page=50&page=${page}`,
        { headers },
        12000
      );
      if (!res.ok) break;
      const data = await res.json();
      if (!data.success || !Array.isArray(data.result)) break;
      data.result.forEach(z => {
        if (z && z.id && !zoneIds.includes(z.id)) zoneIds.push(z.id);
      });
      const totalPages = data.result_info?.total_pages || 1;
      if (page >= totalPages || data.result.length < 50) break;
      page++;
    } catch {
      break;
    }
  }
  return zoneIds;
}

function normalizeRoutePatternToUrl(pattern) {
  const raw = String(pattern || "").trim();
  if (!raw) return "";
  const withoutWildcard = raw.replace(/\/\*$/, "").replace(/\*$/, "");
  const clean = withoutWildcard.replace(/\/+$/, "");
  if (!clean) return raw;
  return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
}

async function fetchWorkerBoundRoutes(accountId, headers, workerName) {
  const routesFound = [];
  try {
    const zoneIds = await fetchZoneIdsForAccount(accountId, headers);
    for (const zoneId of zoneIds) {
      try {
        const res = await fetchWithTimeout(
          `https://api.cloudflare.com/client/v4/zones/${zoneId}/workers/routes`,
          { headers },
          12000
        );
        if (!res.ok) continue;
        const data = await res.json();
        if (data.success && Array.isArray(data.result)) {
          data.result.forEach(r => {
            if (r && r.script === workerName && r.pattern) {
              const formatted = normalizeRoutePatternToUrl(r.pattern);
              if (formatted && !routesFound.includes(formatted)) {
                routesFound.push(formatted);
              }
            }
          });
        }
      } catch {}
    }
  } catch {}
  return routesFound;
}

// ==================== KV 账户与全局项目存储管理 ====================
async function getStoredData(env) {
  try {
    const raw = await env.KV.get(ACCOUNTS_KEY);
    if (!raw) return { accounts: [], workerProjects: [], pageProjects: [], projectGroups: [], defaultPrefix: "", prefixes: [] };
    const parsed = JSON.parse(raw);
    let accounts = (parsed.accounts || []).map(a => {
      const tokens = normalizeApiTokensList(a.apiTokens, a.token || "");
      const activeTok = tokens.find(t => t.active) || tokens[0];
      let domains = normalizeCustomDomainsList(a.customDomains);
      if (domains.length === 0 && a.domain) {
        domains = String(a.domain).split(/[\s,;，；]+/).map(s => s.trim()).filter(Boolean).map((d, idx) => ({
          id: `dom_mig_${idx}`,
          domain: d.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase(),
          show: true
        }));
      }
      return {
        ...a,
        description: String(a.description || "").trim(),
        cfAccount: String(a.cfAccount || "").trim(),
        cfPassword: String(a.cfPassword || ""),
        emailPassword: String(a.emailPassword || ""),
        apiKey: String(a.apiKey || "").trim(),
        apiTokens: tokens,
        token: activeTok ? activeTok.value : (a.token || ""),
        customDomains: domains,
        domain: domains.filter(d => d.show).map(d => d.domain).join(", "),
        cfDomain: a.cfDomain === true,
        showCfUsage: a.showCfUsage === true
      };
    });
    let workerProjects = Array.isArray(parsed.workerProjects) ? parsed.workerProjects : [];
    let pageProjects = Array.isArray(parsed.pageProjects) ? parsed.pageProjects : [];
    let projectGroups = normalizeProjectGroups(parsed.projectGroups || []);

    const hasLegacy = accounts.some(a => (a.workers && a.workers.length > 0) || (a.pages && a.pages.length > 0));
    if (workerProjects.length === 0 && pageProjects.length === 0 && hasLegacy) {
      const wMap = new Map();
      const pMap = new Map();
      accounts.forEach(acc => {
        if (!Array.isArray(acc.attachedWorkers)) acc.attachedWorkers = [];
        if (!Array.isArray(acc.attachedPages)) acc.attachedPages = [];
        (acc.workers || []).forEach((w, idx) => {
          const key = `${w.name}|${w.kvBinding || ''}|${w.kvName || ''}|${w.codeUrl || ''}`;
          let id = wMap.get(key);
          if (!id) {
            id = `w_mig_${Date.now()}_${wMap.size}_${idx}`;
            wMap.set(key, id);
            workerProjects.push({
              id,
              name: w.name,
              kvs: normalizeKvConfigs(w.kvs, w.kvName, w.kvAction, w.kvBinding),
              kvBinding: w.kvBinding || '',
              kvName: w.kvName || '',
              kvAction: w.kvAction || 'keep',
              codeUrl: w.codeUrl || '',
              subdomain: w.subdomain || '',
              envs: w.envs || [],
              show: w.show !== false
            });
          }
          if (!acc.attachedWorkers.includes(id)) acc.attachedWorkers.push(id);
        });
        (acc.pages || []).forEach((p, idx) => {
          const key = `${p.name}|${p.kvBinding || ''}|${p.kvName || ''}|${p.codeUrl || ''}`;
          let id = pMap.get(key);
          if (!id) {
            id = `p_mig_${Date.now()}_${pMap.size}_${idx}`;
            pMap.set(key, id);
            pageProjects.push({
              id,
              name: p.name,
              kvs: normalizeKvConfigs(p.kvs, p.kvName, p.kvAction, p.kvBinding),
              kvBinding: p.kvBinding || '',
              kvName: p.kvName || '',
              kvAction: p.kvAction || 'keep',
              codeUrl: p.codeUrl || '',
              subdomain: p.subdomain || '',
              envs: p.envs || [],
              show: p.show !== false
            });
          }
          if (!acc.attachedPages.includes(id)) acc.attachedPages.push(id);
        });
      });
    }

    const defPref = normalizePrefixSlash(parsed.defaultPrefix || "");
    let prefixes = Array.isArray(parsed.prefixes) ? parsed.prefixes.map(normalizePrefixSlash).filter(Boolean) : [];
    if (defPref && !prefixes.includes(defPref)) {
      prefixes.unshift(defPref);
    }
    const activePrefix = defPref || (prefixes[0] || "");
    const parsedMaxRec = parseInt(parsed.maxDeployRecords, 10);
    const maxDeployRecords = (!isNaN(parsedMaxRec) && parsedMaxRec >= 0) ? parsedMaxRec : DEFAULT_MAX_DEPLOY_RECORDS;
    const allowedPageSizes = [10, 20, 50, 100, "all"];
    const rawPageSize = parsed.defaultRecordPageSize === "all" ? "all" : parseInt(parsed.defaultRecordPageSize, 10);
    const defaultRecordPageSize = allowedPageSizes.includes(rawPageSize) ? rawPageSize : 20;

    return {
      accounts,
      workerProjects,
      pageProjects,
      projectGroups,
      defaultPrefix: activePrefix,
      prefixes,
      maxDeployRecords,
      defaultRecordPageSize
    };
  } catch {
    return {
      accounts: [],
      workerProjects: [],
      pageProjects: [],
      projectGroups: [],
      defaultPrefix: "",
      prefixes: [],
      maxDeployRecords: DEFAULT_MAX_DEPLOY_RECORDS,
      defaultRecordPageSize: 20
    };
  }
}

// ==================== Worker 部署核心 ====================
async function deployWorkerCore(accountId, apiToken, kvName, workerName, codeUrl, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = [], cronTrigger = null, directCode = null) {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let resolvedCfDomain = "";
  const newlyBoundCustomDomains = [];
  const kvItemsMap = new Map();
  const envItemsMap = new Map();
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);
  const hasDirectCode = typeof directCode === "string" && directCode.trim().length > 0;

  try {
    if (!hasDirectCode && (!codeUrl || codeUrl.trim() === "" || codeUrl.trim() === "default")) codeUrl = DEFAULT_WORKER_CODE_URL;
    if (!accountId || !apiToken || !workerName) {
      return { success: false, error: "缺少必填参数", logs: ["ERR: 缺少必填参数"], status: 400, resolvedSourceUrl: codeUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    let workerCode;
    if (hasDirectCode) {
      workerCode = directCode;
      log(`[1/4] 使用直接输入/本地文件代码 (${codeUrl || "直接输入"}, ${workerCode.length} 字节)`);
    } else {
      log(`[1/4] 拉取代码: ${codeUrl}`);
      const res = await fetchWithTimeout(codeUrl, {}, 15000);
      if (!res.ok) throw new Error(`拉取代码失败: HTTP ${res.status}`);
      workerCode = await res.text();
    }
    log(`[成功] 代码大小: ${workerCode.length} 字节`);

    const isESM = workerCode.includes("export default");
    let bindings = [];
    let kvIdToTitleMap = new Map();

    log(`[2/4] 检查并处理原有配置(KV/ENV)...`);
    try {
      const get = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/bindings`,
        { headers },
        15000
      );
      if (get.ok) {
        const data = await get.json();
        if (data.success && Array.isArray(data.result)) {
          bindings = data.result;
          const kvCount = bindings.filter(b => b.type === 'kv_namespace').length;
          const envCount = bindings.filter(b => b.type === 'plain_text' || b.type === 'secret_text').length;
          const otherCount = bindings.length - kvCount - envCount;
          let details = [];
          if (kvCount > 0) details.push(`KV ${kvCount} 个`);
          if (envCount > 0) details.push(`ENV ${envCount} 个`);
          if (otherCount > 0) details.push(`其他 ${otherCount} 个`);
          log(`[成功] 获取到原有配置: 共 ${bindings.length} 项 ${details.length > 0 ? '(' + details.join(', ') + ')' : ''}`);

          if (kvCount > 0) {
            kvIdToTitleMap = await fetchAllKvNamespacesMap(accountId, headers);
          }

          bindings.forEach(b => {
            if (b.type === 'kv_namespace') {
              const title = kvIdToTitleMap.get(b.namespace_id) || b.namespace_id || "";
              kvItemsMap.set(b.name, {
                name: b.name,
                repo: title,
                action: '原有',
                isNew: false
              });
            } else if (b.type === 'plain_text') {
              envItemsMap.set(b.name, {
                name: b.name,
                value: b.text ?? "",
                isNew: false
              });
            } else if (b.type === 'secret_text') {
              envItemsMap.set(b.name, {
                name: b.name,
                value: "(Secret 加密值)",
                isNew: false
              });
            }
          });
        } else {
          log(`[提示] 原项目没有绑定配置`);
        }
      } else if (get.status === 404) {
        log(`[提示] 属于全新项目，无旧配置`);
      } else {
        log(`[警告] 获取旧配置 API 异常: HTTP ${get.status}`);
      }
    } catch (err) {
      log(`[警告] 解析旧配置出错: ${err.message}`);
    }

    const validKvConfigs = kvConfigs.filter(c => c.name);
    if (validKvConfigs.length > 0) {
      for (let i = 0; i < validKvConfigs.length; i++) {
        const cfg = validKvConfigs[i];
        const targetKvName = cfg.name;
        const cfgAction = cfg.action === 'clear' ? 'clear' : 'keep';
        let bindName = cfg.binding;
        if (!bindName) {
          const existingKvBindings = bindings.filter(b => b.type === 'kv_namespace');
          bindName = existingKvBindings[i]?.name || existingKvBindings[0]?.name || (i === 0 ? "KV" : `KV_${i + 1}`);
        }

        log(`[提示] 正在配置 KV [${i + 1}/${validKvConfigs.length}] 仓库 [${targetKvName}] (KV变量: ${bindName})...`);
        const kvId = await resolveKvNamespaceId(accountId, headers, targetKvName, cfgAction, log);

        const newKvBindingObj = { type: "kv_namespace", name: bindName, namespace_id: kvId };
        const existBindIdx = bindings.findIndex(b => b.name === bindName);
        if (existBindIdx >= 0) {
          bindings[existBindIdx] = newKvBindingObj;
        } else {
          bindings.push(newKvBindingObj);
        }

        kvItemsMap.set(bindName, {
          name: bindName,
          repo: targetKvName,
          action: cfgAction === 'clear' ? '清空' : '保留',
          isNew: true
        });
        log(`[成功] KV 绑定配置完成 (KV变量: ${bindName}, 仓库: ${targetKvName}, ID: ${kvId})`);
      }
    } else {
      log(`[提示] 未指定新 KV仓库，保留原有 KV 绑定关系`);
    }

    log(`[3/4] 处理附加环境变量 (ENV)...`);
    if (envs && envs.length > 0) {
      envs.forEach(env => {
        if (!env.name) return;
        const existingIdx = bindings.findIndex(b => b.name === env.name);
        if (existingIdx >= 0) {
          if (env.action === 'replace') {
            bindings[existingIdx] = { type: "plain_text", name: env.name, text: env.value };
            envItemsMap.set(env.name, { name: env.name, value: env.value ?? "", isNew: true });
            log(`  - [更新] 替换已有变量: ${env.name}`);
          } else {
            if (!envItemsMap.has(env.name)) {
              const oldB = bindings[existingIdx];
              envItemsMap.set(env.name, {
                name: env.name,
                value: oldB.type === 'secret_text' ? "(Secret 加密值)" : (oldB.text ?? ""),
                isNew: false
              });
            }
            log(`  - [跳过] 保留已有变量: ${env.name}`);
          }
        } else {
          bindings.push({ type: "plain_text", name: env.name, text: env.value });
          envItemsMap.set(env.name, { name: env.name, value: env.value ?? "", isNew: true });
          log(`  - [新增] 添加新变量: ${env.name}`);
        }
      });
    } else {
      log(`[提示] 无附加环境变量，跳过。`);
    }

    const metadata = { bindings };
    if (isESM) metadata.main_module = "_worker.js"; else metadata.body_part = "script";
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
    const blob = new Blob([workerCode], { type: isESM ? "application/javascript+module" : "application/javascript" });
    if (isESM) form.append("_worker.js", blob, "_worker.js"); else form.append("script", blob);

    log(`[4/4] 提交部署 Worker [${workerName}]...`);
    const dep = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}`, { method: "PUT", headers: { "Authorization": `Bearer ${apiToken}` }, body: form }, 20000)).json();
    if (!dep.success) throw new Error(`部署失败: ${JSON.stringify(dep.errors)}`);
    log(`[成功] 部署完成`);

    if (cronTrigger && cronTrigger.enabled === true && String(cronTrigger.value || "").trim() !== "") {
      await applyWorkerCronTrigger(accountId, headers, workerName, cronTrigger, log);
    }

    resolvedCfDomain = await configureWorkerDevDomain(accountId, headers, workerName, !!cfDomain, log);

    if (targetDomains.length > 0) {
      for (const dom of targetDomains) {
        const bound = await bindWorkerCustomDomain(accountId, headers, workerName, dom, log);
        if (bound && !newlyBoundCustomDomains.includes(bound)) newlyBoundCustomDomains.push(bound);
      }
    } else {
      log(`[自定义域] 未设置项目子域名或未选择“使用”域名，跳过绑定自定义域`);
    }

    const boundCustomDomains = await fetchWorkerBoundCustomDomains(accountId, headers, workerName);
    const boundRoutes = await fetchWorkerBoundRoutes(accountId, headers, workerName);

    newlyBoundCustomDomains.forEach(d => {
      if (!boundCustomDomains.includes(d)) boundCustomDomains.push(d);
    });
    boundRoutes.forEach(r => {
      if (!boundCustomDomains.includes(r)) boundCustomDomains.push(r);
    });

    if (boundCustomDomains.length > 0) {
      log(`[自定义域/路由] 已绑定域名/路由: ${boundCustomDomains.join(', ')}`);
    } else {
      log(`[自定义域/路由] 暂无绑定的自定义域名或路由`);
    }

    return {
      success: true,
      logs,
      status: 200,
      resolvedSourceUrl: codeUrl,
      cfDomain: resolvedCfDomain,
      customDomains: boundCustomDomains,
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  } catch (err) {
    log(`[错误] ${err.message}`);
    return {
      success: false,
      error: err.message,
      logs,
      status: 500,
      resolvedSourceUrl: codeUrl,
      cfDomain: "",
      customDomains: [],
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  }
}

// ==================== ZIP 解压 ====================
async function extractZip(buf) {
  const files = [];
  const view = new DataView(buf);
  const dec = new TextDecoder();
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error("无效 ZIP：找不到 EOCD");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("ZIP 中央目录解析错误");
    }
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const uncompSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOff = view.getUint32(offset + 42, true);

    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF) {
      throw new Error("暂不支持 ZIP64 格式");
    }

    const nameBytes = new Uint8Array(buf, offset + 46, nameLen);
    const name = dec.decode(nameBytes);
    if (name.endsWith("/")) {
      offset += 46 + nameLen + extraLen + commentLen;
      continue;
    }

    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtraLen = view.getUint16(localOff + 28, true);
    const dataOff = localOff + 30 + localNameLen + localExtraLen;
    const compData = new Uint8Array(buf, dataOff, compSize);

    let data;
    if (method === 0) {
      data = compData.slice();
    } else if (method === 8) {
      try {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([compData]).stream().pipeThrough(ds);
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (rawError) {
        try {
          const ds2 = new DecompressionStream("deflate");
          const stream2 = new Blob([compData]).stream().pipeThrough(ds2);
          data = new Uint8Array(await new Response(stream2).arrayBuffer());
        } catch (zlibError) {
          if (compData.length > 6) {
            const stripped = compData.slice(2, compData.length - 4);
            try {
              const ds3 = new DecompressionStream("deflate-raw");
              const stream3 = new Blob([stripped]).stream().pipeThrough(ds3);
              data = new Uint8Array(await new Response(stream3).arrayBuffer());
            } catch (stripError) {
              throw new Error(`解压失败: ${stripError.message}`);
            }
          } else {
            throw new Error(`解压失败: ${rawError.message}`);
          }
        }
      }
    } else {
      throw new Error(`不支持的压缩方式：${method}`);
    }

    files.push({ path: name.replace(/^\/+/, ""), data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

async function sha256Hex(uint8array) {
  const digest = await crypto.subtle.digest("SHA-256", uint8array);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// ==================== Pages 配置读取与更新函数 ====================
async function syncAndApplyPagesConfig(accountId, apiToken, projectName, kvName, logs, log, kvAction = 'keep', envs = [], kvBinding = '', existingProjData = null, kvs = []) {
  const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
  const kvItemsMap = new Map();
  const envItemsMap = new Map();
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding).filter(c => c.name);

  try {
    let projData = existingProjData;
    if (!projData) {
      log(`  - 拉取当前 Pages 项目配置...`);
      const projRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, { headers }, 15000);
      if (!projRes.ok) throw new Error(`获取 Pages 项目信息失败`);
      projData = await projRes.json();
    }

    let productionConfig = projData.result?.deployment_configs?.production || {};
    let previewConfig = projData.result?.deployment_configs?.preview || {};

    let kvNamespacesProd = { ...(productionConfig.kv_namespaces || {}) };
    let kvNamespacesPrev = { ...(previewConfig.kv_namespaces || {}) };

    let envVarsProd = { ...(productionConfig.env_vars || {}) };
    let envVarsPrev = { ...(previewConfig.env_vars || {}) };

    const existingKvEntries = Object.entries(kvNamespacesProd);
    if (existingKvEntries.length > 0) {
      const kvIdMap = await fetchAllKvNamespacesMap(accountId, headers);
      existingKvEntries.forEach(([kVar, kObj]) => {
        const nsId = kObj?.namespace_id || "";
        const title = kvIdMap.get(nsId) || nsId;
        kvItemsMap.set(kVar, {
          name: kVar,
          repo: title,
          action: '原有',
          isNew: false
        });
      });
    }

    Object.entries(envVarsProd).forEach(([eKey, eObj]) => {
      const isSecret = eObj?.type === 'secret_text';
      envItemsMap.set(eKey, {
        name: eKey,
        value: isSecret ? "(Secret 加密值)" : (eObj?.value ?? ""),
        isNew: false
      });
    });

    const hasNewKv = kvConfigs.length > 0;
    const hasNewEnv = Array.isArray(envs) && envs.some(e => e && e.name);

    if (hasNewKv) {
      const existingKeys = Object.keys(kvNamespacesProd);
      for (let i = 0; i < kvConfigs.length; i++) {
        const cfg = kvConfigs[i];
        const cfgAction = cfg.action === 'clear' ? 'clear' : 'keep';
        let bindName = cfg.binding;
        if (!bindName) {
          bindName = existingKeys[i] || existingKeys[0] || (i === 0 ? "KV" : `KV_${i + 1}`);
        }

        const kvId = await resolveKvNamespaceId(accountId, headers, cfg.name, cfgAction, (msg) => log(`  - ${msg}`));

        kvNamespacesProd[bindName] = { namespace_id: kvId };
        kvNamespacesPrev[bindName] = { namespace_id: kvId };
        kvItemsMap.set(bindName, {
          name: bindName,
          repo: cfg.name,
          action: cfgAction === 'clear' ? '清空' : '保留',
          isNew: true
        });
        log(`  - KV [${i + 1}/${kvConfigs.length}] 绑定就绪 (KV变量: ${bindName}, 仓库: ${cfg.name}, ID: ${kvId})`);
      }
    }

    if (hasNewEnv) {
      envs.forEach(env => {
        if (!env.name) return;
        if (envVarsProd[env.name] && env.action === 'keep') {
          log(`  - [跳过] 保留原有变量: ${env.name}`);
        } else {
          envVarsProd[env.name] = { type: "plain_text", value: env.value };
          envVarsPrev[env.name] = { type: "plain_text", value: env.value };
          envItemsMap.set(env.name, {
            name: env.name,
            value: env.value ?? "",
            isNew: true
          });
          log(`  - [更新/新增] 环境变量: ${env.name}`);
        }
      });
    }

    if (hasNewKv || hasNewEnv) {
      const updatePayload = {
        deployment_configs: {
          production: {},
          preview: {}
        }
      };

      if (hasNewKv) {
        updatePayload.deployment_configs.production.kv_namespaces = kvNamespacesProd;
        updatePayload.deployment_configs.preview.kv_namespaces = kvNamespacesPrev;
      }

      if (hasNewEnv) {
        updatePayload.deployment_configs.production.env_vars = envVarsProd;
        updatePayload.deployment_configs.preview.env_vars = envVarsPrev;
      }

      const updateRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, {
        method: "PATCH", headers, body: JSON.stringify(updatePayload)
      }, 15000);

      if (!updateRes.ok) {
        const err = await updateRes.json();
        throw new Error(`更新项目配置失败: ${JSON.stringify(err.errors)}`);
      }
      log(`  - 配置更新成功！`);
    }

    return {
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  } catch (err) {
    log(`  - [错误] 处理配置失败: ${err.message}`);
    throw err;
  }
}

// ==================== Pages 部署核心 ====================
async function deployPagesCore(accountId, apiToken, kvName, projectName, zipUrl, kvAction = 'keep', envs = [], kvBinding = '', kvs = [], customDomain = '', directZipBuf = null) {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let actualDomain = `${projectName}.pages.dev`;
  let projectDomainsList = [];
  let trackedKvItems = [];
  let trackedEnvItems = [];
  const newlyBoundCustomDomains = [];
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);
  const hasDirectZip = directZipBuf && directZipBuf.byteLength > 0;

  try {
    if (!hasDirectZip && (!zipUrl || zipUrl.trim() === "" || zipUrl.trim() === "default")) zipUrl = DEFAULT_PAGES_ZIP_URL;
    if (!accountId || !apiToken || !projectName) {
      return { success: false, error: "缺少参数", logs: ["ERR: 缺少参数"], status: 400, resolvedSourceUrl: zipUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    let zipBuf;
    if (hasDirectZip) {
      zipBuf = directZipBuf;
      log(`[1/6] 读取本地 ZIP 文件 (${zipUrl || "本地上传"}, ${(zipBuf.byteLength / 1024).toFixed(1)} KB)`);
    } else {
      log(`[1/6] 下载 ZIP: ${zipUrl}`);
      const zipRes = await fetchWithTimeout(zipUrl, {}, 30000);
      if (!zipRes.ok) throw new Error(`下载失败`);
      zipBuf = await zipRes.arrayBuffer();
    }

    log(`[2/6] 解压...`);
    const files = await extractZip(zipBuf);

    log(`[3/6] 检查项目...`);
    let targetBranch = "main";
    let existingProjData = null;
    const check = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, { headers }, 30000);

    if (check.status === 404) {
      const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects`, { method: "POST", headers, body: JSON.stringify({ name: projectName, production_branch: "main" }) }, 30000)).json();
      if (!create.success) throw new Error(`创建失败: ${JSON.stringify(create.errors)}`);
      if (create.result && create.result.subdomain) actualDomain = create.result.subdomain;
      existingProjData = create;
    } else if (check.ok) {
      const projInfo = await check.json();
      existingProjData = projInfo;
      if (projInfo.result) {
        if (projInfo.result.subdomain) actualDomain = projInfo.result.subdomain;
        if (projInfo.result.production_branch) targetBranch = projInfo.result.production_branch;
        if (Array.isArray(projInfo.result.domains)) projectDomainsList = projInfo.result.domains;
      }
    } else {
      const errText = await check.text();
      throw new Error(`检查项目状态异常 (${check.status}): ${errText}`);
    }

    const formattedDomain = actualDomain.includes(".pages.dev") ? actualDomain : `${actualDomain}.pages.dev`;

    if (kvConfigs.some(c => c.name) || (envs && envs.length > 0)) {
      log(`[4/6] 读取并更新项目配置(KV/ENV)...`);
    } else {
      log(`[4/6] 读取现有项目配置(KV/ENV)...`);
    }
    const configResult = await syncAndApplyPagesConfig(
      accountId, apiToken, projectName,
      kvName ? kvName.trim() : "",
      logs, log, kvAction, envs, kvBinding, existingProjData, kvConfigs
    );
    trackedKvItems = configResult.kvItems;
    trackedEnvItems = configResult.envItems;

    log(`[5/6] 构建 manifest...`);
    const manifest = {};
    let workerFile = null;

    for (const file of files) {
      if (file.path === "_worker.js") { workerFile = file; continue; }
      manifest["/" + file.path] = { hash: await sha256Hex(file.data), size: file.data.length };
    }

    log(`[6/6] 提交上传...`);
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    form.append("branch", targetBranch);

    for (const file of files) {
      if (file.path === "_worker.js") continue;
      form.append("/" + file.path, new Blob([file.data]), file.path.split("/").pop() || "file");
    }

    if (workerFile) form.append("_worker.js", new Blob([workerFile.data], { type: "application/javascript+module" }), "_worker.js");

    const deployRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/deployments`, { method: "POST", headers: { "Authorization": `Bearer ${apiToken}` }, body: form }, 60000);
    const deployData = await deployRes.json();
    if (!deployData.success) {
      throw new Error(`部署失败: ${JSON.stringify(deployData.errors || deployData)}`);
    }
    log(`[成功] 部署完毕 ID: ${deployData.result.id}`);
    log(`[CF域名] https://${formattedDomain}`);

    if (targetDomains.length > 0) {
      for (const dom of targetDomains) {
        const bound = await bindPagesCustomDomain(accountId, headers, projectName, dom, log);
        if (bound && !newlyBoundCustomDomains.includes(bound)) newlyBoundCustomDomains.push(bound);
      }
    } else {
      log(`[自定义域] 未设置项目子域名或未选择“使用”域名，跳过绑定自定义域`);
    }

    const boundCustomDomains = await fetchPagesBoundCustomDomains(accountId, headers, projectName, projectDomainsList);
    newlyBoundCustomDomains.forEach(d => {
      if (!boundCustomDomains.includes(d)) boundCustomDomains.push(d);
    });

    if (boundCustomDomains.length > 0) {
      log(`[自定义域] 已绑定域名: ${boundCustomDomains.join(', ')}`);
    } else {
      log(`[自定义域] 暂无绑定的自定义域名`);
    }

    return {
      success: true,
      logs,
      deploymentId: deployData.result.id,
      projectName,
      status: 200,
      resolvedSourceUrl: zipUrl,
      cfDomain: `https://${formattedDomain}`,
      customDomains: boundCustomDomains,
      kvItems: trackedKvItems,
      envItems: trackedEnvItems
    };

  } catch (err) {
    log(`[错误] ${err.message}`);
    return {
      success: false,
      error: err.message,
      logs,
      status: 500,
      resolvedSourceUrl: zipUrl,
      cfDomain: "",
      customDomains: [],
      kvItems: trackedKvItems,
      envItems: trackedEnvItems
    };
  }
}

// ==================== 缺省前缀辅助函数 ====================
async function getSystemPrefix(env) {
  const data = await getStoredData(env);
  return data.defaultPrefix || "";
}

function processSourceUrl(url, prefix) {
  if (!url || url.trim() === "" || url.trim() === "default") return url;
  if (url.toLowerCase().startsWith('http://') || url.toLowerCase().startsWith('https://')) return url.trim();
  const normPrefix = normalizePrefixSlash(prefix);
  return normPrefix ? (normPrefix + url.trim().replace(/^\/+/, '')) : url.trim();
}

async function findAccountByIdOrIdentifier(env, accountId) {
  const data = await getStoredData(env);
  if (!accountId) return null;
  return data.accounts.find(a => a.accountId === accountId || a.identifier === accountId) || null;
}

// ==================== 统一部署分发 ====================
async function deployByType(type, id, token, kv, name, source, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = [], cronTrigger = null) {
  const t = String(type || "").toLowerCase();
  const src = source || "default";
  if (!t || !id || !token || !name) return { success: false, error: "参数缺失", logs: ["ERR"], status: 400, resolvedSourceUrl: src, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
  if (t === "worker") return deployWorkerCore(id, token, kv || "", name, src, kvAction, envs, kvBinding, customDomain, !!cfDomain, kvs, cronTrigger);
  if (t === "page" || t === "pages") return deployPagesCore(id, token, kv || "", name, src, kvAction, envs, kvBinding, kvs, customDomain);
  return { success: false, error: "type 无效", logs: ["ERR"], status: 400, resolvedSourceUrl: src, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
}

async function handleUnifiedDeploy(request, env) {
  const startTime = Date.now();
  const ct = request.headers.get("Content-Type") || "";
  let p = {};
  if (ct.includes("application/json")) {
    const b = await request.json().catch(() => ({}));
    p = {
      type: b.type,
      id: b.id || b.accountid,
      token: b.token,
      kvBinding: b.kvBinding || b.kvbinding || b.kvVar || b.kvvar || '',
      kv: b.kv || b.kvname,
      kvAction: b.kvAction || b.kvaction || 'keep',
      kvs: Array.isArray(b.kvs) ? b.kvs : [],
      name: b.name || b.projectname,
      source: b.source || b.codeurl || b.zipurl || b.url,
      envs: b.envs || [],
      customDomain: b.customDomain || b.customdomain || b.domain || '',
      subdomain: b.subdomain || '',
      cfDomain: b.cfDomain,
      cronTrigger: b.cronTrigger || null,
      serverLabel: b.serverLabel || '',
      triggerSource: b.triggerSource || 'API调用'
    };
  } else if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
    const fd = await request.formData();
    let parsedKvs = [];
    const rawKvs = fd.get("kvs");
    if (rawKvs) {
      try { parsedKvs = JSON.parse(rawKvs); } catch {}
    }
    p = {
      type: fd.get("type"),
      id: fd.get("id") || fd.get("accountid"),
      token: fd.get("token"),
      kvBinding: fd.get("kvBinding") || fd.get("kvbinding") || fd.get("kvVar") || fd.get("kvvar") || '',
      kv: fd.get("kv") || fd.get("kvname"),
      kvAction: fd.get("kvAction") || fd.get("kvaction") || 'keep',
      kvs: parsedKvs,
      name: fd.get("name") || fd.get("projectname"),
      source: fd.get("source") || fd.get("codeurl") || fd.get("zipurl") || fd.get("url"),
      envs: [],
      customDomain: fd.get("customDomain") || fd.get("customdomain") || fd.get("domain") || '',
      subdomain: fd.get("subdomain") || '',
      cfDomain: fd.get("cfDomain") === "true" || fd.get("cfDomain") === "1",
      serverLabel: fd.get("serverLabel") || '',
      triggerSource: fd.get("triggerSource") || 'API调用'
    };
  }
  const matchedAcc = await findAccountByIdOrIdentifier(env, p.id);
  const enableCf = typeof p.cfDomain === "boolean" ? p.cfDomain : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = p.token || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = p.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${p.id})` : (p.id || ""));

  const prefix = await getSystemPrefix(env);
  p.source = processSourceUrl(p.source, prefix);
  const result = await deployByType(p.type, p.id, resolvedToken, p.kv, p.name, p.source, p.kvAction, p.envs, p.kvBinding, p.customDomain, enableCf, p.kvs, p.cronTrigger);

  const isWorker = String(p.type || "").toLowerCase() === "worker";
  const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: result.success ? "成功" : "失败",
    server: serverDisplay,
    method: isWorker ? "Worker" : "Pages",
    projectName: p.name || "",
    kvItems: result.kvItems || [],
    envItems: result.envItems || [],
    subdomain: p.subdomain || (typeof p.customDomain === "string" && p.customDomain.includes(".") ? p.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: result.cfDomain || "",
    sourceUrl: result.resolvedSourceUrl || p.source || "",
    triggerSource: p.triggerSource || "API调用",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: result.logs || []
  });

  return new Response(JSON.stringify(result), { status: result.status || 200, headers: { "Content-Type": "application/json" } });
}

async function handleGetDeploy(url, env) {
  const startTime = Date.now();
  const q = url.searchParams;
  const prefix = await getSystemPrefix(env);
  const accId = q.get("accountid") || q.get("id");
  const matchedAcc = await findAccountByIdOrIdentifier(env, accId);
  const cfParam = q.get("cfDomain");
  const enableCf = cfParam !== null ? (cfParam === "true" || cfParam === "1") : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = q.get("token") || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${accId})` : (accId || "");

  const source = processSourceUrl(q.get("codeurl") || q.get("source") || q.get("zipurl") || "default", prefix);
  const kvBinding = q.get("kvBinding") || q.get("kvbinding") || q.get("kvVar") || q.get("kvvar") || "";
  const kvName = q.get("kvname") || q.get("kv") || "";
  const kvAction = q.get("kvAction") || 'keep';
  let kvs = [];
  if (q.get("kvs")) {
    try { kvs = JSON.parse(q.get("kvs")); } catch {}
  }
  const projName = q.get("projectname") || q.get("name") || "";
  const customDomain = q.get("customDomain") || q.get("customdomain") || q.get("domain") || "";
  const type = q.get("type");

  const result = await deployByType(type, accId, resolvedToken, kvName, projName, source, kvAction, [], kvBinding, customDomain, enableCf, kvs);
  const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";

  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: result.success ? "成功" : "失败",
    server: serverDisplay,
    method: String(type || "").toLowerCase() === "worker" ? "Worker" : "Pages",
    projectName: projName,
    kvItems: result.kvItems || [],
    envItems: result.envItems || [],
    subdomain: customDomain ? customDomain.split(".")[0] : "",
    customDomains: boundDomainsStr,
    cfDomain: result.cfDomain || "",
    sourceUrl: result.resolvedSourceUrl || source,
    triggerSource: "GET API",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: result.logs || []
  });

  return new Response(JSON.stringify(result), { status: result.status || 200, headers: { "Content-Type": "application/json" } });
}

async function handleDeployWorker(request, env) {
  const startTime = Date.now();
  const b = await request.json().catch(() => ({}));
  const matchedAcc = await findAccountByIdOrIdentifier(env, b.accountId);
  const enableCf = typeof b.cfDomain === "boolean" ? b.cfDomain : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = b.apiToken || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = b.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${b.accountId})` : (b.accountId || ""));

  const hasDirectCode = typeof b.directCode === "string" && b.directCode.trim().length > 0;
  const prefix = hasDirectCode ? "" : await getSystemPrefix(env);
  const codeUrl = hasDirectCode
    ? (b.sourceLabel || (b.codeUrl && b.codeUrl.trim()) || "直接输入/本地文件")
    : processSourceUrl(b.codeUrl, prefix);
  const directCode = hasDirectCode ? b.directCode : null;

  const r = await deployWorkerCore(
    b.accountId, resolvedToken, b.kvName, b.workerName, codeUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.customDomain || '', enableCf, b.kvs || [], b.cronTrigger || null, directCode
  );

  const boundDomainsStr = Array.isArray(r.customDomains) ? r.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: r.success ? "成功" : "失败",
    server: serverDisplay,
    method: "Worker",
    projectName: b.workerName || "",
    kvItems: r.kvItems || [],
    envItems: r.envItems || [],
    subdomain: b.subdomain || (typeof b.customDomain === "string" && b.customDomain.includes(".") ? b.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: r.cfDomain || "",
    sourceUrl: r.resolvedSourceUrl || codeUrl || DEFAULT_WORKER_CODE_URL,
    triggerSource: b.triggerSource || "单独部署",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: r.logs || []
  });

  return new Response(JSON.stringify(r), { status: r.status, headers: { "Content-Type": "application/json" } });
}

async function handleDeployPages(request, env) {
  const startTime = Date.now();
  const b = await request.json().catch(() => ({}));
  const matchedAcc = await findAccountByIdOrIdentifier(env, b.accountId);
  const resolvedToken = b.apiToken || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = b.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${b.accountId})` : (b.accountId || ""));

  const hasLocalZip = typeof b.zipBase64 === "string" && b.zipBase64.length > 0;
  const prefix = hasLocalZip ? "" : await getSystemPrefix(env);
  const zipUrl = hasLocalZip
    ? (b.sourceLabel || `本地文件: ${b.projectName || "pages"}.zip`)
    : processSourceUrl(b.zipUrl, prefix);
  const directZipBuf = hasLocalZip ? base64ToArrayBuffer(b.zipBase64) : null;

  const r = await deployPagesCore(
    b.accountId, resolvedToken, b.kvName, b.projectName, zipUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.kvs || [], b.customDomain || '', directZipBuf
  );

  const boundDomainsStr = Array.isArray(r.customDomains) ? r.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: r.success ? "成功" : "失败",
    server: serverDisplay,
    method: "Pages",
    projectName: b.projectName || "",
    kvItems: r.kvItems || [],
    envItems: r.envItems || [],
    subdomain: b.subdomain || (typeof b.customDomain === "string" && b.customDomain.includes(".") ? b.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: r.cfDomain || (b.projectName ? `https://${b.projectName}.pages.dev` : ""),
    sourceUrl: r.resolvedSourceUrl || zipUrl || DEFAULT_PAGES_ZIP_URL,
    triggerSource: b.triggerSource || "单独部署",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: r.logs || []
  });

  return new Response(JSON.stringify(r), { status: r.status, headers: { "Content-Type": "application/json" } });
}

// ==================== 账户与项目模板管理 API ====================
async function saveAccountsList(env, accounts) {
  const data = await getStoredData(env);
  data.accounts = accounts;
  await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
}

async function handleGetAccounts(env) {
  const data = await getStoredData(env);
  return new Response(JSON.stringify({ success: true, ...data }), { headers: { "Content-Type": "application/json" } });
}

async function handleSaveConfig(request, env) {
  try {
    const body = await request.json();
    const data = await getStoredData(env);
    const normalizedDefault = normalizePrefixSlash(body.defaultPrefix || "");
    let prefixes = Array.isArray(body.prefixes)
      ? body.prefixes.map(normalizePrefixSlash).filter(Boolean)
      : [...(data.prefixes || [])];

    if (normalizedDefault && !prefixes.includes(normalizedDefault)) {
      prefixes.unshift(normalizedDefault);
    }
    data.prefixes = prefixes;
    data.defaultPrefix = normalizedDefault || (prefixes[0] || "");
    if (body.maxDeployRecords !== undefined) {
      const m = parseInt(body.maxDeployRecords, 10);
      data.maxDeployRecords = (!isNaN(m) && m >= 0) ? m : DEFAULT_MAX_DEPLOY_RECORDS;
    }
    if (body.defaultRecordPageSize !== undefined) {
      const allowed = [10, 20, 50, 100, "all"];
      const ps = body.defaultRecordPageSize === "all" ? "all" : parseInt(body.defaultRecordPageSize, 10);
      data.defaultRecordPageSize = allowed.includes(ps) ? ps : 20;
    }
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({
      success: true,
      defaultPrefix: data.defaultPrefix,
      prefixes: data.prefixes,
      maxDeployRecords: data.maxDeployRecords ?? DEFAULT_MAX_DEPLOY_RECORDS,
      defaultRecordPageSize: data.defaultRecordPageSize || 20
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function handleSaveGlobalProjects(request, env) {
  try {
    const body = await request.json();
    const data = await getStoredData(env);
    if (Array.isArray(body.workerProjects)) data.workerProjects = body.workerProjects;
    if (Array.isArray(body.pageProjects)) data.pageProjects = body.pageProjects;
    if (Array.isArray(body.projectGroups)) data.projectGroups = normalizeProjectGroups(body.projectGroups);
    if (Array.isArray(body.accounts)) data.accounts = body.accounts;
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function handlePostAccount(request, env) {
  try {
    const body = await request.json();
    if (!body?.identifier) return new Response(JSON.stringify({ success: false, error: "标识必填" }), { status: 400 });
    body.cfDomain = body.cfDomain === true;
    const tokens = normalizeApiTokensList(body.apiTokens, body.token || "");
    const activeTok = tokens.find(t => t.active) || tokens[0];
    body.apiTokens = tokens;
    body.token = activeTok ? activeTok.value : (body.token || "");
    const domains = normalizeCustomDomainsList(body.customDomains);
    body.customDomains = domains;
    body.domain = domains.filter(d => d.show).map(d => d.domain).join(", ");
    body.description = String(body.description || "").trim();

    const data = await getStoredData(env);
    const originalId = String(body.originalIdentifier || "").trim();
    if (originalId && originalId !== body.identifier) {
      const oldIdx = data.accounts.findIndex(a => a.identifier === originalId);
      const targetIdx = data.accounts.findIndex(a => a.identifier === body.identifier);
      if (targetIdx >= 0 && targetIdx !== oldIdx) {
        return new Response(JSON.stringify({ success: false, error: "服务器标识名称已存在，请使用其他名称" }), { status: 400, headers: { "Content-Type": "application/json" } });
      }
      delete body.originalIdentifier;
      if (oldIdx >= 0) {
        data.accounts[oldIdx] = body;
      } else {
        data.accounts.push(body);
      }
    } else {
      delete body.originalIdentifier;
      const idx = data.accounts.findIndex(a => a.identifier === body.identifier);
      if (idx >= 0) data.accounts[idx] = body; else data.accounts.push(body);
    }
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false }), { status: 500 });
  }
}

async function handleDeleteAccount(url, env) {
  const identifier = url.searchParams.get("identifier");
  const data = await getStoredData(env);
  const idx = data.accounts.findIndex(a => a.identifier === identifier);
  if (idx >= 0) {
    data.accounts.splice(idx, 1);
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }));
  }
  return new Response(JSON.stringify({ success: false }), { status: 404 });
}

// ==================== 数据备份管理 API ====================
async function handleCreateBackup(env) {
  try {
    const raw = await env.KV.get(ACCOUNTS_KEY);
    if (!raw) return new Response(JSON.stringify({ success: false, error: "无数据可备份" }));
    const d = new Date(); d.setTime(d.getTime() + 8 * 3600000);
    const pad = n => n.toString().padStart(2, '0');
    const key = `backup_${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
    await env.KV.put(key, raw);
    return new Response(JSON.stringify({ success: true, key }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 }); }
}

async function handleListBackups(env) {
  try {
    const listed = await env.KV.list({ prefix: "backup_" });
    return new Response(JSON.stringify({ success: true, backups: listed.keys.map(k => k.name) }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 }); }
}

async function handleRestoreBackup(request, env) {
  try {
    const { key } = await request.json();
    const raw = await env.KV.get(key);
    if (raw) { await env.KV.put(ACCOUNTS_KEY, raw); return new Response(JSON.stringify({ success: true })); }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}

async function handleExportAll(env) {
  try {
    const allData = {};
    for (const k of (await env.KV.list()).keys) {
      const val = await env.KV.get(k.name);
      if (val) allData[k.name] = val;
    }
    return new Response(JSON.stringify(allData, null, 2), {
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="cloudflare_kv_export.json"' }
    });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}

async function handleImportAll(request, env) {
  try {
    const data = await request.json();
    for (const [k, v] of Object.entries(data)) await env.KV.put(k, typeof v === 'string' ? v : JSON.stringify(v));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}

// ==================== 前端共享样式、导航、使用说明弹窗与版本检测 ====================

const ICONS = {
  up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
  edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  del: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
};

const EYE_CLOSED_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';
const EYE_OPEN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';

function renderPageHeader(titleHtml) {
  return `
    <div class="page-top-bar">
      <div class="page-top-spacer"></div>
      <h2>${titleHtml}</h2>
      <a href="javascript:void(0)" id="btnOpenGuide" class="guide-top-btn">📖 使用方法</a>
    </div>
  `;
}

function renderNavAndFooter(activeKey) {
  const navItems = [
    { key: "projects", href: "/", label: "📦 项目部署" },
    { key: "dashboard", href: "/servers", label: "☣️ 机房部署" },
    { key: "single", href: "/manual", label: "🚀 单独部署" },
    { key: "autodeploy", href: "/automatic", label: "⚡ 自动部署" },
    { key: "records", href: "/records", label: "📋 部署记录" },
    { key: "accounts", href: "/system", label: "⚙️ 系统设置" },
    { key: "logout", href: "/logout", label: "🚪 退出登录", danger: true }
  ];
  const linksHtml = navItems.map(item => {
    const cls = [];
    if (item.key === activeKey) cls.push("active-nav");
    if (item.danger) cls.push("danger-link");
    return `<a href="${item.href}"${cls.length ? ` class="${cls.join(" ")}"` : ""}>${item.label}</a>`;
  }).join("\n        ");

  return `
      <div class="nav-links">
        ${linksHtml}
      </div>
      <div class="version-footer">
        <a href="javascript:void(0)" id="versionBtn" class="version-pill">v${CURRENT_VERSION} (检测更新中...)</a>
      </div>
  `;
}

function renderCommonModals() {
  return `
  <!-- 使用方法弹窗 -->
  <div id="guideModal" class="modal" style="z-index: 1100;">
    <div class="modal-content" style="max-width: 820px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <h3 style="font-size:17px; color:#1e293b;">📖 系统功能与操作方法详细指南</h3>
        <button type="button" id="btnCloseGuideTop" class="btn-icon" style="font-size:16px;">✖</button>
      </div>

      <div class="guide-section">
        <h4>一、前置准备与页面全局结构</h4>
        <ul>
          <li><strong>KV 绑定与登录鉴权（env.KV / env.PASSWORD）</strong>：部署本控制台 Worker 时需绑定名为 <code>KV</code> 的命名空间，所有配置、指纹与部署记录均持久化保存在其中；若设置了 <code>env.PASSWORD</code> 或代码内 <code>PASSWORD</code>，访问时需先在登录页验证密码（成功后写入有效期 30 天的 <code>cf_auth</code> 登录 Cookie，点击底部“🚪 退出登录”可清除登录状态）。</li>
          <li><strong>顶部导航与页脚版本检测（CURRENT_VERSION）</strong>：每个页面顶部提供“📦 项目部署、☣️ 机房部署、🚀 单独部署、⚡ 自动部署、📜 部署记录、⚙️ 系统设置”六个核心页面切换按钮，页脚固定显示“📖 使用方法”“🚪 退出登录”与版本号；系统会自动比对远程 <code>version.json</code>，发现新版本时高亮提示并支持一键弹窗在线更新 <code>install</code> Worker。</li>
          <li><strong>推荐操作顺序</strong>：先在<strong>⚙️ 系统设置</strong>中配置缺省地址前缀、服务器与 Worker/Pages 项目 → 再前往<strong>📦 项目部署</strong>或<strong>☣️ 机房部署</strong>执行批量部署 → 需要源站变更自动同步时前往<strong>⚡ 自动部署</strong>配置规则 → 最后在<strong>📜 部署记录</strong>中核查结果与导出明细。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>二、📦 项目部署页面（/、/index.html、/projects）</h4>
        <ul>
          <li><strong>页面定位</strong>：以“项目”为核心维度进行跨服务器批量分发，适合同一套代码需要同步推送到多个 Cloudflare 账号的场景。</li>
          <li><strong>项目列表与隐藏折叠区</strong>：展示已开启“显示”的 Worker 与 Pages 项目；在系统设置中取消勾选“显示”的项目会自动收纳进底部“隐藏的项目”折叠栏，点击可展开调用。</li>
          <li><strong>目标服务器卡片（已绑定 / 未绑定分组）</strong>：点击任意项目即可展开其关联的服务器列表（区分已绑定服务器与未绑定服务器），勾选一个或多个目标服务器；展开项目详情还可在当前页面临时调整 KV、代码源/ZIP 地址、子域名或 ENV 并直接保存。</li>
          <li><strong>一键批量部署与结果汇总</strong>：点击部署后，系统按所选“项目 × 目标服务器”组合依次调用部署接口，实时输出每个节点的创建/更新状态、自定义域名绑定结果与详细执行日志。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>三、☣️ 机房部署页面（/servers）</h4>
        <ul>
          <li><strong>页面定位</strong>：以“服务器（机房）”为核心维度管理单个 Cloudflare 账号下的全量部署，适合对某一机房集中下发整组或多项服务。</li>
          <li><strong>24 小时 Cloudflare 请求额度进度条</strong>：当服务器开启“显示用量”开关时，卡片顶部会调用 Cloudflare GraphQL 接口统计近 24 小时 Workers 与 Pages 总请求量，并以进度条直观展示已用额度与 <code>100,000</code> 日限额的占比。</li>
          <li><strong>机房内三列选择区（项目分组 / Workers / Pages）</strong>：
            <br>• <strong>项目分组列</strong>：仅当某个分组内所有已启用的 Worker 和 Pages 均已附加到当前服务器时才会显示，勾选分组可一键连带选中组内全部项目。
            <br>• <strong>Workers / Pages 列</strong>：支持单独勾选或取消本机房关联的单个项目。</li>
          <li><strong>组环境变量开关与临时部署</strong>：勾选“为本组选中项目附加组 ENV”时，会自动将服务器预设的默认 ENV 注入本次部署（若与项目自身 ENV 重名，以项目独立 ENV 为准）；此外支持直接发起不依赖预设模板的“临时部署”。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>四、🚀 单独部署页面（/manual）</h4>
        <ul>
          <li><strong>页面定位</strong>：面向临时测试或一次性发版，无需提前在系统设置中创建服务器或项目模板即可独立完成部署。</li>
          <li><strong>服务器凭据快速回填</strong>：支持手动输入 32 位 <code>Account ID</code> 与 <code>API Token</code>，也可直接从顶部已保存的服务器下拉框中选择账号自动填充凭据。</li>
          <li><strong>Worker 单独部署卡片</strong>：填写脚本名称后，支持三种代码输入方式（优先级从高到低）：① 选择本地 <code>.js</code> 代码文件读取 → ② 在文本框中直接粘贴代码 → ③ 填写远程代码源 URL（支持 <code>default</code> 或相对路径自动拼接缺省前缀）；同时支持按需添加 KV 绑定、环境变量及绑定自定义域名。</li>
          <li><strong>Pages 单独部署卡片</strong>：填写 Pages 项目名称后，支持两种包体来源（优先级从高到低）：① 上传本地 <code>.zip</code> 压缩包直接发布 → ② 填写远程 ZIP 下载地址（支持 <code>default</code> 或相对路径）；同样支持配置 KV 绑定、环境变量与自定义域名。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>五、⚡ 自动部署页面（/automatic）</h4>
        <ul>
          <li><strong>页面定位</strong>：监控 GitHub 或远程源码/ZIP 文件变化，当上游文件更新时自动向绑定的服务器重新部署，实现无人值守持续同步。</li>
          <li><strong>任务勾选与指纹基线初始化</strong>：在页面中勾选需要托管的 Worker/Pages 项目及对应的目标服务器，点击“设置自动部署”保存规则；系统会立即拉取各任务源码并计算 SHA-256 指纹作为初始基线（Worker 统一换行符 <code>\r\n</code>→<code>\n</code> 后计算；Pages 解压 ZIP 后按文件路径排序，综合各文件大小与 SHA-256 清单计算总指纹）。</li>
          <li><strong>立即侦测与自动补偿机制</strong>：可随时点击“立即侦测一次”手动触发比对，也可由 Cloudflare Cron Triggers 定时驱动；仅当某任务的所有目标服务器全部部署成功时才会更新为新指纹，若部分节点失败则保留旧指纹，确保下次侦测自动补发失败节点。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>六、📜 部署记录页面（/records）</h4>
        <ul>
          <li><strong>顶部工具栏（搜索、筛选、分页条数与导出）</strong>：
            <br>• <strong>关键词搜索与状态筛选</strong>：输入关键字可检索项目名、服务器、部署方式、时间、域名及详情内容；下拉框可按“全部状态 / 成功 / 失败 / 进行中”过滤。
            <br>• <strong>每页条数切换</strong>：支持 <code>10条 / 20条 / 50条 / 100条 / 全部</code> 即时切换（初始值读取系统设置的默认每页条数）。
            <br>• <strong>数据导出</strong>：点击“📤 导出 JSON”下载当前筛选结果的中文化 JSON 文件；点击“📊 导出 XLSX”自动加载 SheetJS 并生成 Excel 表格下载。</li>
          <li><strong>标签式记录列表与展开详情卡片</strong>：每条记录默认以紧凑标签栏展示序号、部署时间、项目名、触发来源（如手动部署、自动部署、API 调用）、状态、服务器标识、部署方式与域名；点击任意记录条可展开详情网格（所有字段自动映射为中文名称，KV、环境变量与日志排在底部并自适应宽行），点击“📋 复制详情”可一键复制整条记录的中文化 JSON。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>七、⚙️ 系统设置页面（/system）各设置卡片详解</h4>
        <ul>
          <li><strong>1. 服务器设置卡片</strong>：
            <br>• <strong>基础与认证参数</strong>：<code>服务器标识名称</code>（必填唯一标识）、<code>服务器说明</code>、<code>Account ID</code>（32 位必填）、CF 账号/密码/邮箱密码（支持明文切换）及 <code>Global API Key</code>（可选）。
            <br>• <strong>API Token 区</strong>：支持添加多个 Token、调整上下顺序并单选标记“使用”，部署与用量查询自动调用当前生效 Token。
            <br>• <strong>域名与 CF 域名开关</strong>：在“绑定的域名区”维护根域名并勾选“显示”后，可在“域名设置”中勾选为“使用”（未勾选为“备用”），部署带子域名的项目时自动拼接为 <code>子域名.根域名</code> 并绑定；勾选 <code>CF域名</code> 时开启 Worker 的 <code>workers.dev</code>（Production 开、Preview 关），关闭则禁用。
            <br>• <strong>关联与显示开关</strong>：配置默认组环境变量、附加项目分组/Worker/Pages；<code>显示</code> 控制是否在机房部署页展示该组，<code>显示用量</code> 控制是否拉取 24 小时请求额度进度条。</li>
          <li><strong>2. Worker / Pages 项目设置卡片</strong>：
            <br>• <strong>基础参数</strong>：<code>项目名称</code>（Cloudflare 脚本或项目名）、<code>显示</code> 开关（关闭后移入隐藏项目区）、<code>代码源/ZIP 地址</code>（支持完整 URL、<code>default</code> 或自动拼接缺省前缀的相对路径）、<code>项目子域名</code>（自动与服务器“使用”域名组合绑定）。
            <br>• <strong>KV 绑定设置</strong>：配置代码中变量名（如 <code>KV</code>）与 KV 仓库名；若同名仓库已存在，选 <code>保留</code> 则直接复用，选 <code>清空</code> 则删除旧仓库后重建同名空仓库。
            <br>• <strong>自动运行（仅 Worker）与独立环境变量</strong>：Worker 可开启 Cron 定时触发器并设定运行间隔（分钟/小时/天）；项目独立环境变量支持按变量名设置 <code>保留</code>（已存在则不覆盖）或 <code>替换</code>（强制更新为新值）。</li>
          <li><strong>3. 项目分组设置卡片</strong>：支持新建/编辑项目分组、上下调整排序、批量勾选/全选组内包含的 Worker 与 Pages，以及在保存分组时同步勾选或取消绑定目标服务器。</li>
          <li><strong>4. 自动部署全局设置卡片</strong>：控制全局自动部署总开关、设置后台定时侦测频率（分钟，默认 <code>30</code>，最小 <code>1</code>）、查看最近一次侦测时间；点击“清空计划”需在 5 秒内二次点击确认，防止误删全部自动部署规则。</li>
          <li><strong>5. 部署记录设置与缺省地址前缀卡片</strong>：可设置 KV 中保留的最大部署记录条数（默认 <code>200</code>，填 <code>0</code> 为不限制）及部署记录页默认每页显示条数；缺省地址前缀支持新增、修改、删除、排序与切换当前启用前缀（保存时自动补全末尾 <code>/</code>），填写相对路径时自动拼接该前缀。</li>
          <li><strong>6. 数据备份、恢复与导入导出卡片</strong>：支持一键在 KV 中生成带时间戳的配置快照（<code>backup_YYYYMMDD_HHMMSS</code>）、从历史快照列表随时还原、清空历史记录，以及将全部 KV 数据导出为 JSON 文件或上传 JSON 备份覆盖恢复。</li>
        </ul>
      </div>

      <div style="text-align:right; margin-top:12px;">
        <button type="button" id="btnCloseGuideBottom" class="btn-primary" style="padding:8px 20px;">我知道了</button>
      </div>
    </div>
  </div>

  <!-- 系统更新弹窗 -->
  <div id="updateModal" class="modal" style="z-index: 1110;">
    <div class="modal-content" style="max-width: 340px; text-align: center;">
      <h3 style="margin-bottom:15px; font-size:16px;">🔔 发现系统新版本</h3>
      <p id="updateModalText" style="font-size: 13px; color: #475569; margin-bottom: 20px; white-space: pre-wrap; line-height: 1.6;"></p>
      <div style="display:flex; gap:10px;">
        <button id="btnConfirmUpdate" class="btn-primary" style="background:#10b981; flex:1; padding:9px;">🔄 更新</button>
        <button id="btnCancelUpdate" class="btn-danger" style="background:#f1f5f9; color:#475569; flex:1; padding:9px;">忽略</button>
      </div>
    </div>
  </div>
  `;
}



// ==================== 登录页面 ====================
function getLoginPage(errorMsg = "") {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>系统安全认证</title><link rel="stylesheet" href="${getCssUrl('login')}"></head><body>
  <div class="card login-card">
    <h2><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2" style="vertical-align:bottom; margin-right:5px;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> 部署工具验证</h2>
    ${errorMsg ? `<div class="error">${errorMsg}</div>` : ''}
    <form method="POST" action="/login">
      <div class="form-group">
        <div class="pwd-wrap">
          <input type="password" name="password" placeholder="请输入系统访问密码" required autofocus>
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>
      <button class="btn-primary" type="submit">登 录</button>
    </form>
  </div>
  <script src="${getJsUrl('login')}"></script>
</body></html>`;
}

// ==================== 主页：按项目部署页面 ====================
function getProjectDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>项目部署 - Cloudflare 部署工具</title><link rel="stylesheet" href="${getCssUrl('projects')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📦 项目部署")}

      <div id="projectGroupsContainer"></div>

      <button id="btnDeployByProject" class="btn-primary deploy-btn">🚀 一键部署所选项目</button>

      <div style="margin-top: 15px;">
        <label style="display:block; font-size:13px; font-weight:500; margin-bottom:6px; color:#475569;">监视窗口 / 部署日志</label>
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="监视窗口与部署日志将在此输出..."></textarea>
      </div>

      ${renderNavAndFooter("projects")}
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('projects')}"></script>
</body></html>`;
}

// ==================== 机房部署页面（原“常用部署”） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>机房部署 - Cloudflare 部署工具</title><link rel="stylesheet" href="${getCssUrl('dashboard')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("☣️ 机房部署清单")}
      <div id="accountList"></div>
      <button id="btnDeploySelected" class="btn-primary deploy-btn">一键部署所选项目</button>
      <div style="margin-top: 15px;">
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="监视窗口与日志将在此输出..."></textarea>
      </div>
      ${renderNavAndFooter("dashboard")}
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('dashboard')}"></script>
</body></html>`;
}

// ==================== 单独部署页面 ====================
function getSingleDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>单独部署 - Cloudflare 部署工具</title><link rel="stylesheet" href="${getCssUrl('single')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("🚀 单独部署")}
      <div class="form-group">
        <label>部署方式</label>
        <div class="radio-group">
          <label class="radio-label"><input type="radio" name="deployType" value="worker" checked> Worker</label>
          <label class="radio-label"><input type="radio" name="deployType" value="pages"> Pages</label>
        </div>
      </div>
      <div class="form-group">
        <label>选择已存服务器</label>
        <select id="savedServerSelect">
          <option value="">手动填写</option>
        </select>
      </div>
      <div class="form-group"><label>Account ID</label><input type="text" id="accountId" placeholder="32位账户 ID" required></div>
      <div class="form-group">
        <label>API Token</label>
        <div class="pwd-wrap">
          <input type="password" id="apiToken" placeholder="具备编辑权限的 Token" required>
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>
      <div class="form-group"><label id="projectNameLabel">Worker 名称</label><input type="text" id="projectName" placeholder="如 my-worker" required></div>
      <div class="form-group">
        <label>绑定 KV（可选）</label>
        <div style="display:flex; gap:8px; align-items:center;">
          <input type="text" id="kvBinding" placeholder="KV 变量名(如KV)" style="flex:2;">
          <input type="text" id="kvName" placeholder="KV 仓库名" style="flex:2.5;">
          <select id="kvAction" disabled style="flex:1;"><option value="keep">保留</option><option value="clear">清空</option></select>
        </div>
      </div>
      <div class="form-group">
        <label>环境变量 (ENV)（可选）</label>
        <div id="singleEnvList"></div>
        <button type="button" id="addSingleEnvBtn" class="add-env-btn">➕ 添加环境变量</button>
      </div>

      <!-- Worker 专属：直接输入代码 + 本地文件上传 -->
      <div id="workerCodeSection">
        <div class="form-group">
          <label>本地代码文件上传（可选，读取后填入下方代码框）</label>
          <div class="file-upload-box">
            <input type="file" id="workerFileInput" accept=".js,.mjs,.cjs,.ts,.txt,application/javascript,text/javascript">
            <span id="workerFileHint" class="file-meta-text">未选择本地文件</span>
            <button type="button" id="btnClearWorkerFile" class="clear-file-btn">清除</button>
          </div>
        </div>
        <div class="form-group">
          <label>Worker 代码内容（可选，填写后优先于代码源地址部署）</label>
          <textarea id="workerDirectCode" class="code-editor-textarea" placeholder="在此粘贴或输入 Worker 代码（支持 ES Module export default 或传统 addEventListener 写法）..."></textarea>
        </div>
      </div>

      <!-- Pages 专属：本地 ZIP 文件上传 -->
      <div id="pagesFileSection" style="display:none;">
        <div class="form-group">
          <label>本地 ZIP 文件上传（可选，选择后优先于 ZIP 文件地址部署）</label>
          <div class="file-upload-box">
            <input type="file" id="pagesZipFileInput" accept=".zip,application/zip,application/x-zip-compressed">
            <span id="pagesZipHint" class="file-meta-text">未选择 ZIP 文件</span>
            <button type="button" id="btnClearPagesZip" class="clear-file-btn">清除</button>
          </div>
        </div>
      </div>

      <div class="form-group"><label id="sourceUrlLabel">代码源地址（可选）</label><input type="text" id="sourceUrl" placeholder="默认使用预设"></div>
      <button id="btnDeploy" class="btn-primary deploy-btn">🚀 立即部署</button>
      <div style="margin-top: 20px;">
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="部署日志输出..."></textarea>
      </div>
      ${renderNavAndFooter("single")}
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('single')}"></script>
</body></html>`;
}

// ==================== 自动部署页面（/automatic） ====================
function getAutoDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>自动部署 - Cloudflare 部署工具</title><link rel="stylesheet" href="${getCssUrl('autodeploy')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚡ 自动部署")}

      <div id="autoStatusBanner" class="status-banner">
        <div>正在加载自动部署状态...</div>
      </div>

      <div id="projectGroupsContainer"></div>

      <div class="btn-row-auto">
        <button id="btnSetAutoDeploy" class="btn-primary deploy-btn">⚙️ 设置自动部署</button>
        <button id="btnRunAutoNow" type="button" class="run-now-btn">🔍 立即侦测一次</button>
      </div>

      <div style="margin-top: 15px;">
        <label style="display:block; font-size:13px; font-weight:500; margin-bottom:6px; color:#475569;">自动部署日志</label>
        <textarea id="logOutput" readonly placeholder="设置自动部署与侦测执行日志将在此输出..."></textarea>
      </div>

      ${renderNavAndFooter("autodeploy")}
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('autodeploy')}"></script>
</body></html>`;
}

// ==================== 系统设置页面（原“账户管理”） ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账户与项目设置</title><link rel="stylesheet" href="${getCssUrl('accounts')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚙️ 账户与项目配置管理")}

      <div class="action-bar">
        <button id="btnBackup" class="btn-primary" style="background:#10b981;">📦 备份配置</button>
        <button id="btnShowRestore" class="btn-primary" style="background:#f59e0b;">⏪ 恢复配置</button>
        <button id="btnExport" class="btn-primary" style="background:#8b5cf6;">📤 导出全部</button>
        <button id="btnImport" class="btn-primary" style="background:#3b82f6;">📥 导入配置</button>
        <input type="file" id="importFile" style="display:none" accept=".json">
      </div>

      <!-- ==================== 第一区：服务器设置（账户组） ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone1Body">
          <div class="zone-title">🖥️ 服务器设置 <span class="zone-badge" id="zone1Count">0 组</span></div>
          <div class="zone-header-right">
            <button id="btnAddAccount" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 添加服务器</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone1Body" class="zone-body">
          <div id="accountList"></div>
        </div>
      </div>

      <!-- ==================== 第二区：Worker 项目区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone2Body">
          <div class="zone-title">🚀 Worker 项目区 <span class="zone-badge" id="zone2Count">0 项</span></div>
          <div class="zone-header-right">
            <button id="btnAddGlobalWorker" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新增 Worker 项目</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone2Body" class="zone-body">
          <div id="globalWorkerList"></div>
        </div>
      </div>

      <!-- ==================== 第三区：Pages 项目区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone3Body">
          <div class="zone-title">📄 Pages 项目区 <span class="zone-badge" id="zone3Count">0 项</span></div>
          <div class="zone-header-right">
            <button id="btnAddGlobalPage" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新增 Pages 项目</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone3Body" class="zone-body">
          <div id="globalPageList"></div>
        </div>
      </div>

      <!-- ==================== 项目分组设置区（Worker/Pages 设置区下） ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zoneGroupBody">
          <div class="zone-title">📦 项目分组设置 <span class="zone-badge" id="zoneGroupCount">0 组</span></div>
          <div class="zone-header-right">
            <button id="btnAddProjectGroup" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新建分组</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneGroupBody" class="zone-body">
          <div id="projectGroupList"></div>
        </div>
      </div>

      <!-- ==================== 自动部署设置区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zoneAutoBody">
          <div class="zone-title">⚡ 自动部署设置 <span class="zone-badge" id="autoStatusBadge">已关闭</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneAutoBody" class="zone-body">
          <div class="auto-row">
            <div class="auto-controls">
              <label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer; color:#1e293b; font-weight:500;">
                <input type="checkbox" id="autoDeployEnabledSwitch"> 启用自动部署
              </label>
              <label class="auto-interval-box">
                <span>侦测频率（分钟）:</span>
                <input type="number" id="autoDetectIntervalInput" min="1" max="10080" value="30">
              </label>
            </div>
            <div class="auto-btn-group">
              <button id="btnSaveAutoSettings" type="button" class="btn-primary" style="padding: 7px 14px; font-size: 12.5px;">💾 保存设置</button>
              <button id="btnClearAutoPlans" type="button" class="btn-clear-plans">🗑 清空计划</button>
            </div>
          </div>
          <p id="autoLastCheckText" style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            开启后将按设定频率自动侦测源变动并触发部署；默认侦测频率为 30 分钟。
          </p>
        </div>
      </div>

      <!-- ==================== 部署记录设置模块 ==================== -->
      <div class="zone-card" style="margin-bottom: 0;">
        <div class="zone-header" data-zone="zoneRecordSettingBody">
          <div class="zone-title">📋 部署记录设置 <span class="zone-badge" id="recordSettingBadge">上限 200 条 · 20条/页</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneRecordSettingBody" class="zone-body">
          <div class="auto-row">
            <div class="auto-controls">
              <label class="auto-interval-box" style="min-width: 220px;">
                <span>保存记录上限（0为不限制）:</span>
                <input type="number" id="maxDeployRecordsInput" min="0" max="100000" value="200">
              </label>
              <label class="auto-interval-box" style="min-width: 210px;">
                <span>默认分页条数:</span>
                <select id="defaultRecordPageSizeSelect" style="width: 110px; padding: 7px 8px; font-size: 13px; background: #fff;">
                  <option value="10">10条</option>
                  <option value="20" selected>20条</option>
                  <option value="50">50条</option>
                  <option value="100">100条</option>
                  <option value="all">全部</option>
                </select>
              </label>
            </div>
            <div class="auto-btn-group">
              <button id="btnSaveRecordSettings" type="button" class="btn-primary" style="padding: 7px 14px; font-size: 12.5px;">💾 保存设置</button>
            </div>
          </div>
          <p style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            设置部署记录最大保留条数（填写 0 表示不限制记录总量）；同时可指定打开“部署记录”页面时的默认每页显示条数。
          </p>
        </div>
      </div>

      <!-- ==================== 缺省地址前缀模块 ==================== -->
      <div class="zone-card" style="margin-top: 16px; margin-bottom: 0;">
        <div class="zone-header" data-zone="zonePrefixBody">
          <div class="zone-title">🔗 缺省地址前缀 <span class="zone-badge" id="prefixCountBadge">0 个</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zonePrefixBody" class="zone-body">
          <div style="display:flex; align-items:center; gap:8px;">
            <select id="sysDefaultPrefixSelect" style="flex:1;">
              <option value="">（无缺省前缀）</option>
            </select>
            <button id="btnOpenPrefixModal" class="btn-primary" style="padding: 9px 14px; font-size: 13px; flex-shrink: 0;">⚙️ 设置</button>
          </div>
          <p style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            部署时，若填写的源地址未以 http/https 开头，将自动在前面拼接当前选中的缺省前缀。<br>
            点击右侧“设置”可对前缀进行新增、修改、删除与排序；新增或保存前缀时，若末尾不是 "/" 将自动补充。
          </p>
        </div>
      </div>

      ${renderNavAndFooter("accounts")}
    </div>
  </div>

  <!-- 缺省地址前缀设置弹窗 -->
  <div id="prefixModal" class="modal">
    <div class="modal-content" style="max-width: 560px;">
      <h3 style="margin-bottom:14px; font-size:16px;">🔗 缺省地址前缀设置</h3>
      <div style="display:flex; gap:8px; margin-bottom:14px;">
        <input type="text" id="newPrefixInput" placeholder="输入前缀，如 https://raw.githubusercontent.com/用户/库/main（未填末尾/将自动补充）" style="flex:1;">
        <button id="btnAddPrefixItem" class="btn-primary" style="padding:0 14px; font-size:13px; flex-shrink:0;">➕ 添加</button>
      </div>
      <div id="prefixManageList" style="max-height: 300px; overflow-y: auto;"></div>
      <div style="display:flex; gap:10px; margin-top:18px;">
        <button id="btnSavePrefixModal" class="btn-primary" style="flex:1; padding:10px;">保存设置</button>
        <button id="btnCancelPrefixModal" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 第一区：服务器编辑弹窗 -->
  <div id="editModal" class="modal">
    <div class="modal-content">
      <h3 id="modalTitle" style="margin-bottom:14px; font-size:16px;">编辑服务器</h3>

      <!-- 服务器标识名称 + 服务器说明，两者平分宽度，不收起 -->
      <div class="id-desc-grid">
        <div class="form-group" style="margin-bottom:0;">
          <label>服务器标识名称</label>
          <input type="text" id="editIdentifier" placeholder="任意自定义名称">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>服务器说明</label>
          <input type="text" id="editDescription" placeholder="例如：主力节点 / 备用账号">
        </div>
      </div>

      <!-- 1. 账户信息（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="accInfoBody">
          <span>👤 账户信息</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="accInfoBody" class="sub-collapse-body">
          <div class="two-col-grid">
            <div class="form-group">
              <label>Cloudflare 登录账号</label>
              <input type="text" id="editCfAccount" placeholder="例如：name@example.com">
            </div>
            <div class="form-group">
              <label>Cloudflare 登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editCfPassword" placeholder="输入 CF 登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
          </div>
          <div class="two-col-grid">
            <div class="form-group">
              <label>对应邮箱登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editEmailPassword" placeholder="输入邮箱密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div class="form-group">
              <label>Account ID</label>
              <input type="text" id="editAccountId" placeholder="例如：8ab2...c8d0">
            </div>
          </div>
          <div class="form-group">
            <label>API Key</label>
            <div class="pwd-wrap">
              <input type="password" id="editApiKey" placeholder="Global API Key（可选）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>

          <!-- API Token 区 -->
          <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #fff; margin-top: 8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <label style="margin-bottom:0; color:#1e293b;">🔑 API Token 区 <span id="activeTokenNameLabel" class="zone-badge" style="margin-left:6px;">当前使用: 未设置</span></label>
              <button type="button" id="btnAddApiToken" class="add-btn" style="margin-top:0; padding:5px 10px; font-size:12px;">➕ 添加 Token</button>
            </div>
            <div id="apiTokenList"></div>
          </div>

          <!-- 绑定的域名区（默认收起） -->
          <div class="sub-inner-box">
            <div class="sub-inner-header" data-sub="boundDomainsBody">
              <span>🌐 绑定的域名区（勾选“显示”可在下方组项目域名中选用，默认收起）</span>
              <span class="sub-arrow">▼</span>
            </div>
            <div id="boundDomainsBody" class="sub-inner-body">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-size:12px; color:#64748b;">可增删改、排序；勾选“显示”后在“域名设置”中可选为“使用”或“备用”。</span>
                <button type="button" id="btnAddBoundDomain" class="add-btn" style="margin-top:0; padding:5px 10px; font-size:12px;">➕ 添加域名</button>
              </div>
              <div id="boundDomainList"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. 域名设置（原组项目域名 + CF域名合并，默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="domainSettingBody">
          <span>🌍 域名设置（组项目域名与 CF域名）</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="domainSettingBody" class="sub-collapse-body">
          <div class="form-group">
            <label style="color:#1e293b;">组项目域名（多选已勾选“显示”的域名为“使用”，未勾选为“备用”）</label>
            <div id="groupDomainSelectorBox" class="attach-box"></div>
          </div>
          <div class="form-group" style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin-bottom:0;">
            <label style="display:flex; align-items:center; cursor:pointer; color:#1e293b; margin-bottom:2px;">
              <input type="checkbox" id="editCfDomain"> CF域名
            </label>
            <div style="font-size:11px; color:#64748b; padding-left:22px;">选取后开启 CF 提供的 workers.dev 域名（Production 开启与 Preview 关闭），否则关闭 workers.dev 域名（Production 与 Preview 都关闭）。</div>
          </div>
        </div>
      </div>

      <!-- 3. 默认组环境变量（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="accEnvBody">
          <span>🧪 默认组环境变量 (ENV)</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="accEnvBody" class="sub-collapse-body">
          <div style="font-size:11px; color:#94a3b8; margin-bottom:8px;">会在常用部署页面自动加载</div>
          <div id="accEnvList" style="display:flex; flex-direction:column; gap:6px;"></div>
          <button type="button" id="btnAddAccEnv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加组变量</button>
        </div>
      </div>

      <!-- 4. 附加项目分组（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachGroupBodyWrap">
          <span>📦 附加项目分组</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachGroupBodyWrap" class="sub-collapse-body">
          <div style="font-size:11px; color:#94a3b8; margin-bottom:6px;">勾选分组全选组内项目，也可展开分组只勾选部分项目</div>
          <div id="attachGroupBox" class="attach-box"></div>
        </div>
      </div>

      <!-- 5. 附加 Worker 项目（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachWorkerBodyWrap">
          <span>🚀 附加 Worker 项目</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachWorkerBodyWrap" class="sub-collapse-body">
          <div id="attachWorkerBox" class="attach-box"></div>
        </div>
      </div>

      <!-- 6. 附加 Pages 项目（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachPageBodyWrap">
          <span>📄 附加 Pages 项目</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachPageBodyWrap" class="sub-collapse-body">
          <div id="attachPageBox" class="attach-box"></div>
        </div>
      </div>

      <div class="form-group" style="margin-top:10px; display:flex; align-items:center; gap:18px; flex-wrap:wrap;">
        <label style="display:flex; align-items:center; cursor:pointer; margin-bottom:0;">
          <input type="checkbox" id="editAccountShow" checked> 在常用部署页显示此服务器
        </label>
        <label id="editShowCfUsageWrap" style="display:none; align-items:center; cursor:pointer; margin-bottom:0; color:#047857;">
          <input type="checkbox" id="editShowCfUsage"> 显示cloudflare用量
        </label>
      </div>

      <div style="display:flex; gap:10px; margin-top:18px;">
        <button id="btnSave" class="btn-primary" style="flex:1; padding:10px;">保存</button>
        <button id="btnCancel" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 第二区 & 第三区：全局 Worker / Pages 项目配置弹窗 -->
  <div id="projModal" class="modal">
    <div class="modal-content" style="max-width: 620px;">
      <h3 id="projModalTitle" style="margin-bottom:15px; font-size:16px;">配置项目</h3>
      <div class="form-group"><label>项目名称（Worker 脚本名 / Pages 项目名）</label><input type="text" id="pName" placeholder="例如：my-app"></div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; background:#fafbfc;">
        <label style="color:#334155; margin-bottom:5px;">KV 绑定设置 (KV) <span style="font-size:11px;color:#94a3b8;font-weight:normal;">可绑定多个 KV 变量对应不同仓库，留空保留原有绑定</span></label>
        <div id="projKvList" style="display:flex; flex-direction:column; gap:6px;"></div>
        <button type="button" id="btnAddProjKv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加 KV</button>
      </div>

      <div class="form-group"><label id="pUrlLabel">代码源 / ZIP 地址</label><input type="text" id="pCodeUrl" placeholder="留空使用默认源，或填写相对路径/完整URL"></div>

      <div class="form-group" id="pSubdomainWrap">
        <label id="pSubdomainLabel">项目子域名设置（可选）</label>
        <input type="text" id="pSubdomain" placeholder="例如：abc（为空不绑定自定义域名；非空时与“使用”域名拼接为 abc.域名 绑定）">
      </div>

      <!-- Worker 项目专属：自动运行（Cron 触发器）设置，默认缩起 -->
      <div class="sub-collapse" id="pCronWrap" style="margin-bottom:12px; display:none;">
        <div class="sub-collapse-header" id="pCronHeader">
          <span>⏱️ 自动运行 <span id="pCronStatusTag" class="zone-badge" style="margin-left:6px;">未启用</span></span>
          <span class="sub-arrow" id="pCronArrow">▼</span>
        </div>
        <div id="pCronBody" class="sub-collapse-body">
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
            <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; color:#1e293b; font-weight:500;">
              <input type="checkbox" id="pCronEnabled"> 启用
            </label>
            <div style="display:inline-flex; align-items:center; gap:6px; flex:1; min-width:200px;">
              <span style="font-size:12.5px; color:#475569; white-space:nowrap;">运行频率:</span>
              <input type="number" id="pCronValue" min="1" placeholder="输入数字" style="width:100px; padding:7px 8px;">
              <select id="pCronUnit" style="width:90px; padding:7px 8px;">
                <option value="minute">分钟</option>
                <option value="hour">小时</option>
                <option value="day">天</option>
                <option value="week">周</option>
                <option value="month">月</option>
                <option value="year">年</option>
              </select>
            </div>
          </div>
          <div style="font-size:11px; color:#64748b; margin-top:6px;">
            选择“启用”且运行频率非空时，部署 Worker 将自动向 Cloudflare Worker 触发器写入对应的 Cron 定时执行计划。
          </div>
        </div>
      </div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; background:#fafbfc;">
        <label style="color:#334155; margin-bottom:5px;">项目独立环境变量 (ENV) <span style="font-size:11px;color:#94a3b8;font-weight:normal;">同名变量优先覆盖组 ENV</span></label>
        <div id="projEnvList" style="display:flex; flex-direction:column; gap:6px;"></div>
        <button type="button" id="btnAddProjEnv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加项目变量</button>
      </div>

      <div class="form-group" style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
        <label style="display:flex; align-items:center; cursor:pointer; margin-bottom:0;"><input type="checkbox" id="pShow" checked> 在常用部署中启用显示</label>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="btnBindProjectGroup" class="add-btn" style="background:#f3e8ff; color:#6d28d9; border:1px solid #ddd6fe; margin-top:0;">🔗 绑定分组</button>
          <button type="button" id="btnToggleProjServerCard" class="add-btn" style="background:#eff6ff; color:#1d4ed8; border:1px solid #dbeafe; margin-top:0;">🖥️ 绑定服务器 <span id="projSrvArrow" style="font-size:11px;">▼</span></button>
        </div>
      </div>

      <!-- 编辑 Worker / Pages 项目：绑定服务器卡片（点击“绑定服务器”后展开，上下分区均默认缩起） -->
      <div id="projServerBindCard" class="srv-bind-card" style="display:none; margin-bottom:12px;">
        <div class="srv-bind-half">
          <div class="srv-bind-half-header" data-srv-body="projShownSrvBody">
            <span>👁️ 已设置为“显示”的服务器 <span id="projShownSrvCount" class="zone-badge">0</span></span>
            <span class="srv-half-arrow">▼</span>
          </div>
          <div id="projShownSrvBody" class="srv-bind-half-body"></div>
        </div>
        <div class="srv-bind-half">
          <div class="srv-bind-half-header" data-srv-body="projHiddenSrvBody">
            <span>🙈 已设置为“隐藏”的服务器 <span id="projHiddenSrvCount" class="zone-badge">0</span></span>
            <span class="srv-half-arrow">▼</span>
          </div>
          <div id="projHiddenSrvBody" class="srv-bind-half-body"></div>
        </div>
      </div>

      <div style="display:flex; gap:10px; margin-top:20px;">
        <button id="btnSaveProj" class="btn-primary" style="flex:1; padding:10px;">保存项目</button>
        <button id="btnCancelProj" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 项目弹窗内的“绑定分组”弹窗 -->
  <div id="bindGroupModal" class="modal" style="z-index: 1020;">
    <div class="modal-content" style="max-width: 480px;">
      <h3 style="margin-bottom:12px; font-size:16px;">🔗 绑定到项目分组</h3>
      <div style="font-size:12px; color:#64748b; margin-bottom:10px;">勾选既有分组进行绑定，也可输入新分组名称后点击“新建并勾选”。</div>
      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <input type="text" id="newBindGroupNameInput" placeholder="输入新分组自定义名称..." style="flex:1;">
        <button type="button" id="btnCreateAndCheckGroup" class="btn-primary" style="padding:0 12px; font-size:12px; flex-shrink:0;">➕ 新建并勾选</button>
      </div>
      <div id="bindGroupChecklist" class="attach-box" style="max-height:220px;"></div>
      <div style="display:flex; gap:10px; margin-top:16px;">
        <button type="button" id="btnConfirmBindGroup" class="btn-primary" style="flex:1; padding:10px;">确定</button>
        <button type="button" id="btnCancelBindGroup" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 新建/编辑项目分组弹窗 -->
  <div id="groupEditorModal" class="modal">
    <div class="modal-content" style="max-width: 580px;">
      <h3 id="groupEditorTitle" style="margin-bottom:14px; font-size:16px;">📦 新建项目分组</h3>
      <div class="form-group">
        <label>分组自定义名称</label>
        <input type="text" id="grpNameInput" placeholder="例如：核心业务套件">
      </div>
      <div class="form-group">
        <label>🚀 绑定 Worker 项目（可多选，同一项目可同时属于多个分组）</label>
        <div id="grpWorkerSelectBox" class="attach-box"></div>
      </div>
      <div class="form-group">
        <label>📄 绑定 Pages 项目（可多选，同一项目可同时属于多个分组）</label>
        <div id="grpPageSelectBox" class="attach-box"></div>
      </div>

      <!-- 编辑项目分组：“绑定 Pages 项目”卡片外的下方增加“绑定服务器”卡片 -->
      <div class="form-group" style="margin-bottom:0;">
        <label>🖥️ 绑定服务器</label>
        <div id="grpServerBindCard" class="srv-bind-card" style="margin-top:0;">
          <div class="srv-bind-half">
            <div class="srv-bind-half-header" data-srv-body="grpShownSrvBody">
              <span>👁️ 已设置为“显示”的服务器 <span id="grpShownSrvCount" class="zone-badge">0</span></span>
              <span class="srv-half-arrow">▼</span>
            </div>
            <div id="grpShownSrvBody" class="srv-bind-half-body"></div>
          </div>
          <div class="srv-bind-half">
            <div class="srv-bind-half-header" data-srv-body="grpHiddenSrvBody">
              <span>🙈 已设置为“隐藏”的服务器 <span id="grpHiddenSrvCount" class="zone-badge">0</span></span>
              <span class="srv-half-arrow">▼</span>
            </div>
            <div id="grpHiddenSrvBody" class="srv-bind-half-body"></div>
          </div>
        </div>
      </div>

      <div style="display:flex; gap:10px; margin-top:18px;">
        <button type="button" id="btnSaveGroupEditor" class="btn-primary" style="flex:1; padding:10px;">保存分组</button>
        <button type="button" id="btnCancelGroupEditor" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 恢复备份弹窗 -->
  <div id="restoreModal" class="modal">
    <div class="modal-content" style="max-width: 400px;">
      <h3 style="margin-bottom:15px; font-size:16px;">📂 选择备份进行恢复</h3>
      <div class="form-group">
        <select id="backupSelect"></select>
        <small style="color:#e74c3c; display:block; margin-top:8px;">警告：恢复将覆盖当前所有配置！</small>
      </div>
      <div style="display:flex; gap:10px; margin-top:15px;">
        <button id="btnConfirmRestore" class="btn-primary" style="background:#f59e0b; flex:1;">确认恢复</button>
        <button id="btnCancelRestore" class="btn-danger" style="background:#f1f5f9; color:#475569; flex:1;">取消</button>
      </div>
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('accounts')}"></script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录</title><link rel="stylesheet" href="${getCssUrl('records')}"></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📜 部署记录")}

      <div class="toolbar-row">
        <div class="filter-group">
          <input type="text" id="recSearchInput" placeholder="搜索项目/服务器/方式...">
          <select id="recStatusFilter">
            <option value="">全部状态</option>
            <option value="success">成功</option>
            <option value="error">失败</option>
            <option value="running">进行中</option>
          </select>
          <button type="button" id="btnRefreshRecords" class="btn-primary">🔄 刷新</button>
        </div>

        <div class="page-size-bar" id="pageSizeBar">
          <button type="button" class="page-size-btn" data-size="10">10条</button>
          <button type="button" class="page-size-btn" data-size="20">20条</button>
          <button type="button" class="page-size-btn" data-size="50">50条</button>
          <button type="button" class="page-size-btn" data-size="100">100条</button>
          <button type="button" class="page-size-btn" data-size="all">全部</button>
        </div>

        <div class="export-group">
          <button type="button" id="btnExportRecordsJson" class="btn-primary" style="background:#8b5cf6;">📤 导出 JSON</button>
          <button type="button" id="btnExportRecordsXlsx" class="btn-primary" style="background:#10b981;">📊 导出 XLSX</button>
        </div>
      </div>

      <div id="recordList" class="record-list">
        <div style="text-align:center; color:#94a3b8; font-size:13px; padding:20px 0;">正在加载部署记录...</div>
      </div>

      <div id="paginationBar" class="pagination-bar" style="display:none;"></div>

      ${renderNavAndFooter("records")}
    </div>
  </div>

  ${renderCommonModals()}

  <script src="${getJsUrl('records')}"></script>
</body></html>`;
}
