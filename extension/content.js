const PROJECT_LINK = /\/projects\/(\d+)(?:\/view)?\/?(?:[?#]|$)/;
const moscowDate = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date());

function sendRuntimeMessage(message, callback) {
  try {
    const pending = chrome.runtime.sendMessage(message, callback);
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    // The extension can be reloaded while a Kwork tab is open.
  }
}

function cardFor(anchor) {
  let node = anchor;
  for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
    const text = (node.innerText || "").trim();
    if (text.length > 80 && text.length < 5000 && /(Покупатель|Предложени|Осталось|бюджет)/i.test(text)) return node;
  }
  return anchor.parentElement || anchor;
}

function scanProjects() {
  const seen = new Set();
  for (const anchor of document.querySelectorAll('a[href*="/projects/"]')) {
    const match = new URL(anchor.href, location.href).pathname.match(PROJECT_LINK);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    const title = (anchor.innerText || anchor.textContent || "").trim();
    const card = cardFor(anchor);
    const summary = (card.innerText || "").trim().slice(0, 4500);
    if (!title) continue;
    sendRuntimeMessage({ type: "discover", id: match[1], title, summary, ...budgetFromText(`${title}\n${summary}`, card) });
  }
}

if (location.pathname === "/projects" || location.pathname === "/projects/") {
  let scanTimer;
  new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanProjects, 800);
  }).observe(document.body, { childList: true, subtree: true });
}

function budgetFromText(text, card = null) {
  const desired = text.match(/(?:Желаемый\s+бюджет(?:\s+покупателя)?|Цена|Бюджет(?:\s+покупателя|\s+проекта)?)\s*:?\s*(?:до\s*:?\s*)?([\d\s.,]+)/i);
  const maximum = text.match(/(?:Допустимый(?:\s+бюджет)?|Максимальный(?:\s+бюджет)?|Максимальная\s+цена)\s*:?\s*(?:до\s*:?\s*)?([\d\s.,]+)/i);
  const number = (match) => match ? Number(match[1].replace(/\D/g, "")) || 0 : 0;
  const amountFromElement = (element) => {
    const match = (element?.innerText || element?.textContent || "").match(/\d[\d\s\u00a0.,]*/);
    return match ? Number(match[0].replace(/\D/g, "")) || 0 : 0;
  };
  const desiredElement = card?.querySelector(".wants-card__price, .want-card__price");
  const maximumElement = card?.querySelector(".wants-card__description-higher-price, .want-card__description-higher-price");
  return {
    desiredPrice: number(desired) || amountFromElement(desiredElement),
    maxPrice: number(maximum) || amountFromElement(maximumElement)
  };
}

async function captureSellerProfile() {
  const { enabled } = await chrome.storage.local.get("enabled");
  if (enabled !== true) return;
  const skillsSelector = "#app-profile > div > div.user-page-wrap > div.kw-wrapper.overflow-visible > div.user-page-head.user-col-container > div.user-col.user-col-left > div.user-col-about > div.user-skills > div.user-skills__items";
  const aboutSelector = "#app-profile > div > div.user-page-wrap > div.kw-wrapper.overflow-visible > div.user-page-head.user-col-container > div.user-col.user-col-left > div.user-col-about > div.user-about-me.m-text-left.word-break-word";
  let skillsElement;
  let aboutElement;
  for (let attempt = 0; attempt < 20; attempt++) {
    skillsElement = document.querySelector(skillsSelector) || document.querySelector("#app-profile .user-skills__items");
    aboutElement = document.querySelector(aboutSelector) || document.querySelector("#app-profile .user-about-me");
    if (skillsElement || aboutElement) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const skillsText = skillsElement?.innerText || "";
  const aboutText = aboutElement?.innerText || "";
  const profile = {
    username: decodeURIComponent(location.pathname.split("/").filter(Boolean).at(-1) || ""),
    skills: skillsText.replace(/\s+/g, " ").trim().slice(0, 2000),
    about: aboutText.replace(/\s+/g, " ").trim().slice(0, 3000)
  };
  if (!profile.skills && !profile.about) {
    console.warn("Kwork Assistant: не нашёл навыки или описание в профиле.");
    return;
  }
  const result = await chrome.runtime.sendMessage({ type: "storeSellerProfile", profile });
  if (result?.ok) console.info("Kwork Assistant: навыки профиля сохранены для генерации откликов.");
  else console.warn("Kwork Assistant: профиль не сохранён", result?.error || "нет ответа");
}

async function sendProjectDetails() {
  const match = location.pathname.match(PROJECT_LINK);
  if (!match) return;
  const { enabled, record } = await chrome.storage.local.get(["enabled", "record"]);
  if (enabled !== true) return;
  const text = (document.querySelector("main")?.innerText || document.body.innerText || "").trim();
  const title = (document.querySelector(".wants-card__header-title")?.innerText || document.querySelector("main h1")?.innerText || document.querySelector("main h2")?.innerText || document.title || "").trim();
  const budget = budgetFromText(text, document.querySelector("#app-want-page .want-card, .want-card"));
  const isQueuedForToday = record?.day === moscowDate() && record.attempted?.includes(match[1]);
  if (!isQueuedForToday) {
    const discovery = await chrome.runtime.sendMessage({
      type: "discover", id: match[1], title: title.slice(0, 500), summary: text.slice(0, 4500), sourceTab: true, ...budget
    });
    if (discovery?.queued) console.info(`Kwork Assistant: проект ${match[1]} поставлен в очередь; задержка ${Math.round(discovery.delaySeconds / 60)} мин.`);
    else if (discovery?.reason !== "duplicate") console.info(`Kwork Assistant: проект ${match[1]} не добавлен в очередь`, discovery?.reason || discovery?.error || "нет ответа");
    return;
  }
  sendRuntimeMessage({
    type: "generate", id: match[1], title: title.slice(0, 500), description: text.slice(0, 12000), ...budget
  }, (result) => {
    const error = chrome.runtime.lastError;
    if (error || !result?.ok) {
      console.warn("Kwork Assistant: отклик не подготовлен", result?.error || error?.message);
      return;
    }
    const offerButton = document.querySelector("#app-want-page > div > div.project.clearfix > div.want-card > div.want-card__informers > div.want-card__buttons > span")
      || [...document.querySelectorAll(".want-card__buttons span, .want-card__buttons a, .want-card__buttons button")]
        .find((element) => /предложить услугу/i.test(element.innerText || element.textContent || ""));
    if (offerButton && offerButton.getClientRects().length > 0) {
      console.info("Kwork Assistant: отклик подготовлен; нажимаю «Предложить услугу».");
      offerButton.click();
    } else {
      console.warn("Kwork Assistant: кнопка «Предложить услугу» не найдена; открою форму по адресу.");
    }
    setTimeout(() => {
      if (location.pathname === "/new_offer") {
        fillOffer().then((fillResult) => {
          if (!fillResult?.ok) console.warn("Kwork Assistant: автозаполнение не выполнено", fillResult?.message || "Нет результата заполнения формы.");
          else console.info("Kwork Assistant:", fillResult.message);
        }).catch((fillError) => console.error("Kwork Assistant: ошибка автозаполнения формы", fillError));
      } else if (PROJECT_LINK.test(location.pathname)) {
        location.assign(`https://kwork.ru/new_offer?project=${encodeURIComponent(match[1])}`);
      }
    }, 1400);
  });
}

function setNativeValue(element, value) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter) setter.call(element, String(value)); else element.value = String(value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function findLabelFor(element) {
  const id = element.id;
  const label = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  return `${label?.innerText || ""} ${element.getAttribute("placeholder") || ""} ${element.getAttribute("aria-label") || ""}`.toLowerCase();
}

function daysInOption(text) {
  const value = text.toLowerCase().replace(/,/g, ".");
  if (/две\s+недел/.test(value)) return 14;
  const week = value.match(/(\d+(?:\.\d+)?)\s*(?:недел|нед\.|week)/);
  if (week) return Math.round(Number(week[1]) * 7);
  const day = value.match(/(\d+)\s*(?:дн|день|дня|day)/);
  if (day) return Number(day[1]);
  const bare = value.trim().match(/^(\d+)$/);
  return bare ? Number(bare[1]) : 0;
}

async function chooseDeadline(input, days) {
  input.scrollIntoView({ block: "center" });
  input.click();
  input.focus();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 450));

  const listboxId = input.getAttribute("aria-controls");
  const listbox = listboxId ? document.getElementById(listboxId) : null;
  let options = listbox
    ? [...listbox.querySelectorAll('[role="option"], li, .vs__dropdown-option')]
    : [...document.querySelectorAll('[role="option"], .vs__dropdown-option')];
  options = [...new Set(options)].filter((option) => option.getClientRects().length > 0);

  if (!options.length) {
    setNativeValue(input, String(days));
    await new Promise((resolve) => setTimeout(resolve, 450));
    const refreshed = listboxId ? document.getElementById(listboxId) : null;
    options = refreshed
      ? [...refreshed.querySelectorAll('[role="option"], li, .vs__dropdown-option')]
      : [...document.querySelectorAll('[role="option"], .vs__dropdown-option')];
    options = [...new Set(options)].filter((option) => option.getClientRects().length > 0);
  }

  const available = options.map((option) => ({ option, days: daysInOption(option.innerText || option.textContent || "") }))
    .filter((entry) => entry.days >= 7 && entry.days <= 21);
  available.sort((a, b) => Math.abs(a.days - days) - Math.abs(b.days - days));
  if (!available.length) return false;
  available[0].option.click();
  await new Promise((resolve) => setTimeout(resolve, 200));
  return true;
}

function chooseFullPayment() {
  const selector = "#app-new-offer > div.new-offer-view\\.kw-wrapper > div > div.offer-individual.modal-individual-offer > div.offer-custom > div.offer-payment-type.mb24 > div.offer-payment-type__items > div:nth-child(1)";
  const option = document.querySelector(selector)
    || [...document.querySelectorAll(".offer-payment-type__items > div")]
      .find((element) => /целиком,?\s*когда заказ выполнен/i.test(element.innerText || element.textContent || ""));
  if (!option || option.getClientRects().length === 0) return false;
  option.scrollIntoView({ block: "center" });
  option.click();
  return true;
}

async function fillOffer() {
  const { enabled } = await chrome.storage.local.get("enabled");
  if (enabled !== true) return { ok: false, message: "Расширение выключено; автозаполнение остановлено." };
  const id = new URL(location.href).searchParams.get("project") || "";
  for (let attempt = 0; attempt < 20; attempt++) {
    if (document.querySelector('textarea[name="description"]') && document.querySelector("#offer-custom-price") && document.querySelector('input[placeholder="Срок выполнения"]') && document.querySelector('input[placeholder*="название заказа" i], textarea[placeholder*="название заказа" i], input[name*="title" i], input[id*="title" i], textarea[name="name"]')) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  const visible = (element) => element.getClientRects().length > 0;
  if (!chooseFullPayment()) {
    return { ok: false, message: "Не нашёл вариант оплаты «Целиком, когда заказ выполнен». Ничего не отправлено." };
  }
  await new Promise((resolve) => setTimeout(resolve, 300));

  const areas = [...document.querySelectorAll("textarea")].filter(visible);
  const proposalField = document.querySelector('textarea[name="description"]') || areas.find((area) => /описан|решать задачу|напишите/i.test(findLabelFor(area))) || areas[0];
  const proposalEditor = proposalField?.closest(".trumbowyg-box")?.querySelector('.trumbowyg-editor[contenteditable="true"]');
  const proposal = proposalEditor && visible(proposalEditor) ? proposalEditor : proposalField;
  const inputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')].filter(visible);
  const price = inputs.find((input) => input.id === "offer-custom-price") || inputs.find((input) => /стоимость|цена|price|₽/.test(findLabelFor(input))) || inputs.find((input) => /\d+\s*[-–]\s*\d+/.test(input.placeholder || ""));
  const titleFields = [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')].filter(visible);
  const titleContainer = document.querySelector("#app-new-offer .modal-individual-offer__name.mb8") || document.querySelector(".modal-individual-offer__name.mb8");
  const orderTitle = titleContainer?.querySelector('textarea[name="name"], input[name="name"], input[name="title"], textarea[name="title"]') || titleFields.find((field) => field.name === "name" || /название\s+заказа|order\s+title/i.test(findLabelFor(field))) || titleFields.find((field) => field.name === "title" || field.id === "order-title");
  const deadline = inputs.find((input) => input.placeholder === "Срок выполнения" || input.getAttribute("aria-controls") === "vs3__listbox") || inputs.find((input) => /срок|выполнен|deadline/i.test(findLabelFor(input)));
  if (!proposal || !price || !orderTitle || !deadline) {
    return { ok: false, message: "Не нашёл поле отклика, цену, название заказа или срок. Проверьте, что открыта форма предложения услуги." };
  }

  const priceRange = (price.placeholder || "").match(/([\d\s]+)\s*[-–]\s*([\d\s]+)/);
  const range = priceRange ? {
    min: Number(priceRange[1].replace(/\s/g, "")),
    max: Number(priceRange[2].replace(/\s/g, ""))
  } : null;
  if (!id) return { ok: false, message: "В адресе формы не найден номер проекта." };
  const saved = await chrome.runtime.sendMessage({ type: "getOffer", id });
  let offer = saved?.offer?.promptVersion === 6 ? saved.offer : null;
  if (!offer) {
    const projectCard = document.querySelector("#app-new-offer .want-card, #app-want-page .want-card, .want-card");
    const pageText = (projectCard?.innerText || document.querySelector("main")?.innerText || document.body.innerText || "").trim();
    const projectName = (projectCard?.querySelector(".wants-card__header-title")?.innerText || projectCard?.querySelector("h1")?.innerText || document.querySelector(".wants-card__header-title")?.innerText || "").replace(/\s+/g, " ").trim();
    const projectDescription = (projectCard?.querySelector(".wants-card__description-text")?.innerText || "").trim();
    if (!projectName || !projectDescription) {
      return { ok: false, message: "Не удалось прочитать название или описание проекта на этой форме." };
    }
      const budget = budgetFromText(pageText, projectCard);
      if (!budget.desiredPrice && !budget.maxPrice && Number(saved?.offer?.price) > 0) {
        budget.maxPrice = Number(saved.offer.price);
      }
    try {
      const result = await chrome.runtime.sendMessage({
        type: "previewOffer",
        projectId: id,
        title: projectName.slice(0, 500),
        description: projectDescription.slice(0, 12000),
        ...budget
      });
      if (!result?.ok || !result.offer) {
        return { ok: false, message: `Не удалось получить рабочий черновик: ${result?.error || "нет ответа от локального сервера"}` };
      }
      offer = result.offer;
    } catch (error) {
      return { ok: false, message: `Не удалось получить рабочий черновик: ${String(error)}` };
    }
  }
  const currentState = await chrome.storage.local.get("enabled");
  if (currentState.enabled !== true) return { ok: false, message: "Расширение выключено; автозаполнение остановлено." };
  if (offer.proposal.length < 150 || !offer.price || !offer.days) {
    return { ok: false, message: "Данные отклика неполные; отправка остановлена." };
  }

  if (proposal.isContentEditable) {
    proposal.textContent = offer.proposal;
    proposal.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: offer.proposal }));
    proposal.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (proposalField instanceof HTMLTextAreaElement) setNativeValue(proposalField, offer.proposal);
  const orderTitleValue = String(offer.title || "").replace(/\s+/g, " ").trim().slice(0, 70);
  if (!orderTitleValue) return { ok: false, message: "Не удалось определить название заказа. Ничего не отправлено." };
  const orderTitleEditor = orderTitle.closest(".trumbowyg-box")?.querySelector('.trumbowyg-editor[contenteditable="true"]');
  if (orderTitleEditor && visible(orderTitleEditor)) {
    orderTitleEditor.textContent = orderTitleValue;
    orderTitleEditor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: orderTitleValue }));
    orderTitleEditor.dispatchEvent(new Event("change", { bubbles: true }));
  }
  setNativeValue(orderTitle, orderTitleValue);
  setNativeValue(price, offer.price);
  const min = Number(price.min || 0);
  const max = Number(price.max || 0);
  if ((min && offer.price < min) || (max && offer.price > max)) {
    console.warn("Kwork Assistant: цена не проходит ограничения формы; отправка остановлена.");
    return { ok: false, message: "Цена не проходит ограничения формы Kwork; отклик не отправлен." };
  }
  if (range && (offer.price < range.min || offer.price > range.max)) {
    return { ok: false, message: "Цена вне диапазона формы; отправка остановлена." };
  }
  if (!await chooseDeadline(deadline, offer.days)) {
    return { ok: false, message: "Не нашёл срок 7–21 день в списке Kwork. Ничего не отправлено." };
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  return { ok: true, message: "Форма заполнена рабочим черновиком; отклик не отправлен." };
}

if (location.pathname === "/projects" || location.pathname === "/projects/") {
  scanProjects();
  if (location.pathname === "/projects") setTimeout(scanProjects, 1500);
} else if (PROJECT_LINK.test(location.pathname)) {
  sendProjectDetails().catch(() => {});
} else if (/^\/user\/[^/]+\/?$/.test(location.pathname)) {
  captureSellerProfile().catch((error) => console.warn("Kwork Assistant: ошибка чтения профиля", error));
} else if (location.pathname === "/new_offer") {
  setTimeout(() => {
    fillOffer().then((result) => {
      if (!result?.ok) console.warn("Kwork Assistant: автозаполнение не выполнено", result?.message || "Нет результата заполнения формы.");
      else console.info("Kwork Assistant:", result.message);
    }).catch((error) => console.error("Kwork Assistant: ошибка автозаполнения формы", error));
  }, 1200);
}
