const API = "http://127.0.0.1:8080";
const REFRESH_ALARM = "kwork-refresh-projects";
const OFFER_PROMPT_VERSION = 5;
let cachedKeywords = null;
let minimumProjectBudget = 2000;
let keywordsLoadedAt = 0;
let keywordsRequest = null;

const dateKey = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date());
const projectAlarm = (id) => `kwork-project-${id}`;

async function getRecord() {
  const { record } = await chrome.storage.local.get("record");
  const today = dateKey();
  if (!record || record.day !== today) {
    const fresh = { day: today, attempted: [], queued: {}, offers: {} };
    await chrome.storage.local.set({ record: fresh });
    return fresh;
  }
  return record;
}

async function saveRecord(record) {
  await chrome.storage.local.set({ record });
}

async function isEnabled() {
  const { enabled } = await chrome.storage.local.get("enabled");
  return enabled === true;
}

async function requestOffer(input) {
  const { sellerProfileContext } = await chrome.storage.local.get("sellerProfileContext");
  const response = await fetch(`${API}/automation/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: String(input.projectId || ""),
      title: String(input.title || "").slice(0, 500),
      description: String(input.description || "").slice(0, 12000),
      desiredPrice: Number(input.desiredPrice || 0),
      maxPrice: Number(input.maxPrice || 0),
      profileSkills: String(sellerProfileContext?.skills || "").slice(0, 2000),
      profileAbout: String(sellerProfileContext?.about || "").slice(0, 3000)
    })
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

async function getProjectKeywords() {
  if (cachedKeywords && Date.now() - keywordsLoadedAt < 5 * 60 * 1000) return cachedKeywords;
  if (!keywordsRequest) {
    keywordsRequest = fetch(`${API}/automation/settings`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`settings HTTP ${response.status}`);
        const settings = await response.json();
        cachedKeywords = Array.isArray(settings.projectKeywords) ? settings.projectKeywords.map((item) => String(item).toLowerCase()) : [];
        const configuredMinimum = Number(settings.minimumProjectBudget);
        minimumProjectBudget = Number.isFinite(configuredMinimum) && configuredMinimum >= 0 ? Math.floor(configuredMinimum) : 2000;
        keywordsLoadedAt = Date.now();
        return cachedKeywords;
      })
      .finally(() => { keywordsRequest = null; });
  }
  return keywordsRequest;
}

function matchesProject(title, summary, keywords) {
  if (!keywords.length || keywords.includes("*")) return true;
  const text = `${title || ""} ${summary || ""}`.toLocaleLowerCase("ru");
  return keywords.some((keyword) => text.includes(keyword));
}

async function ensureRefreshAlarm() {
  if (await isEnabled()) {
    const current = await chrome.alarms.get(REFRESH_ALARM);
    if (!current || current.periodInMinutes !== 2) {
      await chrome.alarms.clear(REFRESH_ALARM);
      await chrome.alarms.create(REFRESH_ALARM, { delayInMinutes: 2, periodInMinutes: 2 });
    }
  } else {
    await chrome.alarms.clear(REFRESH_ALARM);
  }
}

async function restoreProjectAlarms() {
  const record = await getRecord();
  for (const [id, project] of Object.entries(record.queued)) {
    const alarm = await chrome.alarms.get(projectAlarm(id));
    if (!alarm) await chrome.alarms.create(projectAlarm(id), { when: Math.max(Date.now(), project.dueAt || Date.now()) });
  }
}

chrome.runtime.onInstalled.addListener(() => Promise.all([ensureRefreshAlarm(), restoreProjectAlarms()]));
chrome.runtime.onStartup.addListener(() => Promise.all([ensureRefreshAlarm(), restoreProjectAlarms()]));

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === REFRESH_ALARM) {
    if (!(await isEnabled())) return;
    const tabs = await chrome.tabs.query({ url: ["https://kwork.ru/projects*", "https://www.kwork.ru/projects*"] });
    for (const tab of tabs) if (tab.id != null) await chrome.tabs.reload(tab.id);
    return;
  }

  if (!alarm.name.startsWith("kwork-project-")) return;
  const id = alarm.name.slice("kwork-project-".length);
  const record = await getRecord();
  const project = record.queued[id];
  if (!project || !(await isEnabled())) return;
  delete record.queued[id];
  record.attempted.push(id);
  await saveRecord(record);
  let reusedTab = false;
  if (Number.isInteger(project.sourceTabId)) {
    try {
      const sourceTab = await chrome.tabs.get(project.sourceTabId);
      const sourceURL = new URL(sourceTab.url || "");
      if (["kwork.ru", "www.kwork.ru"].includes(sourceURL.hostname) && sourceURL.pathname === `/projects/${id}/view`) {
        await chrome.tabs.reload(sourceTab.id);
        reusedTab = true;
      }
    } catch {
      // The original project tab may have been closed.
    }
  }
  if (!reusedTab) await chrome.tabs.create({ url: project.url, active: false });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "storeSellerProfile") {
    (async () => {
      if (!(await isEnabled())) throw new Error("включите расширение перед чтением профиля");
      const tabURL = new URL(sender.tab?.url || "");
      const username = String(message.profile?.username || "").trim();
      if (!["kwork.ru", "www.kwork.ru"].includes(tabURL.hostname) || !/^\/user\/[^/]+\/?$/.test(tabURL.pathname)) {
        throw new Error("страница не распознана как профиль Kwork");
      }
      if (!username || username.length > 100) throw new Error("не удалось определить имя профиля");
      const profile = {
        username,
        skills: String(message.profile?.skills || "").replace(/\s+/g, " ").trim().slice(0, 2000),
        about: String(message.profile?.about || "").replace(/\s+/g, " ").trim().slice(0, 3000),
        savedAt: Date.now()
      };
      if (!profile.skills && !profile.about) throw new Error("в профиле нет данных о навыках");
      const { sellerProfileContext } = await chrome.storage.local.get("sellerProfileContext");
      if (sellerProfileContext?.username && sellerProfileContext.username !== profile.username) {
        throw new Error("профиль не совпадает с ранее сохранённым профилем продавца");
      }
      await chrome.storage.local.set({ sellerProfileContext: profile });
      return { ok: true };
    })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message?.type === "status") {
    Promise.all([isEnabled(), getRecord()]).then(([enabled, record]) => {
      sendResponse({ enabled, attempted: record.attempted.length, queued: Object.keys(record.queued).length, day: record.day });
    });
    return true;
  }

  if (message?.type === "toggle") {
    chrome.storage.local.set({ enabled: message.enabled === true }).then(async () => {
      await ensureRefreshAlarm();
      if (message.enabled === true) await restoreProjectAlarms();
      sendResponse({ enabled: message.enabled === true });
    });
    return true;
  }

  if (message?.type === "discover") {
    (async () => {
      if (!(await isEnabled())) return { queued: false, reason: "stopped" };
      const keywords = await getProjectKeywords();
      if (!matchesProject(message.title, message.summary, keywords)) return { queued: false, reason: "filtered" };
      const desiredPrice = Number(message.desiredPrice) || 0;
      const maxPrice = Number(message.maxPrice) || 0;
      const offerBudget = desiredPrice || maxPrice;
      if (offerBudget > 0 && offerBudget < minimumProjectBudget) return { queued: false, reason: `budget below ${minimumProjectBudget} RUB` };
      const id = String(message.id || "");
      if (!/^\d+$/.test(id)) return { queued: false, reason: "invalid id" };
      const record = await getRecord();
      if (record.attempted.includes(id) || record.queued[id]) return { queued: false, reason: "duplicate" };
      const seconds = 60;
      record.queued[id] = {
        url: `https://kwork.ru/projects/${id}/view`,
        title: String(message.title || "").slice(0, 500),
        sourceTabId: message.sourceTab === true && Number.isInteger(sender.tab?.id) ? sender.tab.id : null,
        queuedAt: Date.now(),
        dueAt: Date.now() + seconds * 1000
      };
      await saveRecord(record);
      await chrome.alarms.create(projectAlarm(id), { when: Date.now() + seconds * 1000 });
      return { queued: true, delaySeconds: seconds };
    })().then(sendResponse).catch((error) => sendResponse({ queued: false, error: String(error) }));
    return true;
  }

  if (message?.type === "generate") {
    (async () => {
      const id = String(message.id || "");
      const record = await getRecord();
      if (!record.attempted.includes(id)) throw new Error("Project is not in the active queue");
      const offer = await requestOffer({ ...message, projectId: id });
      record.offers[id] = {
        ...offer,
        title: String(message.title || "").replace(/\s+/g, " ").trim().slice(0, 70),
        promptVersion: OFFER_PROMPT_VERSION
      };
      await saveRecord(record);
      return offer;
    })().then((offer) => {
      sendResponse({ ok: true, offer });
    }).catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message?.type === "previewOffer") {
    requestOffer(message).then((offer) => {
      sendResponse({ ok: true, offer: { ...offer, title: String(message.title || "").replace(/\s+/g, " ").trim().slice(0, 70) } });
    }).catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message?.type === "getOffer") {
    getRecord().then((record) => sendResponse({ offer: record.offers[String(message.id || "")] || null }));
    return true;
  }

});
