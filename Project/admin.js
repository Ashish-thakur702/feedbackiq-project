const apiBase = window.location.origin;
const SESSION_KEY = "edupulse-session";

const adminState = {
  collection: "students",
  templates: {},
  records: [],
  selectedId: ""
};

async function requestJson(url, options = {}) {
  let token = "";
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || "{}");
    token = session.faculty?.token || "";
  } catch (_error) {
    token = "";
  }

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
  node.style.color = isError ? "#ff9b9b" : "#79a4ff";
}

function renderStats(counts) {
  const statsGrid = document.getElementById("statsGrid");
  statsGrid.innerHTML = Object.entries(counts).map(([label, value]) => `
    <article class="stat-tile">
      <span class="muted">${label}</span>
      <strong>${value}</strong>
    </article>
  `).join("");
}

function renderCategories(categories) {
  const categoryList = document.getElementById("categoryList");
  if (!categories.length) {
    categoryList.innerHTML = `<article class="category-item"><strong>No graded mistake tags yet.</strong></article>`;
    return;
  }

  const max = categories[0]?.count || 1;
  categoryList.innerHTML = categories.map((item) => `
    <article class="category-item">
      <div class="category-row">
        <strong>${item.label}</strong>
        <span class="muted">${item.count}</span>
      </div>
      <div class="category-bar">
        <span style="width:${Math.max(10, Math.round((item.count / max) * 100))}%"></span>
      </div>
    </article>
  `).join("");
}

function renderRecords() {
  const recordList = document.getElementById("recordList");
  recordList.innerHTML = adminState.records.map((record) => {
    const id = record._id || record.id || "";
    const title = record.name || record.email || record.course || record.assignmentTitle || record.comments || "Untitled Record";
    const subtitle = record.email || record.sectionId || record.studentId || record.facultyId || record.submissionId || id;

    return `
      <article class="record-item ${String(id) === String(adminState.selectedId) ? "active" : ""}" data-id="${id}">
        <strong>${title}</strong>
        <span>${subtitle}</span>
      </article>
    `;
  }).join("");

  recordList.querySelectorAll(".record-item").forEach((item) => {
    item.addEventListener("click", () => {
      const record = adminState.records.find((entry) => String(entry._id || entry.id) === String(item.dataset.id));
      adminState.selectedId = item.dataset.id;
      document.getElementById("recordEditor").value = JSON.stringify(record, null, 2);
      renderRecords();
    });
  });
}

async function loadOverview() {
  const overview = await requestJson(`${apiBase}/api/admin/overview`);
  document.getElementById("adminSource").textContent = overview.source === "mongo" ? "MongoDB Live" : overview.source;
  renderStats(overview.counts);
  renderCategories(overview.topCategories);
}

async function loadCollections() {
  const response = await requestJson(`${apiBase}/api/admin/collections`);
  adminState.templates = response.templates;

  const select = document.getElementById("collectionSelect");
  select.innerHTML = response.collections.map((item) => `
    <option value="${item}" ${item === adminState.collection ? "selected" : ""}>${item}</option>
  `).join("");
}

async function loadRecords() {
  const response = await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}`);
  adminState.records = response.records;
  adminState.selectedId = "";
  renderRecords();
  document.getElementById("recordEditor").value = JSON.stringify(adminState.templates[adminState.collection] || {}, null, 2);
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
    setStatus("Record updated.");
  } else {
    await requestJson(`${apiBase}/api/admin/records/${encodeURIComponent(adminState.collection)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    setStatus("Record created.");
  }

  await loadOverview();
  await loadRecords();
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

  setStatus("Record deleted.");
  await loadOverview();
  await loadRecords();
}

function loadNewTemplate() {
  adminState.selectedId = "";
  document.getElementById("recordEditor").value = JSON.stringify(adminState.templates[adminState.collection] || {}, null, 2);
  renderRecords();
  setStatus("Ready for new record.");
}

document.getElementById("collectionSelect").addEventListener("change", async (event) => {
  adminState.collection = event.target.value;
  await loadRecords();
});

document.getElementById("newRecordBtn").addEventListener("click", () => {
  loadNewTemplate();
});

document.getElementById("saveRecordBtn").addEventListener("click", () => {
  saveRecord().catch((error) => setStatus(error.message, true));
});

document.getElementById("deleteRecordBtn").addEventListener("click", () => {
  deleteRecord().catch((error) => setStatus(error.message, true));
});

Promise.all([loadCollections(), loadOverview()]).then(loadRecords).catch((error) => setStatus(error.message, true));
