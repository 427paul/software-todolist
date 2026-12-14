// 학과 업무 CRUD, FullCalendar 월간/주간/목록 연동, 리스트 필터 및 태그 가이드 연동

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";
import {
  escapeHtml,
  parseTags,
  renderFormattedContent,
  stripFormattingForPreview,
} from "./format.js?v=20261214-2";

const STORAGE_SHOW_CALENDAR_STEPS = "dept_manager_show_calendar_steps";

const STATUS_LABELS = {
  todo: "예정",
  in_progress: "진행 중",
  done: "완료",
};

const PRIORITY_LABELS = {
  low: "낮음",
  medium: "보통",
  high: "높음",
};

const PRIORITY_RANK = {
  high: 3,
  medium: 2,
  low: 1,
};

function formatDateYMD(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysYMD(ymd, days) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return formatDateYMD(dt);
}

function getDDayInfo(dueDate, status) {
  if (!dueDate || status === "done") return null;
  const todayStr = formatDateYMD(new Date());
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const [dy, dm, dd] = dueDate.split("-").map(Number);
  const todayMs = Date.UTC(ty, tm - 1, td);
  const dueMs = Date.UTC(dy, dm - 1, dd);
  const diffDays = Math.round((dueMs - todayMs) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return { label: `D+${Math.abs(diffDays)} 지연`, overdue: true, diffDays };
  }
  if (diffDays === 0) {
    return { label: "오늘 마감", overdue: false, diffDays };
  }
  return { label: `D-${diffDays}`, overdue: false, diffDays };
}

function getEventColor(task) {
  if (task.status === "done") return "#16a34a";
  if (task.priority === "high") return "#dc2626";
  if (task.status === "in_progress") return "#2563eb";
  return "#64748b";
}

function getSubstepEventColors(task, step) {
  if (step.done || task.status === "done") {
    return { backgroundColor: "#f0fdf4", borderColor: "#16a34a" };
  }
  if (task.priority === "high") {
    return { backgroundColor: "#fef2f2", borderColor: "#dc2626" };
  }
  if (task.status === "in_progress") {
    return { backgroundColor: "#eff6ff", borderColor: "#2563eb" };
  }
  return { backgroundColor: "#f8fafc", borderColor: "#64748b" };
}

function createStepId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `step_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeTaskSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) return [];
  const normalized = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== "object") continue;
    const title = String(item.title || "").trim();
    if (!title) continue;
    normalized.push({
      id: String(item.id || `step_${i}`),
      title,
      dueDate: String(item.dueDate || "").trim(),
      done: Boolean(item.done),
    });
  }
  return normalized;
}

function formatShortDateMD(ymd) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || "";
  const [, m, d] = ymd.split("-");
  return `${Number(m)}/${Number(d)}`;
}

function getNextPendingStep(steps) {
  const pending = steps.filter((step) => !step.done);
  if (!pending.length) return null;
  const withDates = pending.filter((step) => Boolean(step.dueDate));
  if (withDates.length) {
    withDates.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    return withDates[0];
  }
  return pending[0];
}

function loadShowCalendarSteps() {
  try {
    return window.localStorage.getItem(STORAGE_SHOW_CALENDAR_STEPS) !== "false";
  } catch {
    return true;
  }
}

function saveShowCalendarSteps(enabled) {
  try {
    window.localStorage.setItem(STORAGE_SHOW_CALENDAR_STEPS, String(Boolean(enabled)));
  } catch {
    // 무시 (스토리지 제한 환경)
  }
}

export function createTasksController({
  showToast,
  openModal,
  closeModal,
  findGuidesByTags,
  getAllGuideTags,
  onOpenGuideDetail,
  onCreateGuideWithTags,
  onAskRagFromTask,
  onTasksChanged,
}) {
  let currentUid = null;
  let unsubscribeSnapshot = null;
  let tasks = [];
  let activeTaskId = null;
  let calendar = null;
  let showCalendarSteps = loadShowCalendarSteps();

  const filters = {
    search: "",
    status: "all",
    tag: "all",
    sort: "dueDateAsc",
    listTab: "active", // "active" (미완료) | "done" (완료됨) | "all" (전체)
  };

  const els = {
    // Stats
    statTotal: document.getElementById("stat-total"),
    statTodo: document.getElementById("stat-todo"),
    statInProgress: document.getElementById("stat-in-progress"),
    statDone: document.getElementById("stat-done"),
    statUpcoming: document.getElementById("stat-upcoming"),

    // View mode & filters
    workspace: document.getElementById("tasks-workspace"),
    viewBoth: document.getElementById("view-both"),
    viewCalendar: document.getElementById("view-calendar"),
    viewList: document.getElementById("view-list"),
    searchInput: document.getElementById("task-search"),
    statusFilter: document.getElementById("task-status-filter"),
    tagFilter: document.getElementById("task-tag-filter"),
    sortSelect: document.getElementById("task-sort"),
    tagChips: document.getElementById("task-tag-chips"),
    btnAdd: document.getElementById("btn-add-task"),
    btnEmptyAdd: document.getElementById("btn-empty-add-task"),

    // Calendar & list
    calendarEl: document.getElementById("calendar"),
    toggleCalendarSteps: document.getElementById("toggle-calendar-steps"),
    listCount: document.getElementById("task-list-count"),
    tabActive: document.getElementById("task-tab-active"),
    tabDone: document.getElementById("task-tab-done"),
    tabAll: document.getElementById("task-tab-all"),
    tabActiveCount: document.getElementById("task-tab-active-count"),
    tabDoneCount: document.getElementById("task-tab-done-count"),
    tabAllCount: document.getElementById("task-tab-all-count"),
    listContainer: document.getElementById("task-list"),
    emptyState: document.getElementById("task-empty-state"),
    emptyTitle: document.getElementById("task-empty-title"),
    emptyDesc: document.getElementById("task-empty-desc"),

    // Task form modal
    formTitle: document.getElementById("task-form-title"),
    form: document.getElementById("task-form"),
    inputId: document.getElementById("task-id"),
    inputTitle: document.getElementById("task-title"),
    inputStartDate: document.getElementById("task-start-date"),
    inputDueDate: document.getElementById("task-due-date"),
    btnAddStep: document.getElementById("btn-add-task-step"),
    stepsEditor: document.getElementById("task-steps-editor"),
    inputStatus: document.getElementById("task-status"),
    inputPriority: document.getElementById("task-priority"),
    inputTags: document.getElementById("task-tags"),
    tagSuggestions: document.getElementById("task-tag-suggestions"),
    inputDescription: document.getElementById("task-description"),
    formSubmit: document.getElementById("task-form-submit"),

    // Task detail modal
    detailBadges: document.getElementById("task-detail-badges"),
    detailTitle: document.getElementById("task-detail-title"),
    detailDates: document.getElementById("task-detail-dates"),
    detailTags: document.getElementById("task-detail-tags"),
    detailStepsWrap: document.getElementById("task-detail-steps-wrap"),
    detailStepsProgress: document.getElementById("task-detail-steps-progress"),
    detailStepsBar: document.getElementById("task-detail-steps-bar"),
    detailSteps: document.getElementById("task-detail-steps"),
    detailDescription: document.getElementById("task-detail-description"),
    relatedGuidesCount: document.getElementById("task-related-guides-count"),
    relatedGuides: document.getElementById("task-related-guides"),
    btnAskRagFromTask: document.getElementById("btn-ask-rag-from-task"),
    btnCreateGuideFromTask: document.getElementById("btn-create-guide-from-task"),
    btnToggleDone: document.getElementById("btn-task-toggle-done"),
    btnEdit: document.getElementById("btn-task-edit"),
    btnDelete: document.getElementById("btn-task-delete"),
  };

  function ensureCalendar() {
    if (calendar || !window.FullCalendar || !els.calendarEl) return;

    calendar = new window.FullCalendar.Calendar(els.calendarEl, {
      initialView: "dayGridMonth",
      locale: "ko",
      height: "auto",
      dayMaxEvents: 3,
      headerToolbar: {
        left: "prev,next today",
        center: "title",
        right: "dayGridMonth,dayGridWeek,listMonth",
      },
      buttonText: {
        today: "오늘",
        month: "월간",
        week: "주간",
        list: "목록",
      },
      eventClick(info) {
        const taskId = info.event.extendedProps?.taskId || info.event.id;
        openDetailModal(taskId);
      },
      eventDidMount(info) {
        if (info.event.extendedProps?.isSubstep) {
          const { stepTitle, parentTitle } = info.event.extendedProps;
          info.el.title = `[세부 과정] ${stepTitle} (${parentTitle})`;
        }
      },
      dateClick(info) {
        openCreateModal(info.dateStr);
      },
    });

    calendar.render();
  }

  function updateCalendarSize() {
    if (calendar) {
      requestAnimationFrame(() => calendar.updateSize());
    }
  }

  function getAllTaskTags() {
    const map = new Map();
    for (const task of tasks) {
      for (const tag of task.tags || []) {
        const key = tag.toLowerCase();
        if (!map.has(key)) map.set(key, tag);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b, "ko"));
  }

  function getSuggestedTags() {
    const map = new Map();
    for (const tag of getAllGuideTags()) {
      map.set(tag.toLowerCase(), tag);
    }
    for (const tag of getAllTaskTags()) {
      map.set(tag.toLowerCase(), tag);
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b, "ko"));
  }

  function getFilteredTasks() {
    const keyword = filters.search.trim().toLowerCase();

    const filtered = tasks.filter((task) => {
      if (filters.status !== "all" && task.status !== filters.status) {
        return false;
      }
      if (
        filters.tag !== "all" &&
        !(task.tags || []).some((t) => t.toLowerCase() === filters.tag.toLowerCase())
      ) {
        return false;
      }
      if (keyword) {
        const stepTitles = normalizeTaskSteps(task.steps).map((s) => s.title);
        const haystack = [task.title, task.description, ...(task.tags || []), ...stepTitles]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const aDone = a.status === "done" ? 1 : 0;
      const bDone = b.status === "done" ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;

      if (filters.sort === "dueDateDesc") {
        return String(b.dueDate || "").localeCompare(String(a.dueDate || ""));
      }
      if (filters.sort === "priorityDesc") {
        const rankDiff = (PRIORITY_RANK[b.priority] || 0) - (PRIORITY_RANK[a.priority] || 0);
        if (rankDiff !== 0) return rankDiff;
        return String(a.dueDate || "9999-12-31").localeCompare(String(b.dueDate || "9999-12-31"));
      }
      // dueDateAsc (기본)
      return String(a.dueDate || "9999-12-31").localeCompare(String(b.dueDate || "9999-12-31"));
    });

    return filtered;
  }

  function renderStats() {
    let todo = 0;
    let inProgress = 0;
    let done = 0;
    let upcoming = 0;

    for (const task of tasks) {
      if (task.status === "done") done += 1;
      else if (task.status === "in_progress") inProgress += 1;
      else todo += 1;

      const dday = getDDayInfo(task.dueDate, task.status);
      if (dday && dday.diffDays >= 0 && dday.diffDays <= 7) {
        upcoming += 1;
      }
    }

    els.statTotal.textContent = String(tasks.length);
    els.statTodo.textContent = String(todo);
    els.statInProgress.textContent = String(inProgress);
    els.statDone.textContent = String(done);
    els.statUpcoming.textContent = String(upcoming);
  }

  function renderTagFilters() {
    const tags = getAllTaskTags();
    const prevValue = filters.tag;

    els.tagFilter.innerHTML = `<option value="all">전체 태그</option>`;
    for (const tag of tags) {
      const option = document.createElement("option");
      option.value = tag;
      option.textContent = `#${tag}`;
      els.tagFilter.appendChild(option);
    }

    if (prevValue !== "all" && tags.includes(prevValue)) {
      els.tagFilter.value = prevValue;
    } else {
      filters.tag = "all";
      els.tagFilter.value = "all";
    }

    if (!tags.length) {
      els.tagChips.innerHTML = "";
      return;
    }

    els.tagChips.innerHTML = "";
    const allChip = document.createElement("button");
    allChip.type = "button";
    allChip.className = `tag-chip${filters.tag === "all" ? " active" : ""}`;
    allChip.textContent = "전체";
    allChip.addEventListener("click", () => {
      filters.tag = "all";
      els.tagFilter.value = "all";
      render();
    });
    els.tagChips.appendChild(allChip);

    for (const tag of tags) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `tag-chip${filters.tag === tag ? " active" : ""}`;
      chip.textContent = `#${tag}`;
      chip.addEventListener("click", () => {
        filters.tag = filters.tag === tag ? "all" : tag;
        els.tagFilter.value = filters.tag;
        render();
      });
      els.tagChips.appendChild(chip);
    }
  }

  function syncCalendarEvents(filteredTasks) {
    ensureCalendar();
    if (!calendar) return;

    calendar.removeAllEvents();
    const events = [];

    for (const task of filteredTasks) {
      if (task.dueDate) {
        const hasRange =
          task.startDate && task.dueDate && task.startDate < task.dueDate;
        const color = getEventColor(task);
        events.push({
          id: task.id,
          title: task.title,
          start: hasRange ? task.startDate : task.dueDate,
          end: hasRange ? addDaysYMD(task.dueDate, 1) : undefined,
          allDay: true,
          backgroundColor: color,
          borderColor: color,
          classNames: task.status === "done" ? ["fc-event-done"] : [],
          extendedProps: {
            taskId: task.id,
            isSubstep: false,
          },
        });
      }

      if (showCalendarSteps) {
        const steps = normalizeTaskSteps(task.steps);
        for (const step of steps) {
          if (!step.dueDate) continue;
          const colors = getSubstepEventColors(task, step);
          const isStepDone = step.done || task.status === "done";
          events.push({
            id: `${task.id}__step__${step.id}`,
            title: `↳ ${step.title} · ${task.title}`,
            start: step.dueDate,
            allDay: true,
            backgroundColor: colors.backgroundColor,
            borderColor: colors.borderColor,
            textColor: "#0f172a",
            classNames: isStepDone
              ? ["fc-event-substep", "fc-event-done"]
              : ["fc-event-substep"],
            extendedProps: {
              taskId: task.id,
              isSubstep: true,
              stepId: step.id,
              stepTitle: step.title,
              parentTitle: task.title,
            },
          });
        }
      }
    }

    calendar.addEventSource(events);
  }

  function getSearchAndTagFilteredTasks() {
    const keyword = filters.search.trim().toLowerCase();
    return tasks.filter((task) => {
      if (
        filters.tag !== "all" &&
        !(task.tags || []).some((t) => t.toLowerCase() === filters.tag.toLowerCase())
      ) {
        return false;
      }
      if (keyword) {
        const stepTitles = normalizeTaskSteps(task.steps).map((s) => s.title);
        const haystack = [task.title, task.description, ...(task.tags || []), ...stepTitles]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  function renderListTabs() {
    const countSource = getSearchAndTagFilteredTasks();
    const activeCount = countSource.filter((t) => t.status !== "done").length;
    const doneCount = countSource.filter((t) => t.status === "done").length;
    const allCount = countSource.length;

    if (els.tabActiveCount) els.tabActiveCount.textContent = String(activeCount);
    if (els.tabDoneCount) els.tabDoneCount.textContent = String(doneCount);
    if (els.tabAllCount) els.tabAllCount.textContent = String(allCount);

    const tabs = [
      [els.tabActive, "active"],
      [els.tabDone, "done"],
      [els.tabAll, "all"],
    ];
    for (const [btn, key] of tabs) {
      if (!btn) continue;
      const isSelected = filters.listTab === key;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-selected", String(isSelected));
    }
  }

  function applyListTabFilter(baseFilteredTasks) {
    if (filters.listTab === "active") {
      return baseFilteredTasks.filter((t) => t.status !== "done");
    }
    if (filters.listTab === "done") {
      return baseFilteredTasks.filter((t) => t.status === "done");
    }
    return baseFilteredTasks;
  }

  function setListTab(nextTab) {
    filters.listTab = nextTab;
    // 상단 상태 드롭다운과 탭이 충돌하지 않도록 자동 보정
    if (nextTab === "done" && (filters.status === "todo" || filters.status === "in_progress")) {
      filters.status = "all";
      if (els.statusFilter) els.statusFilter.value = "all";
    } else if (nextTab === "active" && filters.status === "done") {
      filters.status = "all";
      if (els.statusFilter) els.statusFilter.value = "all";
    } else if (nextTab === "all" && filters.status !== "all") {
      filters.status = "all";
      if (els.statusFilter) els.statusFilter.value = "all";
    }
    render();
  }

  function renderTaskList(baseFilteredTasks) {
    renderListTabs();
    const visibleTasks = applyListTabFilter(baseFilteredTasks);

    els.listCount.textContent = String(visibleTasks.length);
    els.listContainer.innerHTML = "";

    if (!visibleTasks.length) {
      els.emptyState.classList.remove("hidden");
      if (els.emptyTitle && els.emptyDesc) {
        if (filters.listTab === "done") {
          els.emptyTitle.textContent = "완료된 업무가 없습니다.";
          els.emptyDesc.textContent =
            "진행 중인 업무의 체크박스를 눌러 완료 처리하면 이 탭에서 다시 찾아볼 수 있습니다.";
          if (els.btnEmptyAdd) els.btnEmptyAdd.classList.add("hidden");
        } else if (filters.listTab === "active" && tasks.some((t) => t.status === "done")) {
          els.emptyTitle.textContent = "진행 중인 업무를 모두 완료했습니다!";
          els.emptyDesc.textContent =
            "새 업무를 등록하거나 오른쪽 '완료됨' 탭에서 이전 완료 내역을 확인할 수 있습니다.";
          if (els.btnEmptyAdd) els.btnEmptyAdd.classList.remove("hidden");
        } else {
          els.emptyTitle.textContent = "표시할 학과 업무가 없습니다.";
          els.emptyDesc.innerHTML =
            "새 업무를 등록하거나 상단의 <strong>샘플 추가</strong> 버튼으로 예시를 확인해보세요.";
          if (els.btnEmptyAdd) els.btnEmptyAdd.classList.remove("hidden");
        }
      }
      return;
    }
    els.emptyState.classList.add("hidden");

    for (const task of visibleTasks) {
      const isDone = task.status === "done";
      const dday = getDDayInfo(task.dueDate, task.status);
      const matchedGuides = findGuidesByTags(task.tags || []);
      const descPreview = stripFormattingForPreview(task.description);
      const steps = normalizeTaskSteps(task.steps);
      const doneStepsCount = steps.filter((s) => s.done).length;
      const allStepsDone = steps.length > 0 && doneStepsCount === steps.length;
      const nextStep = !isDone ? getNextPendingStep(steps) : null;
      const nextStepDDay = nextStep?.dueDate ? getDDayInfo(nextStep.dueDate, task.status) : null;

      const dateLabel =
        task.startDate && task.startDate !== task.dueDate
          ? `${task.startDate} ~ ${task.dueDate}`
          : task.dueDate || "마감일 없음";

      const card = document.createElement("article");
      card.className = `task-card status-${task.status || "todo"} priority-${
        task.priority || "medium"
      }`;

      card.innerHTML = `
        <div class="task-card-top">
          <div class="task-check-wrap">
            <input
              type="checkbox"
              class="task-checkbox"
              aria-label="완료 상태 전환"
              ${isDone ? "checked" : ""}
            />
            <h3 class="task-title">${escapeHtml(task.title)}</h3>
          </div>
          <div class="badge-row">
            <span class="badge badge-${escapeHtml(task.status || "todo")}">
              ${escapeHtml(STATUS_LABELS[task.status] || "예정")}
            </span>
            <span class="badge badge-priority-${escapeHtml(task.priority || "medium")}">
              ${escapeHtml(PRIORITY_LABELS[task.priority] || "보통")}
            </span>
          </div>
        </div>
        ${
          descPreview
            ? `<p class="task-desc-preview">${escapeHtml(descPreview)}</p>`
            : ""
        }
        ${
          steps.length
            ? `<div class="task-steps-summary">
                <span class="task-steps-pill${allStepsDone ? " all-done" : ""}">
                  세부 과정 ${doneStepsCount}/${steps.length}${allStepsDone ? " 완료" : ""}
                </span>
                ${
                  nextStep
                    ? `<span class="task-next-step${nextStepDDay?.overdue ? " overdue" : ""}">
                        다음: ${
                          nextStep.dueDate ? `${escapeHtml(formatShortDateMD(nextStep.dueDate))} ` : ""
                        }${escapeHtml(nextStep.title)}
                      </span>`
                    : ""
                }
              </div>`
            : ""
        }
        <div class="task-card-meta">
          <span class="task-date${dday?.overdue ? " overdue" : ""}">
            일정: ${escapeHtml(dateLabel)}
          </span>
          ${
            dday
              ? `<span class="badge badge-dday${dday.overdue ? " overdue" : ""}">${escapeHtml(
                  dday.label
                )}</span>`
              : ""
          }
        </div>
        <div class="task-card-footer">
          <div class="tag-list">
            ${(task.tags || [])
              .map((tag) => `<span class="tag-chip static">#${escapeHtml(tag)}</span>`)
              .join("")}
          </div>
          ${
            matchedGuides.length
              ? `<span class="guide-link-pill">연동 가이드 ${matchedGuides.length}건</span>`
              : ""
          }
        </div>
      `;

      const checkbox = card.querySelector(".task-checkbox");
      checkbox.addEventListener("click", (e) => {
        e.stopPropagation();
      });
      checkbox.addEventListener("change", () => {
        toggleTaskStatus(task);
      });

      card.addEventListener("click", () => openDetailModal(task.id));
      els.listContainer.appendChild(card);
    }
  }

  function render() {
    renderStats();
    renderTagFilters();
    const filtered = getFilteredTasks();
    renderTaskList(filtered);
    syncCalendarEvents(filtered);

    // 상세 모달이 열려 있다면 최신 상태 반영
    if (activeTaskId && !document.getElementById("task-detail-modal").classList.contains("hidden")) {
      const stillExists = tasks.find((t) => t.id === activeTaskId);
      if (stillExists) {
        renderDetailContent(stillExists);
      } else {
        closeModal("task-detail-modal");
        activeTaskId = null;
      }
    }
  }

  function renderTagSuggestions() {
    const tags = getSuggestedTags();
    els.tagSuggestions.innerHTML = "";
    if (!tags.length) return;

    for (const tag of tags.slice(0, 14)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tag-suggest-btn";
      btn.textContent = `+ #${tag}`;
      btn.addEventListener("click", () => {
        const current = parseTags(els.inputTags.value);
        if (!current.some((t) => t.toLowerCase() === tag.toLowerCase())) {
          current.push(tag);
          els.inputTags.value = current.join(", ");
        }
      });
      els.tagSuggestions.appendChild(btn);
    }
  }

  function updateStepEditorNumbers() {
    if (!els.stepsEditor) return;
    const rows = els.stepsEditor.querySelectorAll(".substep-row");
    rows.forEach((row, index) => {
      const badge = row.querySelector(".substep-order");
      if (badge) badge.textContent = String(index + 1);
    });
  }

  function appendStepEditorRow(step = {}, { focus = false } = {}) {
    if (!els.stepsEditor) return;
    const row = document.createElement("div");
    row.className = "substep-row";
    row.dataset.stepId = step.id || createStepId();
    row.innerHTML = `
      <span class="substep-order"></span>
      <input
        type="checkbox"
        class="substep-done-check"
        aria-label="세부 과정 완료 여부"
        ${step.done ? "checked" : ""}
      />
      <input
        type="text"
        class="substep-title-input"
        placeholder="예: 교수님들께 서류 제출 안내"
        aria-label="세부 과정 내용"
      />
      <input
        type="date"
        class="substep-date-input"
        aria-label="세부 과정 마감일"
      />
      <button type="button" class="substep-remove-btn" aria-label="단계 삭제" title="단계 삭제">&times;</button>
    `;

    const titleInput = row.querySelector(".substep-title-input");
    const dateInput = row.querySelector(".substep-date-input");
    const removeBtn = row.querySelector(".substep-remove-btn");

    titleInput.value = step.title || "";
    dateInput.value = step.dueDate || "";

    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        appendStepEditorRow({}, { focus: true });
      }
    });

    removeBtn.addEventListener("click", () => {
      row.remove();
      updateStepEditorNumbers();
    });

    els.stepsEditor.appendChild(row);
    updateStepEditorNumbers();

    if (focus) {
      titleInput.focus();
    }
  }

  function setFormSteps(rawSteps) {
    if (!els.stepsEditor) return;
    els.stepsEditor.innerHTML = "";
    const steps = normalizeTaskSteps(rawSteps);
    for (const step of steps) {
      appendStepEditorRow(step);
    }
  }

  function collectFormSteps() {
    if (!els.stepsEditor) return { steps: [] };
    const rows = [...els.stepsEditor.querySelectorAll(".substep-row")];
    const steps = [];

    for (const row of rows) {
      const titleInput = row.querySelector(".substep-title-input");
      const dateInput = row.querySelector(".substep-date-input");
      const doneInput = row.querySelector(".substep-done-check");
      const title = titleInput?.value.trim() || "";
      const dueDate = dateInput?.value || "";
      const done = Boolean(doneInput?.checked);

      if (!title && !dueDate) {
        continue;
      }
      if (!title) {
        titleInput?.focus();
        return { error: "세부 과정의 내용을 입력하거나 빈 행을 삭제해주세요." };
      }

      steps.push({
        id: row.dataset.stepId || createStepId(),
        title,
        dueDate,
        done,
      });
    }

    return { steps };
  }

  function openCreateModal(presetDate = "") {
    els.form.reset();
    els.inputId.value = "";
    els.formTitle.textContent = "새 업무 등록";
    els.formSubmit.textContent = "저장";
    els.inputStatus.value = "todo";
    els.inputPriority.value = "medium";
    els.inputDueDate.value = presetDate || formatDateYMD(new Date());
    setFormSteps([]);
    renderTagSuggestions();
    openModal("task-form-modal");
    els.inputTitle.focus();
  }

  function openEditModal(task) {
    els.form.reset();
    els.inputId.value = task.id;
    els.formTitle.textContent = "업무 수정";
    els.formSubmit.textContent = "수정 저장";
    els.inputTitle.value = task.title || "";
    els.inputStartDate.value = task.startDate || "";
    els.inputDueDate.value = task.dueDate || "";
    els.inputStatus.value = task.status || "todo";
    els.inputPriority.value = task.priority || "medium";
    els.inputTags.value = (task.tags || []).join(", ");
    els.inputDescription.value = task.description || "";
    setFormSteps(task.steps);
    renderTagSuggestions();
    openModal("task-form-modal");
    els.inputTitle.focus();
  }

  function renderDetailContent(task) {
    const dday = getDDayInfo(task.dueDate, task.status);
    els.detailBadges.innerHTML = `
      <span class="badge badge-${escapeHtml(task.status || "todo")}">
        ${escapeHtml(STATUS_LABELS[task.status] || "예정")}
      </span>
      <span class="badge badge-priority-${escapeHtml(task.priority || "medium")}">
        우선순위: ${escapeHtml(PRIORITY_LABELS[task.priority] || "보통")}
      </span>
      ${
        dday
          ? `<span class="badge badge-dday${dday.overdue ? " overdue" : ""}">${escapeHtml(
              dday.label
            )}</span>`
          : ""
      }
    `;

    els.detailTitle.textContent = task.title;
    els.detailDates.textContent =
      task.startDate && task.startDate !== task.dueDate
        ? `${task.startDate} ~ ${task.dueDate}`
        : task.dueDate || "-";

    els.detailTags.innerHTML = (task.tags || []).length
      ? (task.tags || [])
          .map((tag) => `<span class="tag-chip static">#${escapeHtml(tag)}</span>`)
          .join("")
      : `<span class="meta-subtle">태그 없음</span>`;

    const steps = normalizeTaskSteps(task.steps);
    if (els.detailStepsWrap && els.detailSteps) {
      if (!steps.length) {
        els.detailStepsWrap.classList.add("hidden");
        els.detailSteps.innerHTML = "";
      } else {
        els.detailStepsWrap.classList.remove("hidden");
        const doneCount = steps.filter((s) => s.done).length;
        const progressPct = Math.round((doneCount / steps.length) * 100);
        if (els.detailStepsProgress) {
          els.detailStepsProgress.textContent = `${doneCount}/${steps.length} 완료`;
        }
        if (els.detailStepsBar) {
          els.detailStepsBar.style.width = `${progressPct}%`;
          els.detailStepsBar.classList.toggle("complete", doneCount === steps.length);
        }

        els.detailSteps.innerHTML = "";
        for (const step of steps) {
          const stepDDay =
            step.dueDate && !step.done && task.status !== "done"
              ? getDDayInfo(step.dueDate, "todo")
              : null;
          const li = document.createElement("li");
          li.className = `substep-detail-item${step.done ? " is-done" : ""}`;
          li.innerHTML = `
            <label class="substep-detail-label">
              <input
                type="checkbox"
                class="substep-detail-checkbox"
                ${step.done ? "checked" : ""}
              />
              <span class="substep-detail-text">${escapeHtml(step.title)}</span>
            </label>
            ${
              step.dueDate
                ? `<div class="substep-detail-meta">
                    <span class="substep-detail-date${stepDDay?.overdue ? " overdue" : ""}">
                      ${escapeHtml(step.dueDate)}
                    </span>
                    ${
                      stepDDay
                        ? `<span class="badge badge-dday${stepDDay.overdue ? " overdue" : ""}">
                            ${escapeHtml(stepDDay.label)}
                          </span>`
                        : ""
                    }
                  </div>`
                : ""
            }
          `;
          const checkbox = li.querySelector(".substep-detail-checkbox");
          checkbox.addEventListener("change", () => {
            toggleSubstepDone(task, step.id, checkbox.checked, checkbox);
          });
          els.detailSteps.appendChild(li);
        }
      }
    }

    els.detailDescription.innerHTML = renderFormattedContent(
      task.description,
      "등록된 상세 메모가 없습니다."
    );

    els.btnToggleDone.textContent =
      task.status === "done" ? "진행 중으로 되돌리기" : "완료 처리";

    // 태그 기반 연동 업무 가이드
    const matchedGuides = findGuidesByTags(task.tags || []);
    els.relatedGuidesCount.textContent = String(matchedGuides.length);
    els.relatedGuides.innerHTML = "";

    if (!matchedGuides.length) {
      els.relatedGuides.innerHTML =
        '<div class="related-empty">일치하는 태그의 업무 가이드가 없습니다. 우측 상단 버튼으로 가이드를 바로 작성해보세요.</div>';
      return;
    }

    for (const { guide, matchedTags } of matchedGuides) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(guide.title)}</div>
          <div class="related-item-sub">
            ${escapeHtml(guide.category || "기타")} · 일치 태그: ${matchedTags
              .map((t) => `#${escapeHtml(t)}`)
              .join(" ")}
          </div>
        </div>
        <span class="btn btn-ghost btn-sm">가이드 보기 &rarr;</span>
      `;
      item.addEventListener("click", () => {
        closeModal("task-detail-modal");
        onOpenGuideDetail(guide.id);
      });
      els.relatedGuides.appendChild(item);
    }
  }

  function openDetailModal(taskId) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) {
      showToast("해당 업무를 찾을 수 없습니다.", "error");
      return;
    }
    activeTaskId = taskId;
    renderDetailContent(task);
    openModal("task-detail-modal");
  }

  async function toggleSubstepDone(task, stepId, nextDone, checkboxEl) {
    const currentSteps = normalizeTaskSteps(task.steps);
    const updatedSteps = currentSteps.map((step) =>
      step.id === stepId ? { ...step, done: nextDone } : step
    );
    const shouldAutoProgress = nextDone && task.status === "todo";
    const payload = {
      steps: updatedSteps,
      updatedAt: serverTimestamp(),
    };
    if (shouldAutoProgress) {
      payload.status = "in_progress";
    }

    if (checkboxEl) checkboxEl.disabled = true;
    try {
      await updateDoc(doc(db, "tasks", task.id), payload);
      if (shouldAutoProgress) {
        showToast("세부 과정을 완료했습니다. (업무 상태: 진행 중으로 전환)");
      }
    } catch (error) {
      console.error("[Substep Toggle Error]", error);
      if (checkboxEl) checkboxEl.checked = !nextDone;
      showToast("세부 과정 상태 변경 중 오류가 발생했습니다.", "error");
    } finally {
      if (checkboxEl) checkboxEl.disabled = false;
    }
  }

  async function toggleTaskStatus(task) {
    const nextStatus = task.status === "done" ? "in_progress" : "done";
    try {
      await updateDoc(doc(db, "tasks", task.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      showToast(
        nextStatus === "done" ? "업무를 완료 처리했습니다." : "업무를 진행 중으로 변경했습니다."
      );
    } catch (error) {
      console.error("[Task Status Toggle Error]", error);
      showToast("상태 변경 중 오류가 발생했습니다.", "error");
    }
  }

  async function handleFormSubmit(event) {
    event.preventDefault();
    if (!currentUid) return;

    const title = els.inputTitle.value.trim();
    const startDate = els.inputStartDate.value;
    const dueDate = els.inputDueDate.value;
    const status = els.inputStatus.value;
    const priority = els.inputPriority.value;
    const tags = parseTags(els.inputTags.value);
    const description = els.inputDescription.value.trim();

    if (!title || !dueDate) {
      showToast("업무 제목과 마감일은 필수입니다.", "error");
      return;
    }

    if (startDate && startDate > dueDate) {
      showToast("시작일은 마감일보다 늦을 수 없습니다.", "error");
      return;
    }

    const { steps, error: stepsError } = collectFormSteps();
    if (stepsError) {
      showToast(stepsError, "error");
      return;
    }

    const taskId = els.inputId.value;
    els.formSubmit.disabled = true;

    try {
      if (taskId) {
        await updateDoc(doc(db, "tasks", taskId), {
          title,
          startDate: startDate || "",
          dueDate,
          status,
          priority,
          tags,
          description,
          steps,
          updatedAt: serverTimestamp(),
        });
        showToast("업무가 수정되었습니다.", "success");
      } else {
        await addDoc(collection(db, "tasks"), {
          uid: currentUid,
          title,
          startDate: startDate || "",
          dueDate,
          status,
          priority,
          tags,
          description,
          steps,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        showToast("새 학과 업무가 등록되었습니다.", "success");
      }
      closeModal("task-form-modal");
    } catch (error) {
      console.error("[Task Save Error]", error);
      showToast("업무 저장 중 오류가 발생했습니다.", "error");
    } finally {
      els.formSubmit.disabled = false;
    }
  }

  async function handleDeleteActiveTask() {
    if (!activeTaskId) return;
    const task = tasks.find((t) => t.id === activeTaskId);
    if (!task) return;

    if (!window.confirm(`"${task.title}" 업무를 삭제하시겠습니까?`)) {
      return;
    }

    try {
      await deleteDoc(doc(db, "tasks", activeTaskId));
      closeModal("task-detail-modal");
      activeTaskId = null;
      showToast("업무가 삭제되었습니다.");
    } catch (error) {
      console.error("[Task Delete Error]", error);
      showToast("업무 삭제 중 오류가 발생했습니다.", "error");
    }
  }

  function setViewMode(mode) {
    els.workspace.classList.remove("layout-both", "layout-calendar", "layout-list");
    els.workspace.classList.add(`layout-${mode}`);

    for (const btn of [els.viewBoth, els.viewCalendar, els.viewList]) {
      btn.classList.toggle("active", btn.dataset.view === mode);
    }

    if (mode !== "list") {
      updateCalendarSize();
    }
  }

  async function seedSampleTasks(uid) {
    const today = formatDateYMD(new Date());
    const samples = [
      {
        title: "국가장학금 학과 추천 명단 최종 제출",
        startDate: today,
        dueDate: addDaysYMD(today, 3),
        status: "in_progress",
        priority: "high",
        tags: ["장학금", "서류제출", "학생지원처"],
        description:
          "학과장 결재 후 학생지원처 장학팀으로 전자공문 발송. 평점 및 이수학점 기준 누락자 재확인 필요.",
        steps: [
          { id: createStepId(), title: "교수님들께 추천 대상자 안내", dueDate: today, done: true },
          { id: createStepId(), title: "학생 제출 서류 취합 및 누락 확인", dueDate: addDaysYMD(today, 2), done: false },
          { id: createStepId(), title: "학과장 결재 및 장학팀 최종 제출", dueDate: addDaysYMD(today, 3), done: false },
        ],
      },
      {
        title: "전공 필수 과목 수강신청 증원 처리",
        startDate: addDaysYMD(today, 1),
        dueDate: addDaysYMD(today, 2),
        status: "todo",
        priority: "medium",
        tags: ["수강신청", "학사"],
        description:
          "4학년 졸업예정자 우선 배정 후 강의실 정원 범위 내 추가 증원 반영.",
      },
      {
        title: "월간 학과 운영비 법인카드 정산",
        startDate: "",
        dueDate: addDaysYMD(today, 7),
        status: "todo",
        priority: "medium",
        tags: ["예산", "정산", "법인카드"],
        description: "회의록 및 영수증 원본 취합 후 행정실 제출.",
      },
      {
        title: "학과 세미나 안내 공지 게시",
        startDate: "",
        dueDate: addDaysYMD(today, -1),
        status: "done",
        priority: "low",
        tags: ["학사", "공지"],
        description: "학과 홈페이지 및 학생 단체 공지 완료.",
      },
    ];

    for (const sample of samples) {
      await addDoc(collection(db, "tasks"), {
        uid,
        ...sample,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  // 이벤트 바인딩
  els.viewBoth.addEventListener("click", () => setViewMode("both"));
  els.viewCalendar.addEventListener("click", () => setViewMode("calendar"));
  els.viewList.addEventListener("click", () => setViewMode("list"));

  els.searchInput.addEventListener("input", (e) => {
    filters.search = e.target.value;
    render();
  });

  els.statusFilter.addEventListener("change", (e) => {
    filters.status = e.target.value;
    if (filters.status === "done") {
      filters.listTab = "done";
    } else if (filters.status === "todo" || filters.status === "in_progress") {
      filters.listTab = "active";
    }
    render();
  });

  if (els.tabActive) {
    els.tabActive.addEventListener("click", () => setListTab("active"));
  }
  if (els.tabDone) {
    els.tabDone.addEventListener("click", () => setListTab("done"));
  }
  if (els.tabAll) {
    els.tabAll.addEventListener("click", () => setListTab("all"));
  }

  els.tagFilter.addEventListener("change", (e) => {
    filters.tag = e.target.value;
    render();
  });

  els.sortSelect.addEventListener("change", (e) => {
    filters.sort = e.target.value;
    render();
  });

  els.btnAdd.addEventListener("click", () => openCreateModal());
  els.btnEmptyAdd.addEventListener("click", () => openCreateModal());
  if (els.btnAddStep) {
    els.btnAddStep.addEventListener("click", () => appendStepEditorRow({}, { focus: true }));
  }
  if (els.toggleCalendarSteps) {
    els.toggleCalendarSteps.checked = showCalendarSteps;
    els.toggleCalendarSteps.addEventListener("change", (e) => {
      showCalendarSteps = Boolean(e.target.checked);
      saveShowCalendarSteps(showCalendarSteps);
      syncCalendarEvents(getFilteredTasks());
    });
  }
  els.form.addEventListener("submit", handleFormSubmit);

  els.btnToggleDone.addEventListener("click", () => {
    const task = tasks.find((t) => t.id === activeTaskId);
    if (task) toggleTaskStatus(task);
  });

  els.btnEdit.addEventListener("click", () => {
    const task = tasks.find((t) => t.id === activeTaskId);
    if (!task) return;
    closeModal("task-detail-modal");
    openEditModal(task);
  });

  els.btnDelete.addEventListener("click", handleDeleteActiveTask);

  if (els.btnAskRagFromTask) {
    els.btnAskRagFromTask.addEventListener("click", () => {
      const task = tasks.find((t) => t.id === activeTaskId);
      if (!task || !onAskRagFromTask) return;
      closeModal("task-detail-modal");
      onAskRagFromTask(task);
    });
  }

  els.btnCreateGuideFromTask.addEventListener("click", () => {
    const task = tasks.find((t) => t.id === activeTaskId);
    const presetTags = task?.tags || [];
    closeModal("task-detail-modal");
    onCreateGuideWithTags(presetTags);
  });

  function subscribe(uid) {
    unsubscribe();
    currentUid = uid;
    ensureCalendar();
    updateCalendarSize();

    const q = query(collection(db, "tasks"), where("uid", "==", uid));
    unsubscribeSnapshot = onSnapshot(
      q,
      (snapshot) => {
        tasks = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        render();
        onTasksChanged();
      },
      (error) => {
        console.error("[Tasks Snapshot Error]", error);
        showToast("업무 목록을 불러오지 못했습니다. Firestore 규칙을 확인하세요.", "error");
      }
    );
  }

  function unsubscribe() {
    if (unsubscribeSnapshot) {
      unsubscribeSnapshot();
      unsubscribeSnapshot = null;
    }
    currentUid = null;
    tasks = [];
    activeTaskId = null;
    render();
  }

  return {
    subscribe,
    unsubscribe,
    getTasks: () => tasks,
    openCreateModal,
    openDetailModal,
    refreshUI: render,
    updateCalendarSize,
    seedSampleTasks,
  };
}
