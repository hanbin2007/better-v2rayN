/* eslint-disable */
// One-shot helper to merge the new `local.*` i18n keys for the dashboard
// scaffolding into every locale's dashboard.json. Idempotent: existing keys
// are preserved (deep-merge only fills missing keys).
const fs = require("fs");
const path = require("path");

const en = {
  nav: { live: "Live", geo: "Geo" },
  range: { custom: "Custom", from: "From", to: "To", apply: "Apply", cancel: "Cancel" },
  live: {
    title: "Live network",
    placeholder: "Real-time speed gauges and active connections will appear here.",
    paused: "Live updates paused (tab in background)",
    barTooltip: "↓ {{down}} · ↑ {{up}} · {{count}} active",
    down: "Download",
    up: "Upload",
    active: "Active connections",
    age: "Age",
    open: "Open live view",
  },
  geo: {
    title: "Geo intelligence",
    placeholder: "A world map and per-country traffic ranking will appear here.",
    unknown: "Unknown",
    colCountry: "Country",
    colTraffic: "Traffic",
    colShare: "Share",
    colDests: "Destinations",
  },
  insights: {
    title: "Insights",
    busiestHour: "Busiest hour",
    busiestHourValue: "{{hour}}:00 · {{bytes}}",
    topApp: "Top app",
    newDests: "New destinations today",
    noInsights: "Not enough data for insights yet.",
  },
  drawer: {
    app: "Application",
    dest: "Destination",
    split: "Proxy / Direct",
    trend: "Traffic trend",
    total: "Total",
    relatedDests: "Top destinations",
    relatedApps: "Top apps",
    windowFrom: "Window from",
    windowTo: "Window to",
  },
  compare: {
    vsYesterday: "vs yesterday",
    up: "↑ {{value}}",
    down: "↓ {{value}}",
    flat: "No change",
  },
};

const zhCN = {
  nav: { live: "实时", geo: "地理" },
  range: { custom: "自定义", from: "起始", to: "结束", apply: "应用", cancel: "取消" },
  live: {
    title: "实时网络",
    placeholder: "实时速率仪表与活动连接将显示在此处。",
    paused: "已暂停实时更新(标签页在后台)",
    barTooltip: "↓ {{down}} · ↑ {{up}} · {{count}} 活动",
    down: "下载",
    up: "上传",
    active: "活动连接",
    age: "存活时长",
    open: "打开实时视图",
  },
  geo: {
    title: "地理情报",
    placeholder: "世界地图与各国流量排行将显示在此处。",
    unknown: "未知",
    colCountry: "国家/地区",
    colTraffic: "流量",
    colShare: "占比",
    colDests: "目标数",
  },
  insights: {
    title: "洞察",
    busiestHour: "最忙时段",
    busiestHourValue: "{{hour}}:00 · {{bytes}}",
    topApp: "最大消耗应用",
    newDests: "今日新出现目标",
    noInsights: "数据尚不足以生成洞察。",
  },
  drawer: {
    app: "应用",
    dest: "目标地址",
    split: "代理 / 直连",
    trend: "流量趋势",
    total: "合计",
    relatedDests: "热门目标",
    relatedApps: "热门应用",
    windowFrom: "窗口起始",
    windowTo: "窗口结束",
  },
  compare: {
    vsYesterday: "对比昨天",
    up: "↑ {{value}}",
    down: "↓ {{value}}",
    flat: "无变化",
  },
};

const zhTW = {
  nav: { live: "即時", geo: "地理" },
  range: { custom: "自訂", from: "起始", to: "結束", apply: "套用", cancel: "取消" },
  live: {
    title: "即時網路",
    placeholder: "即時速率儀表與活動連線將顯示於此。",
    paused: "已暫停即時更新(分頁在背景)",
    barTooltip: "↓ {{down}} · ↑ {{up}} · {{count}} 活動",
    down: "下載",
    up: "上傳",
    active: "活動連線",
    age: "存活時間",
    open: "開啟即時檢視",
  },
  geo: {
    title: "地理情報",
    placeholder: "世界地圖與各國流量排行將顯示於此。",
    unknown: "未知",
    colCountry: "國家/地區",
    colTraffic: "流量",
    colShare: "佔比",
    colDests: "目標數",
  },
  insights: {
    title: "洞察",
    busiestHour: "最忙時段",
    busiestHourValue: "{{hour}}:00 · {{bytes}}",
    topApp: "最大消耗應用",
    newDests: "今日新出現目標",
    noInsights: "資料尚不足以產生洞察。",
  },
  drawer: {
    app: "應用",
    dest: "目標位址",
    split: "代理 / 直連",
    trend: "流量趨勢",
    total: "合計",
    relatedDests: "熱門目標",
    relatedApps: "熱門應用",
    windowFrom: "視窗起始",
    windowTo: "視窗結束",
  },
  compare: {
    vsYesterday: "對比昨天",
    up: "↑ {{value}}",
    down: "↓ {{value}}",
    flat: "無變化",
  },
};

const byLocale = { "zh-CN": zhCN, "zh-TW": zhTW };

// Deep-merge: only fill keys missing in `target`. Returns whether anything changed.
function fillMissing(target, source) {
  let changed = false;
  for (const k of Object.keys(source)) {
    if (typeof source[k] === "object" && source[k] !== null) {
      if (typeof target[k] !== "object" || target[k] === null) {
        target[k] = {};
        changed = true;
      }
      if (fillMissing(target[k], source[k])) changed = true;
    } else if (!(k in target)) {
      target[k] = source[k];
      changed = true;
    }
  }
  return changed;
}

const roots = [path.join(__dirname, "..", "public", "locales"), path.join(__dirname, "..", "build", "locales")];

let total = 0;
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  for (const locale of fs.readdirSync(root)) {
    const file = path.join(root, locale, "dashboard.json");
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!json.local) json.local = {};
    // Apply locale-specific translations first (so they win), then backfill any
    // remaining gaps with the English defaults. `fillMissing` never overwrites.
    let changed = false;
    const localized = byLocale[locale];
    if (localized && fillMissing(json.local, localized)) changed = true;
    if (fillMissing(json.local, en)) changed = true;
    if (changed) {
      fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
      total++;
      console.log("updated", path.relative(path.join(__dirname, ".."), file));
    }
  }
}
console.log("done; files updated:", total);
