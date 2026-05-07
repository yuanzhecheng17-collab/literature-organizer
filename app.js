const STORAGE_KEY = "literature-organizer-state-v3";
const OLD_KEYS = ["literature-organizer-state-v2", "literature-organizer-state-v1"];

const state = loadState();
let activeProjectId = state.activeProjectId || null;

const els = {
  projectForm: document.querySelector("#projectForm"),
  projectName: document.querySelector("#projectName"),
  projectKeywords: document.querySelector("#projectKeywords"),
  projectList: document.querySelector("#projectList"),
  activeProjectTitle: document.querySelector("#activeProjectTitle"),
  activeProjectKeywords: document.querySelector("#activeProjectKeywords"),
  saveKeywordsButton: document.querySelector("#saveKeywordsButton"),
  dropZone: document.querySelector("#dropZone"),
  pdfInput: document.querySelector("#pdfInput"),
  chooseFilesButton: document.querySelector("#chooseFilesButton"),
  autoSortButton: document.querySelector("#autoSortButton"),
  translateAllButton: document.querySelector("#translateAllButton"),
  exportExcelButton: document.querySelector("#exportExcelButton"),
  clearProjectButton: document.querySelector("#clearProjectButton"),
  deleteProjectButton: document.querySelector("#deleteProjectButton"),
  paperCount: document.querySelector("#paperCount"),
  latestDate: document.querySelector("#latestDate"),
  topKeywords: document.querySelector("#topKeywords"),
  statusText: document.querySelector("#statusText"),
  searchInput: document.querySelector("#searchInput"),
  paperTableBody: document.querySelector("#paperTableBody"),
  emptyState: document.querySelector("#emptyState"),
  projectTemplate: document.querySelector("#projectTemplate"),
  paperRowTemplate: document.querySelector("#paperRowTemplate")
};

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

els.projectForm.addEventListener("submit", handleCreateProject);
els.chooseFilesButton.addEventListener("click", () => els.pdfInput.click());
els.pdfInput.addEventListener("change", (event) => handleFiles(event.target.files));
els.searchInput.addEventListener("input", render);
els.saveKeywordsButton.addEventListener("click", saveActiveProjectKeywords);
els.autoSortButton.addEventListener("click", reclassifyAllPapers);
els.translateAllButton.addEventListener("click", translateVisibleTitles);
els.exportExcelButton.addEventListener("click", exportExcel);
els.clearProjectButton.addEventListener("click", clearCurrentView);
els.deleteProjectButton.addEventListener("click", deleteActiveProject);

["dragenter", "dragover"].forEach((eventName) => {
  els.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    els.dropZone.classList.add("is-over");
  });
});

["dragleave", "drop"].forEach((eventName) => {
  els.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    els.dropZone.classList.remove("is-over");
  });
});

els.dropZone.addEventListener("drop", (event) => {
  const files = [...event.dataTransfer.files].filter((file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"));
  handleFiles(files);
});

migrateState();
render();

function loadState() {
  const keys = [STORAGE_KEY, ...OLD_KEYS];
  for (const key of keys) {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (saved && Array.isArray(saved.projects)) {
        return saved;
      }
    } catch (error) {
      console.warn(`Unable to load ${key}.`, error);
    }
  }
  return { projects: [], unassignedPapers: [], activeProjectId: null };
}

function migrateState() {
  state.projects = Array.isArray(state.projects) ? state.projects : [];
  state.unassignedPapers = Array.isArray(state.unassignedPapers) ? state.unassignedPapers : [];
  state.projects.forEach((project) => {
    project.keywords = Array.isArray(project.keywords) ? project.keywords : [];
    project.papers = Array.isArray(project.papers) ? project.papers : [];
    project.papers.forEach((paper) => normalizePaper(paper, project.id));
  });
  state.unassignedPapers.forEach((paper) => normalizePaper(paper, ""));
  if (activeProjectId && !state.projects.some((project) => project.id === activeProjectId)) {
    activeProjectId = null;
  }
  persist();
}

function normalizePaper(paper, projectId) {
  paper.projectId = paper.projectId || projectId;
  paper.matchScore = Number(paper.matchScore || 0);
  paper.matchedKeywords = Array.isArray(paper.matchedKeywords) ? paper.matchedKeywords : [];
  paper.keywords = Array.isArray(paper.keywords) ? paper.keywords : [];
  paper.titleTranslation = paper.titleTranslation || "";
  paper.keywordTranslations = Array.isArray(paper.keywordTranslations) ? paper.keywordTranslations : [];
  paper.recommendedProjectName = paper.recommendedProjectName || suggestProjectName(paper);
  paper.searchText = paper.searchText || `${paper.title || ""} ${paper.fileName || ""} ${paper.keywords.join(" ")}`;
}

function persist() {
  state.activeProjectId = activeProjectId;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function handleCreateProject(event) {
  event.preventDefault();
  const name = els.projectName.value.trim();
  const keywords = parseKeywords(els.projectKeywords.value);
  if (!name) {
    return;
  }

  const project = createOrUpdateProject(name, keywords);
  activeProjectId = project.id;
  routeRecommendedPapersToProject(project);

  els.projectName.value = "";
  els.projectKeywords.value = "";
  persist();
  render();
}

function createOrUpdateProject(name, keywords = []) {
  const existing = state.projects.find((project) => project.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    existing.keywords = mergeKeywords(existing.keywords, keywords);
    return existing;
  }

  const project = {
    id: crypto.randomUUID(),
    name,
    keywords: mergeKeywords(keywords, [name]),
    papers: [],
    createdAt: new Date().toISOString()
  };
  state.projects.push(project);
  return project;
}

function routeRecommendedPapersToProject(project) {
  const projectKey = normalizeForMatch(project.name);
  const routed = [];
  state.unassignedPapers = state.unassignedPapers.filter((paper) => {
    if (normalizeForMatch(paper.recommendedProjectName) === projectKey) {
      paper.projectId = project.id;
      paper.matchScore = Math.max(paper.matchScore || 0, 1);
      paper.matchedKeywords = mergeKeywords(paper.matchedKeywords, project.keywords.slice(0, 3));
      project.papers.unshift(paper);
      routed.push(paper);
      return false;
    }
    return true;
  });
  if (routed.length > 0) {
    setStatus(`已创建“${project.name}”，并归入 ${routed.length} 篇推荐文献。`);
  }
}

async function handleFiles(fileList) {
  const files = [...fileList];
  if (files.length === 0) {
    return;
  }

  setStatus(`正在解析 ${files.length} 个 PDF，并自动归纳或推荐项目...`);
  els.chooseFilesButton.disabled = true;

  const routed = new Map();
  let recommended = 0;
  for (const file of files) {
    const paper = await extractPaper(file);
    const target = classifyPaper(paper);
    if (target.project && target.score > 0) {
      paper.projectId = target.project.id;
      paper.matchScore = target.score;
      paper.matchedKeywords = target.matchedKeywords;
      paper.recommendedProjectName = target.project.name;
      target.project.papers.unshift(paper);
      routed.set(target.project.name, (routed.get(target.project.name) || 0) + 1);
    } else {
      paper.projectId = "";
      paper.matchScore = 0;
      paper.matchedKeywords = [];
      paper.recommendedProjectName = suggestProjectName(paper);
      state.unassignedPapers.unshift(paper);
      recommended += 1;
    }
    persist();
    render();
  }

  els.pdfInput.value = "";
  const routedText = [...routed.entries()].map(([name, count]) => `${name} ${count} 篇`).join("；");
  const pendingText = recommended ? `待归纳 ${recommended} 篇` : "";
  setStatus(`已导入 ${files.length} 个 PDF。${[routedText, pendingText].filter(Boolean).join("；")}`);
  render();
}

async function extractPaper(file) {
  const fallbackTitle = cleanFileName(file.name);
  const base = {
    id: crypto.randomUUID(),
    projectId: "",
    fileName: file.name,
    importedAt: new Date().toISOString(),
    title: fallbackTitle,
    titleTranslation: "",
    date: "",
    keywords: [],
    keywordTranslations: [],
    searchText: fallbackTitle,
    matchScore: 0,
    matchedKeywords: [],
    recommendedProjectName: ""
  };

  if (!window.pdfjsLib) {
    const keywords = extractKeywords(fallbackTitle);
    return finishExtractedPaper(base, fallbackTitle, extractDateFromText(fallbackTitle), keywords, fallbackTitle);
  }

  try {
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const metadata = await pdf.getMetadata().catch(() => ({}));
    const pageLimit = Math.min(pdf.numPages, 5);
    const chunks = [];

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      chunks.push(content.items.map((item) => item.str).join(" "));
    }

    const text = normalizeText(chunks.join(" "));
    const info = metadata.info || {};
    const rawTitle = [info.Title, guessTitle(text), fallbackTitle].find((value) => value && value.trim());
    const title = tidyTitle(rawTitle);
    const rawDate = info.CreationDate || info.ModDate || extractDateFromText(text) || extractDateFromText(fallbackTitle);
    const keywords = extractKeywords(`${title} ${text}`);
    return finishExtractedPaper(base, title, normalizeDate(rawDate), keywords, `${title} ${fallbackTitle} ${keywords.join(" ")} ${text}`);
  } catch (error) {
    console.warn(`Unable to parse ${file.name}.`, error);
    const keywords = extractKeywords(fallbackTitle);
    return finishExtractedPaper(base, fallbackTitle, extractDateFromText(fallbackTitle), keywords, fallbackTitle);
  }
}

function finishExtractedPaper(base, title, date, keywords, searchText) {
  const titleTranslation = translateTitle(title);
  const keywordTranslations = translateKeywords(keywords);
  const paper = {
    ...base,
    title,
    titleTranslation,
    date,
    keywords,
    keywordTranslations,
    searchText: normalizeText(searchText)
  };
  paper.recommendedProjectName = suggestProjectName(paper);
  return paper;
}

function classifyPaper(paper) {
  const text = normalizeForMatch(`${paper.searchText} ${paper.title} ${paper.fileName} ${paper.keywords.join(" ")}`);
  let best = { project: null, score: 0, matchedKeywords: [] };

  state.projects.forEach((project) => {
    const terms = mergeKeywords(project.keywords, [project.name]);
    let score = 0;
    const matchedKeywords = [];

    terms.forEach((term) => {
      const normalized = normalizeForMatch(term);
      if (!normalized) {
        return;
      }
      const hits = countTermHits(text, normalized);
      if (hits > 0) {
        score += hits * Math.max(2, normalized.length);
        matchedKeywords.push(term);
      }
    });

    if (score > best.score) {
      best = { project, score, matchedKeywords };
    }
  });

  return best;
}

function suggestProjectName(paper) {
  const direct = paper.keywords.find((keyword) => keyword.length >= 2 && keyword.length <= 18);
  if (direct) {
    return titleCaseKeyword(direct);
  }

  const title = paper.title || paper.fileName || "未命名项目";
  const english = title.toLowerCase().match(/[a-z][a-z-]{3,}/g) || [];
  const chinese = title.match(/[\u4e00-\u9fa5]{2,8}/g) || [];
  const terms = [...chinese, ...english].filter((term) => !TITLE_STOP_WORDS.has(term.toLowerCase()));
  return titleCaseKeyword(terms[0] || cleanFileName(paper.fileName).slice(0, 18) || "未命名项目");
}

function titleCaseKeyword(value) {
  const text = String(value || "").trim();
  if (!/[a-z]/i.test(text)) {
    return text;
  }
  return text
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 4)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function reclassifyAllPapers() {
  const papers = getAllPapers();
  if (papers.length === 0 || state.projects.length === 0) {
    return;
  }
  if (!window.confirm(`确定要根据当前项目关键词重新归纳 ${papers.length} 篇文献吗？文献会被移动到匹配度最高的项目，未匹配文献会进入待归纳区。`)) {
    return;
  }

  state.projects.forEach((project) => {
    project.papers = [];
  });
  state.unassignedPapers = [];

  papers.forEach((paper) => {
    const target = classifyPaper(paper);
    if (target.project && target.score > 0) {
      paper.projectId = target.project.id;
      paper.matchScore = target.score;
      paper.matchedKeywords = target.matchedKeywords;
      paper.recommendedProjectName = target.project.name;
      target.project.papers.push(paper);
    } else {
      paper.projectId = "";
      paper.matchScore = 0;
      paper.matchedKeywords = [];
      paper.recommendedProjectName = suggestProjectName(paper);
      state.unassignedPapers.push(paper);
    }
  });

  persist();
  setStatus(`已重新归纳 ${papers.length} 篇文献。`);
  render();
}

function saveActiveProjectKeywords() {
  const project = getActiveProject();
  if (!project) {
    return;
  }
  project.keywords = parseKeywords(els.activeProjectKeywords.value);
  persist();
  setStatus(`已保存“${project.name}”的归纳关键词。`);
  render();
}

function deleteActiveProject() {
  const project = getActiveProject();
  if (!project) {
    return;
  }
  if (!window.confirm(`确定要删除项目“${project.name}”吗？项目中的 ${project.papers.length} 条文献记录会移入待归纳区，项目规则会被删除。`)) {
    return;
  }

  project.papers.forEach((paper) => {
    paper.projectId = "";
    paper.matchScore = 0;
    paper.matchedKeywords = [];
    paper.recommendedProjectName = suggestProjectName(paper);
    state.unassignedPapers.unshift(paper);
  });
  state.projects = state.projects.filter((item) => item.id !== project.id);
  activeProjectId = null;
  persist();
  setStatus(`已删除项目“${project.name}”，原文献已移入待归纳区。`);
  render();
}

function createProjectFromRecommendation(paperId) {
  const paper = state.unassignedPapers.find((item) => item.id === paperId);
  if (!paper) {
    return;
  }
  const projectName = paper.recommendedProjectName || suggestProjectName(paper);
  const project = createOrUpdateProject(projectName, mergeKeywords(paper.keywords.slice(0, 5), [projectName]));
  state.unassignedPapers = state.unassignedPapers.filter((item) => item.id !== paperId);
  paper.projectId = project.id;
  paper.matchScore = Math.max(paper.matchScore || 0, 1);
  paper.matchedKeywords = mergeKeywords(project.keywords, paper.keywords.slice(0, 2)).slice(0, 5);
  paper.recommendedProjectName = project.name;
  project.papers.unshift(paper);
  activeProjectId = project.id;
  persist();
  setStatus(`已创建“${project.name}”并归入《${paper.title}》。`);
  render();
}

function translateVisibleTitles() {
  const papers = getVisiblePapers();
  papers.forEach((paper) => {
    paper.titleTranslation = translateTitle(paper.title);
    paper.keywordTranslations = translateKeywords(paper.keywords);
  });
  persist();
  setStatus(`已翻译当前视图的 ${papers.length} 个标题和关键词。`);
  render();
}

function translatePaperTitle(paperId) {
  const paper = getAllPapers().find((item) => item.id === paperId);
  if (!paper) {
    return;
  }
  paper.titleTranslation = translateTitle(paper.title);
  paper.keywordTranslations = translateKeywords(paper.keywords);
  persist();
  render();
}

function translateTitle(title) {
  const text = normalizeText(title);
  if (!text) {
    return "";
  }
  return toChineseText(text, true);
}

function translateKeywords(keywords) {
  return keywords.map((keyword) => toChineseText(keyword, false)).filter(Boolean);
}

function toChineseText(text, isTitle) {
  const value = normalizeText(text);
  if (!value) {
    return "";
  }
  if (/[\u4e00-\u9fa5]/.test(value)) {
    return value;
  }

  let lowered = value.toLowerCase();
  const protectedTerms = [];
  TRANSLATION_PHRASES.forEach(([english, chinese]) => {
    const pattern = new RegExp(`\\b${escapeRegExp(english)}\\b`, "gi");
    lowered = lowered.replace(pattern, () => {
      const token = `zzterm${protectedTerms.length}zz`;
      protectedTerms.push(chinese);
      return token;
    });
  });

  const translated = lowered
    .replace(/[:：]/g, " ")
    .split(/(\s+|[-_/(),.;])/)
    .map((part) => {
      if (!part.trim() || /^[\s\-_(),.;/]+$/.test(part)) {
        return "";
      }
      const token = part.match(/^zzterm(\d+)zz$/i);
      if (token) {
        return protectedTerms[Number(token[1])] || "";
      }
      return TRANSLATION_WORDS[part] || part;
    })
    .filter(Boolean)
    .join("");

  const cleaned = translated.replace(/的的/g, "的").replace(/\s+/g, "").trim();
  if (!cleaned) {
    return isTitle ? `待人工校对：${value}` : value;
  }
  return isTitle ? polishChineseTitle(cleaned) : cleaned;
}

function polishChineseTitle(value) {
  return value
    .replace(/^关于/, "")
    .replace(/研究研究/g, "研究")
    .replace(/分析分析/g, "分析")
    .replace(/模型模型/g, "模型")
    .replace(/系统综述和荟萃分析/g, "系统综述与荟萃分析");
}

function parseKeywords(value) {
  return String(value || "")
    .split(/[,;，；、\n]/)
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0);
}

function mergeKeywords(...groups) {
  const seen = new Set();
  return groups.flat().filter((keyword) => {
    const normalized = normalizeForMatch(keyword);
    if (!normalized || seen.has(normalized)) {
      return false;
    }
    seen.add(normalized);
    return true;
  });
}

function countTermHits(text, term) {
  if (!text || !term) {
    return 0;
  }
  let hits = 0;
  let index = text.indexOf(term);
  while (index !== -1) {
    hits += 1;
    index = text.indexOf(term, index + term.length);
  }
  return hits;
}

function normalizeForMatch(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function guessTitle(text) {
  const pieces = text
    .split(/(?<=[.!?。！？])\s+|\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => line.length >= 12 && line.length <= 180)
    .filter((line) => !/^(abstract|keywords|introduction|references|摘要|关键词|引言)$/i.test(line));

  return pieces[0] || "";
}

function tidyTitle(value) {
  return normalizeText(value)
    .replace(/\s+[-|]\s+\d+$/g, "")
    .slice(0, 220)
    .trim();
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function cleanFileName(fileName) {
  return String(fileName || "").replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim();
}

function normalizeDate(rawDate) {
  const value = String(rawDate || "");
  const pdfDate = value.match(/D:(\d{4})(\d{2})?(\d{2})?/);
  if (pdfDate) {
    return [pdfDate[1], pdfDate[2], pdfDate[3]].filter(Boolean).join("-");
  }
  return extractDateFromText(value);
}

function extractDateFromText(text) {
  const value = String(text || "");
  const fullDate = value.match(/\b(19|20)\d{2}[-/.年](0?[1-9]|1[0-2])(?:[-/.月](0?[1-9]|[12]\d|3[01])日?)?\b/);
  if (fullDate) {
    return fullDate[0].replace(/[年月/.]/g, "-").replace(/日/g, "").replace(/--/g, "-");
  }
  const year = value.match(/\b(19|20)\d{2}\b/);
  return year ? year[0] : "";
}

function extractKeywords(text) {
  const value = normalizeText(text);
  const keywordSection = value.match(/(?:keywords?|关键词|关键字)\s*[:：]\s*([^.;。]{4,220})/i);
  if (keywordSection) {
    const direct = keywordSection[1]
      .split(/[,;，；、]/)
      .map((keyword) => keyword.trim())
      .filter((keyword) => keyword.length >= 2 && keyword.length <= 40)
      .slice(0, 10);
    if (direct.length > 0) {
      return direct;
    }
  }

  const englishTerms = value.toLowerCase().match(/[a-z][a-z-]{3,}/g) || [];
  const chineseTerms = value.match(/[\u4e00-\u9fa5]{2,8}/g) || [];
  const counts = new Map();

  [...englishTerms, ...chineseTerms].forEach((term) => {
    if (TITLE_STOP_WORDS.has(term) || /^\d+$/.test(term)) {
      return;
    }
    counts.set(term, (counts.get(term) || 0) + 1);
  });

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([term]) => term);
}

function getActiveProject() {
  return state.projects.find((project) => project.id === activeProjectId) || null;
}

function getAllPapers() {
  return [...state.unassignedPapers, ...state.projects.flatMap((project) => project.papers)];
}

function getVisiblePapers() {
  const project = getActiveProject();
  return project ? project.papers : state.unassignedPapers;
}

function render() {
  const project = getActiveProject();
  renderProjects();
  renderTable(project);
  renderSummary(project);
  renderControls(project);
  if (window.lucide) {
    lucide.createIcons();
  }
}

function renderProjects() {
  els.projectList.innerHTML = "";

  const pending = document.createElement("button");
  pending.className = `project-item ${activeProjectId ? "" : "active"}`;
  pending.type = "button";
  pending.innerHTML = `<span class="project-meta"><span class="project-name">待归纳文献</span><span class="project-rules">推荐项目名</span></span><span class="project-count">${state.unassignedPapers.length} 篇</span>`;
  pending.addEventListener("click", () => {
    activeProjectId = null;
    persist();
    render();
  });
  els.projectList.append(pending);

  state.projects.forEach((project) => {
    const node = els.projectTemplate.content.firstElementChild.cloneNode(true);
    node.classList.toggle("active", project.id === activeProjectId);
    node.querySelector(".project-name").textContent = project.name;
    node.querySelector(".project-rules").textContent = project.keywords.length ? project.keywords.join("，") : "未设置关键词";
    node.querySelector(".project-count").textContent = `${project.papers.length} 篇`;
    node.addEventListener("click", () => {
      activeProjectId = project.id;
      persist();
      render();
    });
    els.projectList.append(node);
  });
}

function renderTable(project) {
  els.paperTableBody.innerHTML = "";
  const query = els.searchInput.value.trim().toLowerCase();
  const papers = project ? project.papers : state.unassignedPapers;
  const filtered = papers.filter((paper) => {
    const haystack = `${paper.title} ${paper.titleTranslation} ${paper.fileName} ${paper.keywords.join(" ")} ${paper.keywordTranslations.join(" ")} ${paper.matchedKeywords.join(" ")} ${paper.recommendedProjectName}`.toLowerCase();
    return haystack.includes(query);
  });

  filtered.forEach((paper) => {
    const row = els.paperRowTemplate.content.firstElementChild.cloneNode(true);
    row.querySelector(".paper-project").textContent = project ? project.name : "待归纳";
    row.querySelector(".paper-title").textContent = paper.title || "未识别标题";
    row.querySelector(".paper-translation").textContent = paper.titleTranslation || "-";
    row.querySelector(".paper-date").textContent = paper.date || "-";
    row.querySelector(".paper-keywords").textContent = paper.keywords.length ? paper.keywords.join("；") : "-";
    row.querySelector(".paper-keyword-translations").textContent = paper.keywordTranslations.length ? paper.keywordTranslations.join("；") : "-";
    row.querySelector(".paper-match").textContent = project
      ? (paper.matchedKeywords.length ? paper.matchedKeywords.join("；") : "按项目归入")
      : `推荐：${paper.recommendedProjectName || suggestProjectName(paper)}`;
    row.querySelector(".paper-file").textContent = paper.fileName;
    row.querySelector(".translate-paper").addEventListener("click", () => translatePaperTitle(paper.id));
    const createButton = row.querySelector(".create-project");
    createButton.hidden = Boolean(project);
    createButton.addEventListener("click", () => createProjectFromRecommendation(paper.id));
    row.querySelector(".remove-paper").addEventListener("click", () => removePaper(paper.id));
    els.paperTableBody.append(row);
  });

  els.emptyState.classList.toggle("visible", filtered.length === 0);
}

function renderSummary(project) {
  const papers = project ? project.papers : state.unassignedPapers;
  els.activeProjectTitle.textContent = project ? project.name : "待归纳文献";
  els.activeProjectKeywords.value = project ? project.keywords.join("，") : "";
  els.paperCount.textContent = papers.length;
  els.latestDate.textContent = findLatestDate(papers) || "-";
  els.topKeywords.textContent = summarizeKeywords(papers) || "-";
}

function renderControls(project) {
  const hasPapers = getAllPapers().length > 0;
  const visiblePapers = getVisiblePapers();
  els.chooseFilesButton.disabled = false;
  els.saveKeywordsButton.disabled = !project;
  els.activeProjectKeywords.disabled = !project;
  els.autoSortButton.disabled = !hasPapers || state.projects.length === 0;
  els.translateAllButton.disabled = visiblePapers.length === 0;
  els.exportExcelButton.disabled = !hasPapers;
  els.clearProjectButton.disabled = visiblePapers.length === 0;
  els.deleteProjectButton.disabled = !project;
  if (!project && state.unassignedPapers.length === 0) {
    setStatus("可直接导入 PDF，系统会自动归纳或推荐项目名。");
  } else if (project && project.papers.length === 0) {
    setStatus("导入 PDF 后，系统会按项目关键词自动归纳。");
  }
}

function setStatus(text) {
  els.statusText.textContent = text;
}

function removePaper(paperId) {
  const project = getActiveProject();
  const list = project ? project.papers : state.unassignedPapers;
  const paper = list.find((item) => item.id === paperId);
  if (!paper || !window.confirm(`确定要删除《${paper.title || paper.fileName}》吗？此操作会移除表格中的文献记录。`)) {
    return;
  }
  if (project) {
    project.papers = project.papers.filter((item) => item.id !== paperId);
  } else {
    state.unassignedPapers = state.unassignedPapers.filter((item) => item.id !== paperId);
  }
  persist();
  render();
}

function clearCurrentView() {
  const project = getActiveProject();
  const papers = getVisiblePapers();
  if (papers.length === 0) {
    return;
  }
  const name = project ? `项目“${project.name}”` : "待归纳区";
  if (!window.confirm(`确定要清空${name}中的 ${papers.length} 条文献记录吗？`)) {
    return;
  }
  if (project) {
    project.papers = [];
  } else {
    state.unassignedPapers = [];
  }
  persist();
  render();
}

function findLatestDate(papers) {
  const dates = papers
    .map((paper) => paper.date)
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a));
  return dates[0] || "";
}

function summarizeKeywords(papers) {
  const counts = new Map();
  papers.flatMap((paper) => paper.keywords).forEach((keyword) => {
    counts.set(keyword, (counts.get(keyword) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([keyword]) => keyword)
    .join("；");
}

function exportExcel() {
  const rows = [
    ...state.unassignedPapers.map((paper) => paperToRow(paper, "待归纳")),
    ...state.projects.flatMap((project) => project.papers.map((paper) => paperToRow(paper, project.name)))
  ];

  if (rows.length === 0) {
    return;
  }

  if (!window.XLSX) {
    exportCsvFallback(rows);
    setStatus("Excel 组件未加载，已改为导出 CSV。");
    return;
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), "全部文献");
  if (state.unassignedPapers.length > 0) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(state.unassignedPapers.map((paper) => paperToRow(paper, "待归纳"))), "待归纳");
  }

  state.projects.forEach((project) => {
    if (project.papers.length === 0) {
      return;
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(project.papers.map((paper) => paperToRow(paper, project.name))), sanitizeSheetName(project.name));
  });

  XLSX.writeFile(workbook, `文献归纳表-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function paperToRow(paper, projectName) {
  return {
    项目名称: projectName,
    推荐项目名: paper.recommendedProjectName || "",
    文献标题: paper.title,
    中文标题: paper.titleTranslation || "",
    日期: paper.date || "",
    提取关键词: paper.keywords.join("; "),
    关键词译名: paper.keywordTranslations.join("; "),
    匹配规则: paper.matchedKeywords.join("; "),
    匹配得分: paper.matchScore || 0,
    文件名: paper.fileName,
    导入时间: formatDateTime(paper.importedAt)
  };
}

function exportCsvFallback(rows) {
  const headers = Object.keys(rows[0]);
  const csv = [headers, ...rows.map((row) => headers.map((header) => row[header]))]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\n");
  const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `文献归纳表-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function escapeCsvCell(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function sanitizeSheetName(name) {
  return String(name || "项目").replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "项目";
}

function formatDateTime(value) {
  if (!value) {
    return "";
  }
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const TITLE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "was", "were", "have", "has", "using", "into",
  "study", "paper", "result", "results", "method", "methods", "analysis", "based", "model", "models", "data",
  "research", "article", "background", "objective", "conclusion", "conclusions", "effect", "effects",
  "研究", "本文", "方法", "结果", "分析", "基于", "模型", "数据", "可以", "一种", "以及", "通过", "进行", "影响", "摘要", "目的", "结论"
]);

const TRANSLATION_PHRASES = [
  ["randomized controlled trial", "随机对照试验"],
  ["systematic review", "系统综述"],
  ["meta-analysis", "荟萃分析"],
  ["large language model", "大语言模型"],
  ["natural language processing", "自然语言处理"],
  ["artificial intelligence", "人工智能"],
  ["machine learning", "机器学习"],
  ["deep learning", "深度学习"],
  ["neural network", "神经网络"],
  ["convolutional neural network", "卷积神经网络"],
  ["recurrent neural network", "循环神经网络"],
  ["computer vision", "计算机视觉"],
  ["language model", "语言模型"],
  ["knowledge graph", "知识图谱"],
  ["reinforcement learning", "强化学习"],
  ["transfer learning", "迁移学习"],
  ["federated learning", "联邦学习"],
  ["support vector machine", "支持向量机"],
  ["decision tree", "决策树"],
  ["random forest", "随机森林"],
  ["immune checkpoint inhibitor", "免疫检查点抑制剂"],
  ["immune checkpoint", "免疫检查点"],
  ["pd-1", "PD-1"],
  ["pd-l1", "PD-L1"],
  ["t cell", "T细胞"],
  ["b cell", "B细胞"],
  ["tumor microenvironment", "肿瘤微环境"],
  ["overall survival", "总生存期"],
  ["progression-free survival", "无进展生存期"],
  ["adverse event", "不良事件"],
  ["quality of life", "生活质量"],
  ["public health", "公共卫生"],
  ["risk factor", "危险因素"],
  ["case study", "案例研究"],
  ["cohort study", "队列研究"],
  ["cross-sectional study", "横断面研究"],
  ["real-world evidence", "真实世界证据"],
  ["clinical trial", "临床试验"],
  ["evidence-based", "循证"],
  ["bibliometric analysis", "文献计量分析"],
  ["scoping review", "范围综述"],
  ["cancer", "癌症"],
  ["tumor", "肿瘤"],
  ["immunotherapy", "免疫治疗"],
  ["therapy", "治疗"],
  ["diagnosis", "诊断"],
  ["clinical", "临床"],
  ["biomarker", "生物标志物"],
  ["gene", "基因"],
  ["protein", "蛋白质"],
  ["cell", "细胞"],
  ["disease", "疾病"],
  ["risk", "风险"],
  ["prediction", "预测"],
  ["classification", "分类"],
  ["optimization", "优化"],
  ["performance", "性能"],
  ["evaluation", "评估"],
  ["application", "应用"],
  ["development", "发展"],
  ["mechanism", "机制"],
  ["effect", "作用"],
  ["review", "综述"]
];

const TRANSLATION_WORDS = {
  a: "",
  an: "",
  the: "",
  of: "的",
  in: "中",
  on: "关于",
  for: "用于",
  and: "与",
  or: "或",
  with: "结合",
  without: "不含",
  from: "来自",
  by: "通过",
  using: "利用",
  based: "基于",
  among: "在",
  between: "之间",
  via: "通过",
  toward: "面向",
  towards: "面向",
  study: "研究",
  studies: "研究",
  research: "研究",
  paper: "论文",
  article: "论文",
  method: "方法",
  methods: "方法",
  approach: "方法",
  approaches: "方法",
  model: "模型",
  models: "模型",
  system: "系统",
  systems: "系统",
  framework: "框架",
  algorithm: "算法",
  algorithms: "算法",
  data: "数据",
  dataset: "数据集",
  datasets: "数据集",
  analysis: "分析",
  analyses: "分析",
  evaluation: "评估",
  assessment: "评估",
  prediction: "预测",
  detection: "检测",
  diagnosis: "诊断",
  classification: "分类",
  segmentation: "分割",
  recognition: "识别",
  extraction: "提取",
  generation: "生成",
  optimization: "优化",
  design: "设计",
  development: "开发",
  application: "应用",
  applications: "应用",
  effect: "影响",
  effects: "影响",
  impact: "影响",
  impacts: "影响",
  factor: "因素",
  factors: "因素",
  risk: "风险",
  performance: "性能",
  accuracy: "准确性",
  efficiency: "效率",
  robust: "鲁棒",
  robustess: "鲁棒性",
  reliability: "可靠性",
  safety: "安全性",
  quality: "质量",
  management: "管理",
  treatment: "治疗",
  therapy: "治疗",
  intervention: "干预",
  prevention: "预防",
  disease: "疾病",
  diseases: "疾病",
  patient: "患者",
  patients: "患者",
  clinical: "临床",
  medical: "医学",
  health: "健康",
  healthcare: "医疗保健",
  cancer: "癌症",
  tumor: "肿瘤",
  immune: "免疫",
  cell: "细胞",
  cells: "细胞",
  gene: "基因",
  genes: "基因",
  protein: "蛋白质",
  molecular: "分子",
  mechanism: "机制",
  mechanisms: "机制",
  network: "网络",
  networks: "网络",
  image: "图像",
  images: "图像",
  imaging: "成像",
  text: "文本",
  semantic: "语义",
  knowledge: "知识",
  review: "综述",
  survey: "综述",
  trial: "试验",
  trials: "试验",
  cohort: "队列",
  randomized: "随机",
  controlled: "对照",
  prospective: "前瞻性",
  retrospective: "回顾性",
  comparative: "比较",
  association: "关联",
  correlation: "相关性",
  prevalence: "患病率",
  incidence: "发病率",
  mortality: "死亡率",
  survival: "生存",
  outcomes: "结局",
  outcome: "结局",
  evidence: "证据",
  education: "教育",
  learning: "学习",
  teaching: "教学",
  student: "学生",
  students: "学生",
  teacher: "教师",
  teachers: "教师",
  policy: "政策",
  economic: "经济",
  social: "社会",
  environmental: "环境",
  sustainable: "可持续",
  sustainability: "可持续性"
};
