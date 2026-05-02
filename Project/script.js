const apiBase = window.location.origin;
const SESSION_KEY = "edupulse-session";
const THEME_KEY = "feedbackiq-theme";
const REQUEST_TIMEOUT_MS = 15000;

const state = {
  facultySession: null,
  studentSession: null,
  facultyDashboard: null,
  studentReport: null
};

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function getStoredTheme() {
  return localStorage.getItem(THEME_KEY) || "dark";
}

function applyTheme(theme) {
  const nextTheme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", nextTheme);
  localStorage.setItem(THEME_KEY, nextTheme);

  const button = document.getElementById("themeToggleFab");
  if (button) button.textContent = nextTheme === "light" ? "Sunlight" : "Moonlight";
}

function initializeThemeToggle() {
  applyTheme(getStoredTheme());

  let button = document.getElementById("themeToggleFab");
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.id = "themeToggleFab";
    button.className = "theme-fab";
    document.body.appendChild(button);
  }

  applyTheme(getStoredTheme());
  button.addEventListener("click", () => {
    applyTheme(getStoredTheme() === "light" ? "dark" : "light");
  });
}

function getSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "{}");
  } catch (_error) {
    return {};
  }
}

function setSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearRoleSession(role) {
  const current = getSession();
  delete current[role];
  setSession(current);
}

async function requestJson(url, options = {}) {
  const session = getSession();
  const { authRole = "", headers: optionHeaders = {}, ...fetchOptions } = options;
  const token = authRole === "faculty"
    ? (session.faculty?.token || "")
    : authRole === "student"
      ? (session.student?.token || "")
      : pathname.endsWith("student.html")
        ? (session.student?.token || session.faculty?.token || "")
        : pathname.endsWith("faculty.html")
          ? (session.faculty?.token || session.student?.token || "")
          : (session.faculty?.token || session.student?.token || "");
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...optionHeaders
  };
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, { ...fetchOptions, headers, signal: controller.signal });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.message || payload.error || `Request failed with status ${response.status}`);
    }

    if (payload && payload.success === false) {
      throw new Error(payload.message || "Request failed.");
    }

    return payload && payload.success === true ? payload.data : payload;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("The server is taking too long to respond. Please try again.");
    }
    if (error instanceof TypeError) {
      throw new Error("Unable to reach the server. Check that the backend is running and try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function initials(name = "") {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "EP";
}

function setMessage(id, text, isError = false) {
  const element = document.getElementById(id);
  if (!element) return;
  element.textContent = text || "";
  element.classList.toggle("error-text", Boolean(isError));
}

function setSourceBadge(id, source) {
  const badge = document.getElementById(id);
  if (!badge) return;
  badge.textContent = source === "mongo" ? "MongoDB Live Data" : "Data Source Unavailable";
}

function formatShortDate(value) {
  if (!value) return "Unknown date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleString();
}

function setButtonBusy(button, busy, label = "") {
  if (!button) return;
  if (!button.dataset.defaultLabel) button.dataset.defaultLabel = button.textContent;
  button.disabled = Boolean(busy);
  button.textContent = busy ? label : button.dataset.defaultLabel;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function safeUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";

  try {
    const resolved = new URL(raw, window.location.origin);
    if (!["http:", "https:"].includes(resolved.protocol)) return "";
    return resolved.origin === window.location.origin
      ? `${resolved.pathname}${resolved.search}${resolved.hash}`
      : resolved.href;
  } catch (_error) {
    return "";
  }
}

function formatDueDate(value) {
  if (!value) return "No due date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No due date";
  return date.toLocaleString();
}

function validateFileSize(file, messageId) {
  if (!file) return true;
  if (file.size <= MAX_UPLOAD_BYTES) return true;
  setMessage(messageId, "File is too large. Maximum size is 5 MB.", true);
  return false;
}

function fileToBase64(selected) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.onload = () => {
      const value = String(reader.result || "");
      const comma = value.indexOf(",");
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.readAsDataURL(selected);
  });
}

function createAccountButtons(containerId, accounts, inputId) {
  const container = document.getElementById(containerId);
  if (!container) return;

  container.innerHTML = accounts.map((account) => `
    <button class="account-pill" type="button" data-identifier="${escapeAttribute(account.email || account.id || account.name)}">
      <strong>${escapeHtml(account.name)}</strong>
      <span>${escapeHtml(account.email || account.id)}</span>
      <small>${account.hasPassword ? "Password set" : "No password required yet"}</small>
    </button>
  `).join("");

  container.querySelectorAll(".account-pill").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(inputId);
      if (input) input.value = button.dataset.identifier || "";
    });
  });
}

async function loadLandingSummary() {
  const stats = document.getElementById("landingStats");
  if (!stats) return;

  stats.innerHTML = `
    <article class="mini-stat"><span>Loading</span><strong>...</strong></article>
    <article class="mini-stat"><span>Loading</span><strong>...</strong></article>
    <article class="mini-stat"><span>Loading</span><strong>...</strong></article>
  `;
  const sourceBadge = document.getElementById("landingSource");
  if (sourceBadge) sourceBadge.textContent = "Loading...";

  try {
    const summary = await requestJson(`${apiBase}/api/platform/summary`);
    setSourceBadge("landingSource", summary.source);

    stats.innerHTML = [
      ["Faculties", summary.counts.faculties],
      ["Students", summary.counts.students],
      ["Sections", summary.counts.sections],
      ["Assignments", summary.counts.assignments],
      ["Submissions", summary.counts.submissions],
      ["Feedback", summary.counts.assignmentFeedback]
    ].map(([label, value]) => `
      <article class="mini-stat">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(value)}</strong>
      </article>
    `).join("");
  } catch (error) {
    if (sourceBadge) sourceBadge.textContent = "Backend unavailable";
    stats.innerHTML = `<article class="mini-stat is-alert"><span>Status</span><strong>Offline</strong></article>`;
    console.error(error);
  }
}

async function loadAccountOptions(role) {
  const listId = role === "faculty" ? "facultyAccountList" : "studentAccountList";
  const list = document.getElementById(listId);
  if (list) list.innerHTML = `<p class="muted-text">Loading accounts...</p>`;
  const sourceId = role === "faculty" ? "facultyAccountSource" : "studentAccountSource";
  const inputId = role === "faculty" ? "facultyIdentifier" : "studentIdentifier";

  try {
    const response = await requestJson(`${apiBase}/api/auth/accounts?role=${encodeURIComponent(role)}`);
    setSourceBadge(sourceId, response.source);
    createAccountButtons(listId, response.accounts, inputId);
  } catch (error) {
    if (list) list.innerHTML = `<p class="muted-text">Accounts could not be loaded right now.</p>`;
    setMessage(role === "faculty" ? "facultyLoginMessage" : "studentLoginMessage", error.message, true);
  }
}

async function login(role, identifier, password) {
  return requestJson(`${apiBase}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role, identifier, password })
  });
}

function renderSummaryCards(cards) {
  const grid = document.getElementById("summaryGrid");
  if (!grid) return;

  grid.innerHTML = cards.map((card) => `
    <article class="glass-card stat-card">
      <div class="stat-top">
        <span>${escapeHtml(card.title)}</span>
        <span class="stat-badge ${escapeAttribute(card.toneClass)}">${escapeHtml(card.icon)}</span>
      </div>
      <strong>${escapeHtml(card.value)}</strong>
      <p>${escapeHtml(card.note)}</p>
    </article>
  `).join("");
}

function renderAttentionList(items) {
  const container = document.getElementById("attentionList");
  if (!container) return;

  container.innerHTML = items.map((item) => `
    <article class="list-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.email)}</span>
        </div>
        <strong class="danger-value">${escapeHtml(item.score)}%</strong>
      </div>
      <p>${escapeHtml(item.summary)}</p>
    </article>
  `).join("");
}

function renderActivity(items) {
  const container = document.getElementById("activityList");
  if (!container) return;

  container.innerHTML = items.map((item) => `
    <article class="list-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.title)}</strong>
          <span>${escapeHtml(item.time)}</span>
        </div>
        <strong>${escapeHtml(item.score)}</strong>
      </div>
    </article>
  `).join("");
}

function renderMistakes(items) {
  const container = document.getElementById("mistakeBars");
  if (!container) return;

  const maxHits = Math.max(1, ...(items || []).map((item) => Number(item.hits || 0)));

  container.innerHTML = items.map((item) => `
    <div class="bar-row">
      <div class="bar-label">${escapeHtml(item.label)}</div>
      <div class="bar-track">
        <span class="bar-fill" style="width:${item.score ?? Math.max(8, Math.round((Number(item.hits || 0) / maxHits) * 100))}%"></span>
      </div>
      <strong>${escapeHtml(item.hits)}</strong>
    </div>
  `).join("");
}

function renderDonut(distribution) {
  const chart = document.getElementById("donutChart");
  const label = document.getElementById("donutScore");
  if (!chart || !label) return;

  const positive = distribution.positive || 0;
  const neutral = distribution.neutral || 0;
  const constructive = distribution.constructive || 0;

  chart.style.background = `conic-gradient(
    var(--green-main) 0 ${positive}%,
    var(--slate-accent) ${positive}% ${positive + neutral}%,
    var(--lime-main) ${positive + neutral}% ${positive + neutral + constructive}%,
    rgba(255,255,255,0.08) ${positive + neutral + constructive}% 100%
  )`;
  label.textContent = `${positive}%`;
}

function renderLearningGaps(items) {
  const container = document.getElementById("gapsGrid");
  if (!container) return;

  container.innerHTML = items.map((item) => `
    <article class="gap-card ${item.level}">
      <div class="list-head">
        <strong>${escapeHtml(item.title)}</strong>
        <span class="level-pill ${escapeAttribute(item.level)}">${escapeHtml(item.level)}</span>
      </div>
      <p>${escapeHtml(item.impact)}</p>
      <ul>
        ${item.actions.map((action) => `<li>${escapeHtml(action)}</li>`).join("")}
      </ul>
    </article>
  `).join("");
}

function renderWeakTopics(items) {
  const container = document.getElementById("weakTopicsList");
  if (!container) return;

  if (!items || !items.length) {
    container.innerHTML = `<article class="list-card"><p>No topic-wise analytics yet. Add assignments with topics and grade a few submissions.</p></article>`;
    return;
  }

  container.innerHTML = items.map((item) => `
    <article class="list-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.topic)}</strong>
          <span>${escapeHtml(item.mistakeCount)} tag hits</span>
        </div>
        <strong>Weak</strong>
      </div>
    </article>
  `).join("");
}

function renderPendingSubmissions(items) {
  const container = document.getElementById("submissionQueue");
  if (!container) return;

  if (!items.length) {
    container.innerHTML = `<article class="list-card"><p>No pending submissions right now.</p></article>`;
    return;
  }

  container.innerHTML = items.slice(0, 6).map((item) => `
    <article class="list-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.studentName)}</strong>
          <span>${escapeHtml(item.assignmentTitle || item.assignmentId)}</span>
        </div>
        <strong>${escapeHtml(item.reviewStatus || "pending")}</strong>
      </div>
      <p>${escapeHtml(item.content || "No submission text provided.")}</p>
      ${safeUrl(item.fileUrl) ? `<p><a class="ghost-link" href="${safeUrl(item.fileUrl)}" target="_blank" rel="noopener">View uploaded file</a></p>` : ""}
    </article>
  `).join("");
}

function renderAssignmentManager(dashboard) {
  const container = document.getElementById("facultyAssignmentsList");
  if (!container) return;

  const submissions = dashboard.submissions || [];
  const submissionCounts = new Map();
  submissions.forEach((submission) => {
    const key = submission.assignmentId;
    if (!key) return;
    submissionCounts.set(key, (submissionCounts.get(key) || 0) + 1);
  });

  if (!dashboard.assignments?.length) {
    container.innerHTML = `<article class="list-card"><p>No assignments yet. Create one above.</p></article>`;
    return;
  }

  container.innerHTML = dashboard.assignments.map((assignment) => {
    const count = submissionCounts.get(assignment.id) || 0;
    const due = formatDueDate(assignment.dueDate);
    return `
      <article class="list-card">
        <div class="list-head">
          <div>
            <strong>${escapeHtml(assignment.title)}</strong>
            <span>${escapeHtml(due)} - Max ${escapeHtml(assignment.maxScore)} - ${escapeHtml(count)} submissions</span>
          </div>
          <strong>${escapeHtml(assignment.topic || "")}</strong>
        </div>
        ${assignment.description ? `<p>${escapeHtml(assignment.description)}</p>` : ""}
        ${safeUrl(assignment.fileUrl) ? `<p><a class="ghost-link" href="${safeUrl(assignment.fileUrl)}" target="_blank" rel="noopener">Open ${escapeHtml(assignment.fileOriginalName || "attachment")}</a></p>` : ""}
      </article>
    `;
  }).join("");
}

function renderAtRiskStudents(dashboard) {
  const container = document.getElementById("atRiskList");
  if (!container) return;

  const items = dashboard.classInsights?.atRiskStudents || [];
  if (!items.length) {
    container.innerHTML = `<article class="list-card"><p>No at-risk trend detected yet. Grade more submissions to enable detection.</p></article>`;
    return;
  }

  const studentById = new Map((dashboard.students || []).map((s) => [String(s.id), s]));
  container.innerHTML = items.map((item) => {
    const student = studentById.get(String(item.studentId)) || {};
    return `
      <article class="list-card">
        <div class="list-head">
          <div>
            <strong>${escapeHtml(student.name || item.studentId)}</strong>
            <span>${escapeHtml(student.email || "")}</span>
          </div>
          <strong class="danger-value">${escapeHtml(item.averageScore)}%</strong>
        </div>
        <p>Last 3 scores: ${escapeHtml((item.last3 || []).slice().reverse().join(" -> "))}</p>
      </article>
    `;
  }).join("");
}

function renderSectionAndStudentOptions(dashboard) {
  const sectionSelect = document.getElementById("sectionSelect");
  const studentSelect = document.getElementById("studentSelect");
  const assignmentSelect = document.getElementById("assignmentSelect");
  const submissionSelect = document.getElementById("submissionSelect");
  const courseBadge = document.getElementById("courseBadge");

  if (sectionSelect) {
    const classes = dashboard.classes || [];
    sectionSelect.innerHTML = classes.length
      ? classes.map((klass) => `
        <option value="${escapeAttribute(klass.id)}" ${dashboard.class?.id === klass.id ? "selected" : ""}>
          ${escapeHtml(klass.name)}${klass.course ? ` - ${escapeHtml(klass.course)}` : ""}
        </option>
      `).join("")
      : `<option value="">No sections available</option>`;
  }

  if (studentSelect) {
    studentSelect.innerHTML = dashboard.students.map((student) => `
      <option value="${escapeAttribute(student.id)}">${escapeHtml(student.name)} - ${escapeHtml(student.email)}</option>
    `).join("");
  }

  if (assignmentSelect) {
    assignmentSelect.innerHTML = dashboard.assignments.map((assignment) => `
      <option value="${escapeAttribute(assignment.id)}">${escapeHtml(assignment.title)}${assignment.topic ? ` - ${escapeHtml(assignment.topic)}` : ""}</option>
    `).join("");
  }

  if (submissionSelect) {
    submissionSelect.innerHTML = [
      `<option value="">Create grade without linked submission</option>`,
      ...dashboard.pendingSubmissions.map((submission) => `
        <option value="${escapeAttribute(submission.id)}" data-student="${escapeAttribute(submission.studentId)}" data-assignment="${escapeAttribute(submission.assignmentId)}">
          ${escapeHtml(submission.studentName)} - ${escapeHtml(submission.assignmentTitle || submission.assignmentId)}
        </option>
      `)
    ].join("");

    renderFacultySubmissionPreview(submissionSelect.value);
  }

  if (courseBadge && dashboard.class) {
    courseBadge.textContent = `Class: ${dashboard.class.name}`;
  } else if (courseBadge) {
    courseBadge.textContent = "Class: Not set";
  }
}

function analyzeFeedback(text) {
  const lower = text.toLowerCase();
  const chips = [];

  if (["excellent", "good", "great", "clear", "strong"].some((word) => lower.includes(word))) {
    chips.push({ label: "Positive Tone", className: "chip-positive" });
  }
  if (["needs", "should", "improve", "missing", "review", "consider"].some((word) => lower.includes(word))) {
    chips.push({ label: "Constructive Guidance", className: "chip-lime" });
  }

  [
    ["Syntax Error", ["syntax", "compile", "parser", "typo", "missing"]],
    ["Logic Error", ["logic", "wrong", "incorrect", "fails", "not working"]],
    ["Conceptual Mistake", ["concept", "understand", "confusion", "theory"]],
    ["Edge Case Missed", ["edge case", "boundary", "null", "empty", "corner"]],
    ["Code Quality", ["clean", "refactor", "readability", "naming", "style"]],
    ["Time Complexity", ["time complexity", "optimize", "performance", "big o", "efficient"]],
    ["Output Format", ["output", "format", "print", "newline"]],
    ["Incomplete Solution", ["incomplete", "missing part", "not finished", "partial"]]
  ].forEach(([label, words]) => {
    if (words.some((word) => lower.includes(word))) {
      chips.push({ label, className: "chip-slate" });
    }
  });

  return chips.length ? chips : [{ label: "General Feedback", className: "chip-slate" }];
}

function renderFeedbackPreview(text) {
  const preview = document.getElementById("feedbackPreview");
  if (!preview) return;

  const chips = analyzeFeedback(text);
  preview.innerHTML = chips.map((item) => `
    <span class="inline-chip ${escapeAttribute(item.className)}">${escapeHtml(item.label)}</span>
  `).join("");

  const tagInput = document.getElementById("tagInput");
  if (tagInput && !String(tagInput.value || "").trim()) {
    const tags = chips
      .map((item) => item.label)
      .filter((label) => !label.toLowerCase().includes("tone") && label !== "General Feedback");
    if (tags.length) tagInput.value = tags.join(", ");
  }
}

function syncFormWithSubmission() {
  const submissionSelect = document.getElementById("submissionSelect");
  const selectedOption = submissionSelect?.selectedOptions?.[0];
  if (!selectedOption) return;

  const studentId = selectedOption.dataset.student;
  const assignmentId = selectedOption.dataset.assignment;
  const studentSelect = document.getElementById("studentSelect");
  const assignmentSelect = document.getElementById("assignmentSelect");

  if (studentId && studentSelect) studentSelect.value = studentId;
  if (assignmentId && assignmentSelect) assignmentSelect.value = assignmentId;

  renderFacultySubmissionPreview(selectedOption.value);
}

function renderFacultySubmissionPreview(submissionId) {
  const node = document.getElementById("submissionPreview");
  if (!node) return;

  if (!submissionId) {
    node.innerHTML = `<article class="report-block"><p>No linked submission selected.</p></article>`;
    return;
  }

  const submission = state.facultyDashboard?.submissions?.find((item) => String(item.id) === String(submissionId))
    || state.facultyDashboard?.pendingSubmissions?.find((item) => String(item.id) === String(submissionId))
    || null;

  if (!submission) {
    node.innerHTML = `<article class="report-block"><p>Submission not found in current dashboard.</p></article>`;
    return;
  }

  node.innerHTML = `
    <article class="report-block">
      <span class="mini-label">Student</span>
      <strong>${escapeHtml(submission.studentName || submission.studentId)}</strong>
      <p>${escapeHtml(submission.studentEmail || "")}</p>
    </article>
    <article class="report-block">
      <span class="mini-label">Assignment</span>
      <strong>${escapeHtml(submission.assignmentTitle || submission.assignmentId)}</strong>
      <p>${escapeHtml(submission.submittedAt ? new Date(submission.submittedAt).toLocaleString() : "")}</p>
    </article>
    <article class="report-block">
      <span class="mini-label">Text</span>
      <p>${escapeHtml(submission.content ? submission.content : "No submission text provided.")}</p>
    </article>
    <article class="report-block">
      <span class="mini-label">File</span>
      ${safeUrl(submission.fileUrl) ? `<p><a class="ghost-link" href="${safeUrl(submission.fileUrl)}" target="_blank" rel="noopener">Open uploaded file</a></p>` : `<p>No file uploaded.</p>`}
    </article>
  `;
}

async function loadSectionTagOptions(sectionId) {
  const datalist = document.getElementById("tagOptions");
  if (!datalist) return;
  if (!sectionId) {
    datalist.innerHTML = "";
    return;
  }

  const response = await requestJson(`${apiBase}/api/metadata/tags?sectionId=${encodeURIComponent(sectionId)}`, { authRole: "faculty" });
  datalist.innerHTML = (response.tags || []).map((tag) => `<option value="${escapeAttribute(tag)}"></option>`).join("");
}

async function loadFacultyDashboard(sectionId = "") {
  if (!state.facultySession) return;

  const summaryGrid = document.getElementById("summaryGrid");
  if (summaryGrid) summaryGrid.innerHTML = `<p class="muted-text">Loading dashboard...</p>`;

  const dashboard = await requestJson(`${apiBase}/api/faculty/dashboard?facultyId=${encodeURIComponent(state.facultySession.id)}&section=${encodeURIComponent(sectionId)}`, { authRole: "faculty" });
  state.facultyDashboard = dashboard;

  if (!(dashboard.classes || []).length) {
    setMessage("assignmentCreateMessage", "No sections found. Create a section first, then add assignments.", true);
  }

  document.getElementById("facultyName").textContent = dashboard.faculty.name;
  document.getElementById("facultyEmail").textContent = dashboard.faculty.email || dashboard.faculty.department || "Faculty";
  document.getElementById("facultyAvatar").textContent = initials(dashboard.faculty.name);
  setSourceBadge("facultyDataSource", dashboard.source);

  renderSummaryCards(dashboard.summaryCards);
  renderAttentionList(dashboard.needsAttention);
  renderActivity(dashboard.recentActivity);
  renderAtRiskStudents(dashboard);
  renderMistakes(dashboard.classInsights?.commonMistakes || dashboard.commonMistakes);
  renderWeakTopics(dashboard.weakTopics || []);
  renderDonut(dashboard.toneDistribution);
  renderLearningGaps(dashboard.learningGaps);
  renderSectionAndStudentOptions(dashboard);
  renderPendingSubmissions(dashboard.pendingSubmissions || []);
  renderAssignmentManager(dashboard);
  loadSectionTagOptions(dashboard.class?.id || sectionId).catch(console.error);

  const firstStudent = dashboard.students[0]?.id;
  if (firstStudent) {
    document.getElementById("studentSelect").value = firstStudent;
    await loadStudentPreview(firstStudent);
  }

  renderFeedbackPreview(document.getElementById("feedbackInput")?.value || "");
}

async function loadStudentPreview(studentId) {
  const report = await requestJson(`${apiBase}/api/faculty/student-report?studentId=${encodeURIComponent(studentId)}`, { authRole: "faculty" });
  const reportNode = document.getElementById("studentReport");
  if (!reportNode) return;

  reportNode.innerHTML = `
    <article class="report-block">
      <span class="mini-label">Student</span>
      <strong>${escapeHtml(report.student.name)}</strong>
      <p>${escapeHtml(report.student.email)}</p>
    </article>
    <article class="report-block">
      <span class="mini-label">Latest Grade</span>
      <strong>${escapeHtml(report.latestFeedback?.assignmentTitle || "No grade yet")}</strong>
      <p>${escapeHtml(report.latestFeedback?.comments || "No assignment feedback available yet.")}</p>
    </article>
    <article class="report-block">
      <span class="mini-label">Top Mistakes</span>
      <div class="chip-row">
        ${(report.topMistakes.length ? report.topMistakes.map((item) => item.label) : ["No repeated pattern"]).map((item) => `<span class="inline-chip chip-lime">${escapeHtml(item)}</span>`).join("")}
      </div>
    </article>
    <article class="report-block">
      <span class="mini-label">Suggestions</span>
      <p>${escapeHtml(report.suggestions[0] || "Keep submitting work regularly.")}</p>
    </article>
  `;
}

async function saveFeedback(event) {
  event.preventDefault();
  if (!state.facultySession || !state.facultyDashboard) return;

  const assignmentSelect = document.getElementById("assignmentSelect");
  const submissionSelect = document.getElementById("submissionSelect");
  const assignmentTitle = assignmentSelect?.selectedOptions?.[0]?.textContent || "";
  const inferred = analyzeFeedback(document.getElementById("feedbackInput").value)
    .map((item) => item.label)
    .filter((label) => !label.toLowerCase().includes("tone") && label !== "General Feedback");

  const rawTags = document.getElementById("tagInput")?.value || "";
  const tags = String(rawTags)
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);

  await requestJson(`${apiBase}/api/feedback`, {
    authRole: "faculty",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      facultyId: state.facultySession.id,
      studentId: document.getElementById("studentSelect").value,
      assignmentId: assignmentSelect.value,
      assignmentTitle: assignmentTitle.split(" - ")[0],
      submissionId: submissionSelect?.value || "",
      score: Number(document.getElementById("scoreInput").value),
      comments: document.getElementById("feedbackInput").value.trim(),
      tags: tags.length ? tags : inferred
    })
  });

  document.getElementById("feedbackForm").reset();
  renderFeedbackPreview("");
  setMessage("feedbackMessage", "Assignment grade saved successfully.");
  await loadFacultyDashboard(state.facultyDashboard.class?.id || "");
}

async function createAssignment(event) {
  event.preventDefault();
  if (!state.facultySession || !state.facultyDashboard) return;

  const sectionId = document.getElementById("sectionSelect")?.value || "";
  const rawDue = document.getElementById("assignmentDueInput")?.value || "";
  const dueDate = rawDue ? new Date(rawDue).toISOString() : "";
  const fileInput = document.getElementById("assignmentFileInput");
  const file = fileInput?.files?.[0] || null;

  if (!validateFileSize(file, "assignmentCreateMessage")) return;
  const fileDataBase64 = file ? await fileToBase64(file) : "";

  const response = await requestJson(`${apiBase}/api/assignments`, {
    authRole: "faculty",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sectionId,
      title: document.getElementById("assignmentTitleInput").value.trim(),
      description: document.getElementById("assignmentDescriptionInput").value.trim(),
      dueDate,
      maxScore: Number(document.getElementById("assignmentMaxScoreInput").value || 100),
      fileName: file ? file.name : "",
      fileMimeType: file ? file.type : "",
      fileDataBase64
    })
  });

  document.getElementById("assignmentCreateForm")?.reset();
  document.getElementById("assignmentMaxScoreInput").value = "100";
  setMessage("assignmentCreateMessage", `Created assignment "${response.assignment?.title || "Assignment"}".`);
  await loadFacultyDashboard(sectionId);
}

async function createSection(event) {
  event.preventDefault();
  if (!state.facultySession) return;

  const name = document.getElementById("sectionNameInput").value.trim();
  const course = document.getElementById("sectionCourseInput").value.trim();
  const tagsRaw = document.getElementById("sectionTagsInput").value.trim();
  const mistakeTags = tagsRaw
    ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean)
    : [];

  const response = await requestJson(`${apiBase}/api/sections`, {
    authRole: "faculty",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, course, mistakeTags })
  });

  document.getElementById("sectionCreateForm")?.reset();
  setMessage("sectionCreateMessage", `Created section "${response.section?.name || name}".`);

  // Reload dashboard and switch to the new section if possible.
  await loadFacultyDashboard();
  if (response.section?._id || response.section?.id) {
    const id = String(response.section._id || response.section.id);
    const select = document.getElementById("sectionSelect");
    if (select) {
      select.value = id;
      await loadFacultyDashboard(id);
    }
  }
}

function showFacultyDashboard() {
  document.getElementById("facultyLoginView")?.classList.add("hidden");
  document.getElementById("facultyDashboardView")?.classList.remove("hidden");
}

function showStudentDashboard() {
  document.getElementById("studentLoginView")?.classList.add("hidden");
  document.getElementById("studentDashboardView")?.classList.remove("hidden");
}

function initializePasswordToggles() {
  document.querySelectorAll("[data-toggle-password]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.target || "");
      if (!input) return;
      const visible = input.type === "text";
      input.type = visible ? "password" : "text";
      button.textContent = visible ? "Show" : "Hide";
    });
  });
}

async function changePassword(role, event) {
  event.preventDefault();
  const prefix = role === "faculty" ? "faculty" : "student";
  const form = document.getElementById(`${prefix}PasswordForm`);
  const messageId = `${prefix}PasswordMessage`;
  const currentInput = document.getElementById(`${prefix}CurrentPassword`);
  const nextInput = document.getElementById(`${prefix}NewPassword`);
  const confirmInput = document.getElementById(`${prefix}ConfirmPassword`);
  const submitButton = form?.querySelector('button[type="submit"]');

  if (!currentInput || !nextInput || !confirmInput) return;

  if (nextInput.value.trim().length < 8) {
    setMessage(messageId, "Use at least 8 characters for the new password.", true);
    return;
  }

  if (nextInput.value !== confirmInput.value) {
    setMessage(messageId, "New password and confirm password do not match.", true);
    return;
  }

  try {
    setButtonBusy(submitButton, true, "Updating...");
    const response = await requestJson(`${apiBase}/api/auth/change-password`, {
      authRole: role,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: currentInput.value,
        newPassword: nextInput.value
      })
    });

    form?.reset();
    setMessage(messageId, response.message || "Password updated successfully.");
  } catch (error) {
    setMessage(messageId, error.message, true);
  } finally {
    setButtonBusy(submitButton, false);
  }
}

async function initializeFacultyPage() {
  await loadAccountOptions("faculty");

  const session = getSession();
  state.facultySession = session.faculty || null;

  document.getElementById("facultyLoginForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const response = await login(
        "faculty",
        document.getElementById("facultyIdentifier").value,
        document.getElementById("facultyPassword").value
      );
      const current = getSession();
      current.faculty = { ...response.user, token: response.token };
      setSession(current);
      state.facultySession = current.faculty;
      setMessage("facultyLoginMessage", "");
      showFacultyDashboard();
      await loadFacultyDashboard();
    } catch (error) {
      setMessage("facultyLoginMessage", error.message, true);
    }
  });

  document.getElementById("sectionSelect")?.addEventListener("change", (event) => {
    loadFacultyDashboard(event.target.value).catch((error) => setMessage("feedbackMessage", error.message, true));
  });

  document.getElementById("feedbackInput")?.addEventListener("input", (event) => {
    renderFeedbackPreview(event.target.value);
  });

  document.getElementById("submissionSelect")?.addEventListener("change", () => {
    syncFormWithSubmission();
  });

  document.getElementById("studentSelect")?.addEventListener("change", (event) => {
    loadStudentPreview(event.target.value).catch((error) => setMessage("feedbackMessage", error.message, true));
  });

  document.getElementById("feedbackForm")?.addEventListener("submit", (event) => {
    saveFeedback(event).catch((error) => setMessage("feedbackMessage", error.message, true));
  });

  document.getElementById("assignmentCreateForm")?.addEventListener("submit", (event) => {
    createAssignment(event).catch((error) => setMessage("assignmentCreateMessage", error.message, true));
  });

  document.getElementById("sectionCreateForm")?.addEventListener("submit", (event) => {
    createSection(event).catch((error) => setMessage("sectionCreateMessage", error.message, true));
  });

  document.getElementById("facultyRefreshBtn")?.addEventListener("click", () => {
    loadFacultyDashboard(document.getElementById("sectionSelect")?.value || "").catch((error) => setMessage("feedbackMessage", error.message, true));
  });

  document.getElementById("facultyPasswordForm")?.addEventListener("submit", (event) => {
    changePassword("faculty", event);
  });

  document.getElementById("facultyLogoutBtn")?.addEventListener("click", () => {
    clearRoleSession("faculty");
    window.location.reload();
  });

  if (state.facultySession) {
    showFacultyDashboard();
    await loadFacultyDashboard();
  }
}

function renderStudentStats(report) {
  const grid = document.getElementById("studentStatsGrid");
  if (!grid) return;

  const constructiveNotes = report.counts.constructiveNotes ?? report.toneBreakdown?.constructive ?? 0;
  const classAvg = report.counts.classAverageScore ?? report.student.classAverageScore ?? null;

  grid.innerHTML = [
    ["Average Score", `${report.counts.averageScore}%`, "tone-green"],
    ...(classAvg !== null ? [["Class Average", `${classAvg}%`, "tone-slate"]] : []),
    ["Submissions", report.counts.submissionsCreated, "tone-slate"],
    ["Grades Logged", report.counts.submissionsReviewed, "tone-emerald"],
    ["Constructive Notes", constructiveNotes, "tone-warn"]
  ].map(([label, value, tone]) => `
    <article class="glass-card stat-card">
      <div class="stat-top">
        <span>${label}</span>
        <span class="stat-badge ${tone}">${String(label).slice(0, 2).toUpperCase()}</span>
      </div>
      <strong>${value}</strong>
    </article>
  `).join("");
}

function renderStudentSubmissions(report) {
  const container = document.getElementById("studentSubmissions");
  if (!container) return;

  if (!report.submissions.length) {
    container.innerHTML = `<article class="history-card"><p>No submissions yet. Send your first assignment below.</p></article>`;
    return;
  }

  container.innerHTML = report.submissions.map((item) => `
    <article class="history-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.assignmentTitle || item.assignmentId)}</strong>
          <span>${escapeHtml(item.status)}</span>
        </div>
        <strong>${escapeHtml(new Date(item.submittedAt).toLocaleDateString("en-US"))}</strong>
      </div>
      <p>${escapeHtml(item.content || "No submission text recorded.")}</p>
      ${safeUrl(item.fileUrl) ? `<p><a class="ghost-link" href="${safeUrl(item.fileUrl)}" target="_blank" rel="noopener">Open uploaded file</a></p>` : ""}
    </article>
  `).join("");
}

function renderStudentReport(report) {
  state.studentReport = report;
  document.getElementById("studentName").textContent = report.student.name;
  const sectionLabel = report.student.sectionName || report.student.className || report.student.sectionId || report.student.classId || "";
  document.getElementById("studentMeta").textContent = `${report.student.email}${sectionLabel ? ` | ${sectionLabel}` : ""}`;
  setSourceBadge("studentDataSource", report.source);

  renderStudentStats(report);
  populateStudentAssignmentOptions(report);
  renderStudentAssignedTasks(report);
  renderStudentSubmissions(report);

  document.getElementById("studentLatestFeedback").innerHTML = report.latestFeedback ? `
    <article class="report-block">
      <span class="mini-label">${escapeHtml(report.latestFeedback.assignmentTitle)}</span>
      <strong>${escapeHtml(report.latestFeedback.score)}%</strong>
      <p>${escapeHtml(report.latestFeedback.comments)}</p>
      <p>${escapeHtml(formatShortDate(report.latestFeedback.createdAt))}</p>
    </article>
  ` : `<article class="report-block"><p>No assignment grade has been added yet.</p></article>`;

  document.getElementById("studentToneBreakdown").innerHTML = [
    ["Positive", report.toneBreakdown.positive, "chip-positive"],
    ["Neutral", report.toneBreakdown.neutral, "chip-slate"],
    ["Constructive", report.toneBreakdown.constructive, "chip-lime"]
  ].map(([label, value, style]) => `
    <div class="tone-line">
      <span>${escapeHtml(label)}</span>
      <strong class="${escapeAttribute(style)}">${escapeHtml(value)}</strong>
    </div>
  `).join("");

  document.getElementById("studentStrengths").innerHTML = (report.strengths.length ? report.strengths : ["Keep building confidence"]).map((item) => `
    <span class="inline-chip chip-positive">${escapeHtml(item)}</span>
  `).join("");

  document.getElementById("studentImprovements").innerHTML = (report.improvements.length ? report.improvements : ["No repeated issue detected"]).map((item) => `
    <span class="inline-chip chip-lime">${escapeHtml(item)}</span>
  `).join("");

  document.getElementById("studentTopMistakes").innerHTML = (report.topMistakes.length ? report.topMistakes : [{ label: "No repeated mistakes yet", hits: 0 }]).map((item) => `
    <article class="history-card">
      <div class="list-head">
        <strong>${escapeHtml(item.label)}</strong>
        <span>${escapeHtml(item.hits)} mentions</span>
      </div>
    </article>
  `).join("");

  document.getElementById("studentSuggestions").innerHTML = report.suggestions.map((item) => `
    <article class="history-card"><p>${escapeHtml(item)}</p></article>
  `).join("");

  document.getElementById("studentHistory").innerHTML = report.feedbackHistory.map((item) => `
    <article class="history-card">
        <div class="list-head">
          <div>
            <strong>${escapeHtml(item.assignmentTitle)}</strong>
            <span>${escapeHtml(item.topic || item.sectionName || item.className || "")}</span>
          </div>
        <strong>${escapeHtml(item.score)}%</strong>
      </div>
      <p>${escapeHtml(item.comments)}</p>
      <p>${escapeHtml(formatShortDate(item.createdAt))}</p>
      <div class="chip-row">
        ${(item.tags?.length ? item.tags : ["General Feedback"]).map((tag) => `<span class="inline-chip chip-slate">${escapeHtml(tag)}</span>`).join("")}
      </div>
    </article>
  `).join("") || `<article class="history-card"><p>No graded submissions yet.</p></article>`;
}

function populateStudentAssignmentOptions(report) {
  const select = document.getElementById("studentAssignmentSelect");
  if (!select) return;

  const assignments = report.assignments || [];
  if (!assignments.length) {
    select.innerHTML = `<option value="">No assignments available</option>`;
    select.disabled = true;
    return;
  }

  const previousValue = select.value;
  select.disabled = false;
  select.innerHTML = assignments.map((assignment) => `
    <option value="${escapeAttribute(assignment.id)}">${escapeHtml(assignment.title)}${assignment.topic ? ` - ${escapeHtml(assignment.topic)}` : ""}</option>
  `).join("");

  const hasPrevious = assignments.some((assignment) => String(assignment.id) === String(previousValue));
  select.value = hasPrevious ? previousValue : assignments[0].id;
}

function renderStudentAssignedTasks(report) {
  const container = document.getElementById("studentAssignedTasks");
  if (!container) return;

  const items = report.assignedTasks || report.assignments || [];
  if (!items.length) {
    container.innerHTML = `<article class="history-card"><p>No task has been assigned yet.</p></article>`;
    return;
  }

  container.innerHTML = items.map((item) => `
    <article class="history-card">
      <div class="list-head">
        <div>
          <strong>${escapeHtml(item.title)}</strong>
          <span>${escapeHtml(formatDueDate(item.dueDate))} | Max ${escapeHtml(item.maxScore)}${item.topic ? ` | ${escapeHtml(item.topic)}` : ""}</span>
        </div>
        <span class="inline-chip ${item.reviewed ? "chip-positive" : item.submitted ? "chip-slate" : item.isOverdue ? "chip-lime" : "chip-slate"}">${escapeHtml(item.status || "Not Submitted")}</span>
      </div>
      <p>${escapeHtml(item.description || "No instructions added yet.")}</p>
      ${safeUrl(item.fileUrl) ? `<p><a class="ghost-link" href="${safeUrl(item.fileUrl)}" target="_blank" rel="noopener">Attachment: ${escapeHtml(item.fileOriginalName || "attachment")}</a></p>` : `<p class="muted-text">No file attached by faculty.</p>`}
      ${item.latestReview ? `<p>Latest grade: ${escapeHtml(item.latestReview.score)}%</p>` : ""}
    </article>
  `).join("");
}

async function submitStudentWork(event) {
  event.preventDefault();
  if (!state.studentSession) return;

  const assignmentSelect = document.getElementById("studentAssignmentSelect");
  const fileInput = document.getElementById("studentSubmissionFile");
  const textValue = document.getElementById("studentSubmissionInput").value.trim();
  const file = fileInput?.files?.[0] || null;
  const assignmentId = assignmentSelect?.value || "";

  if (!assignmentId) {
    setMessage("studentSubmissionMessage", "Please choose an assigned task first.", true);
    return;
  }

  const validAssignment = (state.studentReport?.assignments || []).some((item) => String(item.id) === String(assignmentId));
  if (!validAssignment) {
    setMessage("studentSubmissionMessage", "That assignment is no longer available. Please refresh and choose again.", true);
    const report = await requestJson(`${apiBase}/api/student/report`, { authRole: "student" });
    renderStudentReport(report);
    return;
  }

  if (!textValue && !file) {
    setMessage("studentSubmissionMessage", "Add some text or choose a file before submitting.", true);
    return;
  }

  if (!validateFileSize(file, "studentSubmissionMessage")) return;

  const fileDataBase64 = file ? await fileToBase64(file) : "";

  const response = await requestJson(`${apiBase}/api/submissions`, {
    authRole: "student",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      assignmentId,
      content: textValue,
      fileName: file ? file.name : "",
      fileMimeType: file ? file.type : "",
      fileDataBase64
    })
  });

  document.getElementById("studentSubmissionForm").reset();
  setMessage("studentSubmissionMessage", response.message);
  renderStudentReport(response.report);
}

async function initializeStudentPage() {
  await loadAccountOptions("student");

  const session = getSession();
  state.studentSession = session.student || null;

  document.getElementById("studentLoginForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const response = await login(
        "student",
        document.getElementById("studentIdentifier").value,
        document.getElementById("studentPassword").value
      );
      const current = getSession();
      current.student = { ...response.user, token: response.token };
      setSession(current);
      state.studentSession = current.student;
      setMessage("studentLoginMessage", "");
      showStudentDashboard();
      const report = await requestJson(`${apiBase}/api/student/report`, { authRole: "student" });
      renderStudentReport(report);
    } catch (error) {
      setMessage("studentLoginMessage", error.message, true);
    }
  });

  document.getElementById("studentSubmissionForm")?.addEventListener("submit", (event) => {
    submitStudentWork(event).catch((error) => setMessage("studentSubmissionMessage", error.message, true));
  });

  document.getElementById("studentRefreshBtn")?.addEventListener("click", async () => {
    try {
      const report = await requestJson(`${apiBase}/api/student/report`, { authRole: "student" });
      renderStudentReport(report);
      setMessage("studentPasswordMessage", "");
    } catch (error) {
      setMessage("studentSubmissionMessage", error.message, true);
    }
  });

  document.getElementById("studentPasswordForm")?.addEventListener("submit", (event) => {
    changePassword("student", event);
  });

  document.getElementById("studentLogoutBtn")?.addEventListener("click", () => {
    clearRoleSession("student");
    window.location.reload();
  });

  if (state.studentSession) {
    showStudentDashboard();
    const report = await requestJson(`${apiBase}/api/student/report`, { authRole: "student" });
    renderStudentReport(report);
  }
}

const pathname = window.location.pathname;
initializePasswordToggles();
initializeThemeToggle();

if (pathname.endsWith("index.html") || pathname === "/" || pathname.endsWith("/Project/")) {
  loadLandingSummary().catch(console.error);
}

if (pathname.endsWith("faculty.html")) {
  initializeFacultyPage().catch((error) => {
    setMessage("facultyLoginMessage", error.message, true);
    console.error(error);
  });
}

if (pathname.endsWith("student.html")) {
  initializeStudentPage().catch((error) => {
    setMessage("studentLoginMessage", error.message, true);
    console.error(error);
  });
}


