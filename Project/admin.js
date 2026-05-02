const apiBase = window.location.origin;
const SESSION_KEY = "edupulse-session";
const THEME_KEY = "feedbackiq-theme";

const adminState = {
  collection: "students",
  templates: {},
  metadata: {},
  overview: null,
  records: [],
  selectedId: "",
  searchText: "",
  status: null
};

function getSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "{}");
  } catch (_error) {
    return {};
  }
}

function getFacultyToken() {
  return getSession().faculty?.token || "";
}

function setFacultySession(payload) {
  const session = getSession();
  session.faculty = { ...payload.user, token: payload.token, admin: Boolean(payload.admin) };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearFacultySession() {
  const session = getSession();
  delete session.faculty;
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function getStoredTheme() {
  return localStorage.getItem(THEME_KEY) || "dark";
}

function applyTheme(theme) {
  const nextTheme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", nextTheme);
  localStorage.setItem(THEME_KEY, nextTheme);
  const button = document.getElementById("themeToggleBtn");
  if (button) button.textContent = nextTheme === "light" ? "Sunlight" : "Moonlight";
}

async function requestJson(url, options = {}) {
  const token = getFacultyToken();
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };

  const response = await fetch(url, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.message || payload.error || `Request failed with status ${response.status}`);
  }
  if (payload && payload.success === false) {
    throw new Error(payload.message || "Request failed.");
  }
  return payload && payload.success === true ? payload.data : payload;
}

function setStatus(message, isError = false) {
  const node = document.getElementById("editorStatus");
  node.textContent = message || "";
  node.style.color = isError ? "var(--danger)" : "var(--accent)";
}

function setLoginStatus(message, isError = false) {
  const node = document.getElementById("adminLoginStatus");
  if (!node) return;
  node.textContent = message || "";
  node.style.color = isError ? "var(--danger)" : "var(--accent)";
}

function formatDateTime(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return date.toLocaleString();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function summarizeRecord(record) {
  return record.name
    || record.title
    || record.email
    || record.course
    || record.assignmentTitle
    || record.comments
    || record.comment
    || "Untitled record";
}

function secondaryRecordText(record) {
  return record.email
    || record.sectionId
    || record.studentId
    || record.facultyId
    || record.assignmentId
    || record.submissionId
    || record._id
    || record.id
    || "No secondary detail";
}

function getRecordId(record) {
  return String(record._id || record.id || "");
}

function renderNotice() {
  const node = document.getElementById("adminNotice");
  const status = adminState.status;
  const hasToken = Boolean(getFacultyToken());

  if (!status) {
    node.innerHTML = `<strong>Checking admin status...</strong><p>The page is validating backend connectivity and local faculty access.</p>`;
    return;
  }

  const messages = [];
  if (!status.enabled) {
    messages.push("Admin mode is disabled in the backend. Set ENABLE_ADMIN=true in your server environment to use CRUD actions.");
  }
  if (!hasToken) {
    messages.push("No faculty session was found in this browser. Use the Admin Access form below to unlock the studio.");
  }
  if (hasToken && !status.adminAccess) {
    messages.push(status.adminAllowlistEnabled
      ? "This faculty account is signed in, but it is not in the admin allowlist."
      : "This faculty account is signed in, but it does not currently have admin permission.");
  }
  if (status.totalRecords === 0) {
    messages.push("The database is connected but currently empty. Run the seed script if you want demo data to appear in Data Studio.");
  }

  const title = messages.length ? "Data Studio needs attention" : "Data Studio is connected";
  const body = messages.length
    ? messages.map((message) => `<p>${escapeHtml(message)}</p>`).join("")
    : `<p>Admin mode is enabled, an authorized faculty session is active, and the page is ready to manage live records.</p>`;

  node.innerHTML = `<strong>${title}</strong>${body}`;
}

function renderOverview() {
  const node = document.getElementById("overviewCards");
  const overview = adminState.overview;

  if (!overview?.collectionCards?.length) {
    node.innerHTML = "";
    return;
  }

  node.innerHTML = overview.collectionCards.map((item) => `
    <article class="overview-card ${item.status}">
      <span class="card-kicker">${escapeHtml(item.status)}</span>
      <strong>${item.value}</strong>
      <div>${escapeHtml(item.label)}</div>
      <p class="muted">${escapeHtml(item.description)}</p>
    </article>
  `).join("");

  document.getElementById("recordCountBadge").textContent = `${overview.totalRecords || 0} records`;
  document.getElementById("lastUpdatedLabel").textContent = overview.lastUpdated
    ? `Last updated ${formatDateTime(overview.lastUpdated)}`
    : "No backend writes detected yet";
}

function renderCategories(categories) {
  const categoryList = document.getElementById("categoryList");
  if (!categories?.length) {
    categoryList.innerHTML = `<article class="category-item"><strong>No feedback tags yet.</strong><p class="muted">Grade a few submissions and the backend analytics will populate this area.</p></article>`;
    return;
  }

  const max = categories[0]?.count || 1;
  categoryList.innerHTML = categories.map((item) => `
    <article class="category-item">
      <div class="category-row">
        <strong>${escapeHtml(item.label)}</strong>
        <span class="muted">${item.count}</span>
      </div>
      <div class="category-bar">
        <span style="width:${Math.max(10, Math.round((item.count / max) * 100))}%"></span>
      </div>
    </article>
  `).join("");
}

function renderActivity(items) {
  const node = document.getElementById("activityList");
  if (!items?.length) {
    node.innerHTML = `<article class="activity-item"><div><strong>No recent activity</strong><span>Save records or grade work to create an activity trail.</span></div></article>`;
    return;
  }

  node.innerHTML = items.map((item) => `
    <article class="activity-item">
      <div>
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(item.meta || "")}</span>
      </div>
      <div>
        <div class="activity-type">${escapeHtml(item.type)}</div>
        <span>${escapeHtml(item.time || "")}</span>
      </div>
    </article>
  `).join("");
}

function getFilteredRecords() {
  const query = adminState.searchText.trim().toLowerCase();
  if (!query) return adminState.records;

  return adminState.records.filter((record) => {
    const haystack = JSON.stringify(record).toLowerCase();
    return haystack.includes(query);
  });
}

function renderCollectionMeta() {
  const node = document.getElementById("collectionMeta");
  const meta = adminState.metadata[adminState.collection];
  const total = adminState.records.length;
  const filtered = getFilteredRecords().length;

  node.innerHTML = `
    <article class="collection-note">
      <strong>${escapeHtml(meta?.label || adminState.collection)}</strong>
      <span>${escapeHtml(meta?.description || "Live records from the backend collection.")}</span>
    </article>
    <article class="collection-note">
      <strong>${filtered} shown / ${total} total</strong>
      <span>${adminState.searchText ? "Filtered using your search term." : "Showing all available documents in this collection."}</span>
    </article>
  `;
}

function renderRecords() {
  const recordList = document.getElementById("recordList");
  const records = getFilteredRecords();

  if (!records.length) {
    recordList.innerHTML = `<article class="record-item"><strong>No matching records</strong><span>Try a different search, switch collections, or create a new document.</span></article>`;
    return;
  }

  recordList.innerHTML = records.map((record) => {
    const id = getRecordId(record);
    return `
      <article class="record-item ${id === adminState.selectedId ? "active" : ""}" data-id="${escapeHtml(id)}">
        <strong>${escapeHtml(summarizeRecord(record))}</strong>
        <span>${escapeHtml(secondaryRecordText(record))}</span>
      </article>
    `;
  }).join("");

  recordList.querySelectorAll(".record-item[data-id]").forEach((item) => {
    item.addEventListener("click", () => {
      const record = adminState.records.find((entry) => getRecordId(entry) === item.dataset.id);
      if (!record) return;
      adminState.selectedId = item.dataset.id;
      document.getElementById("recordEditor").value = JSON.stringify(record, null, 2);
      renderRecords();
      renderPreview(record);
      setStatus("Record loaded into the editor.");
    });
  });
}

function renderPreview(record) {
  const preview = document.getElementById("recordPreview");
  const badge = document.getElementById("selectedRecordBadge");

  if (!record) {
    badge.textContent = "No record selected";
    preview.innerHTML = `<article class="preview-card"><strong>Start from a record or template</strong><p class="muted">Pick a document from the browser or click New to load the collection template.</p></article>`;
    return;
  }

  const keys = Object.keys(record).slice(0, 8);
  badge.textContent = getRecordId(record) || "Unsaved record";
  preview.innerHTML = `
    <article class="preview-card">
      <strong>${escapeHtml(summarizeRecord(record))}</strong>
      <p class="muted">${escapeHtml(secondaryRecordText(record))}</p>
      ${keys.map((key) => `
        <div class="key-value">
          <span>${escapeHtml(key)}</span>
          <code>${escapeHtml(typeof record[key] === "object" ? JSON.stringify(record[key]) : String(record[key]))}</code>
        </div>
      `).join("")}
    </article>
  `;
}

async function loadStatus() {
  const status = await requestJson(`${apiBase}/api/admin/status`);
  adminState.status = status;
  adminState.overview = {
    ...(adminState.overview || {}),
    totalRecords: status.totalRecords || 0,
    lastUpdated: status.lastUpdated || null,
    collectionCards: [
      ["faculties", "Faculty", "Faculty account records"],
      ["students", "Students", "Student account records"],
      ["sections", "Sections", "Teaching sections and courses"],
      ["assignments", "Assignments", "Assigned work published by faculty"],
      ["submissions", "Submissions", "Student submissions collected"],
      ["assignmentFeedback", "Feedback", "Structured grading entries"],
      ["courseEvaluations", "Evaluations", "Course evaluation forms"],
      ["evaluationEntries", "Ratings", "Evaluation responses"]
    ].map(([key, label, description]) => ({
      key,
      label,
      description,
      value: status.counts?.[key] || 0,
      status: status.counts?.[key] ? "live" : "empty"
    })),
    topCategories: adminState.overview?.topCategories || [],
    recentActivity: adminState.overview?.recentActivity || []
  };

  document.getElementById("adminSource").textContent = status.source === "mongo" ? "MongoDB Live" : "Data Source";
  document.getElementById("authStatus").textContent = status.authenticated ? "Faculty session found" : "Faculty login required";
  document.getElementById("adminModeStatus").textContent = status.enabled
    ? (status.adminAccess ? "Admin mode enabled" : "Admin mode locked")
    : "Admin mode disabled";

  renderNotice();
  renderOverview();
  renderCategories(adminState.overview.topCategories);
  renderActivity(adminState.overview.recentActivity);
}

async function loadOverview() {
  const overview = await requestJson(`${apiBase}/api/admin/overview`);
  adminState.overview = overview;
  renderOverview();
  renderCategories(overview.topCategories);
  renderActivity(overview.recentActivity);
}

async function loadCollections() {
  const response = await requestJson(`${apiBase}/api/admin/collections`);
  adminState.templates = response.templates || {};
  adminState.metadata = response.metadata || {};

  const select = document.getElementById("collectionSelect");
  select.innerHTML = response.collections.map((item) => `
    <option value="${item}" ${item === adminState.collection ? "selected" : ""}>${item}</option>
  `).join("");
}

async function loadRecords() {
  const response = await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}`);
  adminState.records = response.records || [];
  adminState.selectedId = "";
  renderCollectionMeta();
  renderRecords();
  loadNewTemplate();
}

function loadNewTemplate() {
  adminState.selectedId = "";
  const template = adminState.templates[adminState.collection] || {};
  document.getElementById("recordEditor").value = JSON.stringify(template, null, 2);
  renderPreview(null);
  renderRecords();
  setStatus("Template loaded. You can create a new record now.");
}

function formatEditorJson() {
  const raw = document.getElementById("recordEditor").value;
  const payload = JSON.parse(raw || "{}");
  document.getElementById("recordEditor").value = JSON.stringify(payload, null, 2);
  setStatus("JSON formatted.");
}

async function saveRecord() {
  const raw = document.getElementById("recordEditor").value;
  const payload = JSON.parse(raw);
  const id = payload._id || adminState.selectedId;

  if (id) {
    await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    setStatus("Record updated successfully.");
  } else {
    await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    setStatus("Record created successfully.");
  }

  await refreshProtectedData();
}

async function deleteRecord() {
  const raw = document.getElementById("recordEditor").value;
  const payload = JSON.parse(raw);
  const id = payload._id || adminState.selectedId;

  if (!id) {
    throw new Error("Select an existing record before deleting.");
  }

  await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });

  setStatus("Record deleted successfully.");
  await refreshProtectedData();
}

async function refreshProtectedData() {
  await Promise.all([loadOverview(), loadRecords()]);
}

async function loginForAdmin(identifier, password) {
  return requestJson(`${apiBase}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "faculty", identifier, password })
  });
}

async function unlockAdminWorkspace() {
  await loadStatus();

  if (!adminState.status?.enabled) {
    setStatus("Admin mode is disabled on the backend.", true);
    return;
  }

  if (!adminState.status?.adminAccess) {
    setStatus("Sign in with a faculty account that has admin permission.", true);
    return;
  }

  await loadCollections();
  await refreshProtectedData();
  setStatus("Admin workspace ready.");
}

function attachEvents() {
  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    applyTheme(getStoredTheme() === "light" ? "dark" : "light");
  });

  document.getElementById("adminLoginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const identifier = document.getElementById("adminIdentifier").value.trim();
    const password = document.getElementById("adminPassword").value;

    try {
      setLoginStatus("Verifying admin access...");
      const response = await loginForAdmin(identifier, password);
      setFacultySession(response);
      await unlockAdminWorkspace();
      setLoginStatus("Admin access granted.");
    } catch (error) {
      setLoginStatus(error.message, true);
      setStatus(error.message, true);
    }
  });

  document.getElementById("adminLogoutBtn").addEventListener("click", async () => {
    clearFacultySession();
    adminState.templates = {};
    adminState.metadata = {};
    adminState.records = [];
    adminState.selectedId = "";
    setLoginStatus("Admin session cleared.");
    document.getElementById("recordList").innerHTML = "";
    document.getElementById("collectionMeta").innerHTML = "";
    renderPreview(null);
    await loadStatus();
  });

  document.getElementById("collectionSelect").addEventListener("change", async (event) => {
    adminState.collection = event.target.value;
    await loadRecords();
  });

  document.getElementById("recordSearchInput").addEventListener("input", (event) => {
    adminState.searchText = event.target.value;
    renderCollectionMeta();
    renderRecords();
  });

  document.getElementById("newRecordBtn").addEventListener("click", () => {
    loadNewTemplate();
  });

  document.getElementById("formatRecordBtn").addEventListener("click", () => {
    try {
      formatEditorJson();
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  document.getElementById("saveRecordBtn").addEventListener("click", () => {
    saveRecord().catch((error) => setStatus(error.message, true));
  });

  document.getElementById("deleteRecordBtn").addEventListener("click", () => {
    deleteRecord().catch((error) => setStatus(error.message, true));
  });
}

async function initialize() {
  applyTheme(getStoredTheme());
  attachEvents();
  renderPreview(null);
  await loadStatus();

  if (!adminState.status?.enabled) {
    setStatus("Admin mode is disabled on the backend.", true);
    return;
  }

  if (!getFacultyToken()) {
    setStatus("Use the Admin Access form to unlock collection editing.");
    return;
  }

  if (!adminState.status?.adminAccess) {
    setStatus("This faculty session is not authorized for Data Studio.", true);
    return;
  }

  await unlockAdminWorkspace();
}

initialize().catch((error) => {
  renderNotice();
  setStatus(error.message, true);
});
