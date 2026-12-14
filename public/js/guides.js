// 태그 기반 공유 학과 업무 가이드 CRUD, 검색/필터 및 연동 조회

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";
import { canManageGuides } from "./admin.js?v=20261214-2";
import {
  escapeHtml,
  parseTags,
  renderFormattedContent,
  stripFormattingForPreview,
} from "./format.js?v=20261214-2";
import {
  TAG_GROUPS,
  classifyTagGroup,
  matchesTagSearch,
} from "./tag-taxonomy.js?v=20261214-2";

function formatTimestamp(ts) {
  if (!ts) return "";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}.${m}.${d}`;
}

function compareGuidesByTitle(a, b) {
  const titleA = String(a?.title || "").trim();
  const titleB = String(b?.title || "").trim();
  const cmp = titleA.localeCompare(titleB, "ko", {
    numeric: true,
    sensitivity: "base",
  });
  if (cmp !== 0) return cmp;
  const timeA = a?.updatedAt?.toMillis?.() || a?.createdAt?.toMillis?.() || 0;
  const timeB = b?.updatedAt?.toMillis?.() || b?.createdAt?.toMillis?.() || 0;
  return timeB - timeA;
}

function parseSafeLinks(rawLinks) {
  return String(rawLinks || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      try {
        const url = new URL(line);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    });
}

function getSharedTags(tagsA = [], tagsB = []) {
  const setB = new Set(tagsB.map((t) => t.toLowerCase()));
  return tagsA.filter((t) => setB.has(t.toLowerCase()));
}

export function createGuidesController({
  showToast,
  openModal,
  closeModal,
  getTasks,
  onOpenTaskDetail,
  onGuidesChanged,
}) {
  let currentUid = null;
  let currentUserEmail = "";
  let currentUserRole = "member";
  let unsubscribeSnapshot = null;
  let guides = [];
  let activeGuideId = null;

  function isGuideOwner(guide) {
    return Boolean(currentUid && guide && guide.uid === currentUid);
  }

  function canModifyGuide(guide) {
    return isGuideOwner(guide) || canManageGuides(currentUserRole);
  }

  function getAuthorDisplay(guide) {
    const mine = isGuideOwner(guide);
    if (guide?.authorEmail) {
      return mine ? `${guide.authorEmail} (나)` : guide.authorEmail;
    }
    if (mine) {
      return currentUserEmail ? `${currentUserEmail} (나)` : "나";
    }
    return "구성원";
  }

  const filters = {
    search: "",
    category: "all",
    selectedTags: new Set(),
    tagSearch: "",
    activeTagGroup: "budget",
  };

  const els = {
    searchInput: document.getElementById("guide-search"),
    categoryFilter: document.getElementById("guide-category-filter"),
    resultCount: document.getElementById("guide-result-count"),
    selectedTagsWrap: document.getElementById("guide-selected-tags"),
    tagSearchInput: document.getElementById("guide-tag-search"),
    btnClearTags: document.getElementById("btn-guide-clear-tags"),
    tagGroupsWrap: document.getElementById("guide-tag-groups"),
    tagChips: document.getElementById("guide-tag-chips"),
    listContainer: document.getElementById("guide-list"),
    emptyState: document.getElementById("guide-empty-state"),
    btnAdd: document.getElementById("btn-add-guide"),
    btnEmptyAdd: document.getElementById("btn-empty-add-guide"),

    // Form modal
    formModal: document.getElementById("guide-form-modal"),
    formTitle: document.getElementById("guide-form-title"),
    form: document.getElementById("guide-form"),
    inputId: document.getElementById("guide-id"),
    inputTitle: document.getElementById("guide-title"),
    inputCategory: document.getElementById("guide-category"),
    inputTags: document.getElementById("guide-tags"),
    formTagSearch: document.getElementById("guide-form-tag-search"),
    formTagGroups: document.getElementById("guide-form-tag-groups"),
    tagSuggestions: document.getElementById("guide-tag-suggestions"),
    inputContent: document.getElementById("guide-content"),
    inputLinks: document.getElementById("guide-links"),
    formSubmit: document.getElementById("guide-form-submit"),

    // Detail modal
    detailCategory: document.getElementById("guide-detail-category"),
    detailUpdated: document.getElementById("guide-detail-updated"),
    detailTitle: document.getElementById("guide-detail-title"),
    detailAuthor: document.getElementById("guide-detail-author"),
    detailTags: document.getElementById("guide-detail-tags"),
    detailContent: document.getElementById("guide-detail-content"),
    detailLinksWrap: document.getElementById("guide-detail-links-wrap"),
    detailLinks: document.getElementById("guide-detail-links"),
    relatedTasksCount: document.getElementById("guide-related-tasks-count"),
    relatedTasks: document.getElementById("guide-related-tasks"),
    detailReadonlyNote: document.getElementById("guide-detail-readonly-note"),
    btnEdit: document.getElementById("btn-guide-edit"),
    btnDelete: document.getElementById("btn-guide-delete"),
  };

  function getAllGuideTags() {
    const map = new Map();
    for (const guide of guides) {
      for (const tag of guide.tags || []) {
        const key = tag.toLowerCase();
        if (!map.has(key)) map.set(key, tag);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b, "ko"));
  }

  function getSuggestedTags() {
    const map = new Map();
    for (const guide of guides) {
      for (const tag of guide.tags || []) {
        map.set(tag.toLowerCase(), tag);
      }
    }
    for (const task of getTasks()) {
      for (const tag of task.tags || []) {
        map.set(tag.toLowerCase(), tag);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b, "ko"));
  }

  function findGuidesByTags(taskTags = []) {
    if (!taskTags.length) return [];
    return guides
      .map((guide) => ({
        guide,
        matchedTags: getSharedTags(guide.tags || [], taskTags),
      }))
      .filter((item) => item.matchedTags.length > 0)
      .sort((a, b) => {
        const diff = b.matchedTags.length - a.matchedTags.length;
        if (diff !== 0) return diff;
        return compareGuidesByTitle(a.guide, b.guide);
      });
  }

  function findTasksByGuide(guide) {
    const guideTags = guide.tags || [];
    if (!guideTags.length) return [];
    return getTasks()
      .map((task) => ({
        task,
        matchedTags: getSharedTags(task.tags || [], guideTags),
      }))
      .filter((item) => item.matchedTags.length > 0)
      .sort((a, b) => {
        const aDone = a.task.status === "done" ? 1 : 0;
        const bDone = b.task.status === "done" ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        return String(a.task.dueDate || "9999-12-31").localeCompare(
          String(b.task.dueDate || "9999-12-31")
        );
      });
  }

  function getFilteredGuides() {
    const rawSearch = filters.search.trim();
    const isCommaTagSearch = rawSearch.includes(",");
    const isHashTagSearch = !isCommaTagSearch && rawSearch.startsWith("#");
    const tagTerms =
      isCommaTagSearch || isHashTagSearch
        ? parseTags(rawSearch).map((t) => t.toLowerCase())
        : [];
    const keyword = rawSearch.toLowerCase();

    return guides.filter((guide) => {
      if (filters.category !== "all" && guide.category !== filters.category) {
        return false;
      }
      if (filters.selectedTags.size > 0) {
        const guideTagsLower = new Set((guide.tags || []).map((t) => t.toLowerCase()));
        for (const selectedTag of filters.selectedTags) {
          if (!guideTagsLower.has(selectedTag.toLowerCase())) {
            return false;
          }
        }
      }
      if (isCommaTagSearch || isHashTagSearch) {
        if (tagTerms.length) {
          const guideTagsLower = (guide.tags || []).map((t) => t.toLowerCase());
          const matchesAllTags = tagTerms.every((term) =>
            guideTagsLower.some((tag) => tag.includes(term))
          );
          if (!matchesAllTags) return false;
        }
      } else if (keyword) {
        const haystack = [
          guide.title,
          guide.category,
          guide.content,
          guide.authorEmail,
          ...(guide.tags || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  function getVisibleGuideTags(allTags) {
    const query = filters.tagSearch.trim();
    if (query) {
      return allTags.filter((tag) => matchesTagSearch(tag, query));
    }
    if (filters.activeTagGroup === "all") return allTags;
    return allTags.filter((tag) => classifyTagGroup(tag) === filters.activeTagGroup);
  }

  function renderTagGroups(allTags) {
    if (!els.tagGroupsWrap) return;
    els.tagGroupsWrap.innerHTML = "";

    const groupEntries = [
      ...TAG_GROUPS.map((g) => ({
        id: g.id,
        label: g.label,
        tags: allTags.filter((t) => classifyTagGroup(t) === g.id),
      })),
      { id: "all", label: "전체", tags: allTags },
    ];

    const isSearching = Boolean(filters.tagSearch.trim());

    for (const grp of groupEntries) {
      if (grp.id !== "all" && !grp.tags.length) continue;
      const selectedCount = grp.tags.filter((t) => filters.selectedTags.has(t)).length;
      const isActive = !isSearching && filters.activeTagGroup === grp.id;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.setAttribute("aria-selected", String(isActive));
      btn.className = `rag-tag-group-tab${isActive ? " active" : ""}`;

      const labelSpan = document.createElement("span");
      labelSpan.textContent = grp.label;
      btn.appendChild(labelSpan);

      const countSpan = document.createElement("span");
      countSpan.className = "rag-tag-group-badge";
      countSpan.textContent = String(grp.tags.length);
      btn.appendChild(countSpan);

      if (selectedCount > 0 && grp.id !== "all") {
        const selSpan = document.createElement("span");
        selSpan.className = "rag-tag-group-selected-dot";
        selSpan.title = `${selectedCount}개 선택됨`;
        selSpan.textContent = String(selectedCount);
        btn.appendChild(selSpan);
      }

      btn.addEventListener("click", () => {
        filters.activeTagGroup = grp.id;
        if (filters.tagSearch.trim()) {
          filters.tagSearch = "";
          if (els.tagSearchInput) els.tagSearchInput.value = "";
        }
        renderTagFilters();
      });

      els.tagGroupsWrap.appendChild(btn);
    }
  }

  function renderTagFilters() {
    const tags = getAllGuideTags();
    const tagSet = new Set(tags);

    // 더 이상 존재하지 않는 태그 정리
    for (const selected of [...filters.selectedTags]) {
      if (!tagSet.has(selected)) {
        filters.selectedTags.delete(selected);
      }
    }

    // 선택된 태그 바 렌더링
    if (els.selectedTagsWrap) {
      els.selectedTagsWrap.innerHTML = "";
      const selectedArr = [...filters.selectedTags];
      if (!selectedArr.length) {
        els.selectedTagsWrap.innerHTML =
          '<span class="meta-subtle">선택 없음 (전체 표시)</span>';
        if (els.btnClearTags) els.btnClearTags.classList.add("hidden");
      } else {
        if (els.btnClearTags) els.btnClearTags.classList.remove("hidden");
        for (const tag of selectedArr) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "tag-chip active";
          chip.textContent = `#${tag} ×`;
          chip.title = "클릭하여 선택 해제";
          chip.addEventListener("click", () => {
            filters.selectedTags.delete(tag);
            render();
          });
          els.selectedTagsWrap.appendChild(chip);
        }
      }
    }

    // 분류 탭 렌더링
    renderTagGroups(tags);

    // 태그 풀 렌더링
    if (!els.tagChips) return;
    const visibleTags = getVisibleGuideTags(tags);
    els.tagChips.innerHTML = "";

    if (!visibleTags.length) {
      els.tagChips.innerHTML =
        '<span class="meta-subtle">일치하는 태그가 없습니다. 다른 키워드(예: 법카, PC, 특강)로 검색해보세요.</span>';
      return;
    }

    for (const tag of visibleTags) {
      const isSelected = filters.selectedTags.has(tag);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `tag-chip${isSelected ? " active" : ""}`;
      chip.textContent = `#${tag}`;
      chip.setAttribute("aria-pressed", String(isSelected));
      chip.addEventListener("click", () => {
        if (filters.selectedTags.has(tag)) {
          filters.selectedTags.delete(tag);
        } else {
          filters.selectedTags.add(tag);
        }
        render();
      });
      els.tagChips.appendChild(chip);
    }
  }

  function render() {
    renderTagFilters();

    const filtered = getFilteredGuides();
    if (els.resultCount) {
      els.resultCount.textContent = `${filtered.length}건`;
    }
    els.listContainer.innerHTML = "";

    if (!filtered.length) {
      els.emptyState.classList.remove("hidden");
      return;
    }
    els.emptyState.classList.add("hidden");

    for (const guide of filtered) {
      const relatedCount = findTasksByGuide(guide).length;
      const mine = isGuideOwner(guide);
      const authorLabel = getAuthorDisplay(guide);
      const excerpt = stripFormattingForPreview(guide.content);

      const card = document.createElement("article");
      card.className = "guide-card";
      card.dataset.guideId = guide.id;
      card.innerHTML = `
        <div class="guide-card-top">
          <div class="badge-row">
            <span class="badge badge-category">${escapeHtml(guide.category || "기타")}</span>
            ${mine ? '<span class="badge badge-mine">내 가이드</span>' : ""}
          </div>
          <span class="meta-subtle">${escapeHtml(formatTimestamp(guide.updatedAt || guide.createdAt))}</span>
        </div>
        <h3 class="guide-card-title">${escapeHtml(guide.title)}</h3>
        <p class="guide-card-excerpt">${escapeHtml(excerpt)}</p>
        <div class="tag-list">
          ${(guide.tags || [])
            .map((tag) => `<span class="tag-chip static">#${escapeHtml(tag)}</span>`)
            .join("")}
        </div>
        <div class="guide-card-author">
          <span>작성자: ${escapeHtml(authorLabel)}</span>
        </div>
        <div class="guide-card-footer">
          <span>연동 업무 ${relatedCount}건</span>
          <span>상세 보기 &rarr;</span>
        </div>
      `;
      card.addEventListener("click", () => openDetailModal(guide.id));
      els.listContainer.appendChild(card);
    }

    // 상세 모달이 열려 있다면 최신 상태 반영
    if (activeGuideId && !document.getElementById("guide-detail-modal").classList.contains("hidden")) {
      const stillExists = guides.find((g) => g.id === activeGuideId);
      if (stillExists) {
        renderDetailContent(stillExists);
      } else {
        closeModal("guide-detail-modal");
        activeGuideId = null;
      }
    }
  }

  const formTagState = {
    activeGroup: "budget",
    search: "",
  };

  function toggleTagInFormInput(tag) {
    const current = parseTags(els.inputTags.value);
    const targetLower = tag.toLowerCase();
    const idx = current.findIndex((t) => t.toLowerCase() === targetLower);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      current.push(tag);
    }
    els.inputTags.value = current.join(", ");
    renderTagSuggestions();
  }

  function getVisibleFormTags(allTags) {
    const q = formTagState.search.trim();
    if (q) {
      return allTags.filter((tag) => matchesTagSearch(tag, q));
    }
    if (formTagState.activeGroup === "all") return allTags;
    return allTags.filter((tag) => classifyTagGroup(tag) === formTagState.activeGroup);
  }

  function renderTagSuggestions() {
    const allTags = getSuggestedTags();
    const currentLowerSet = new Set(
      parseTags(els.inputTags.value).map((t) => t.toLowerCase())
    );

    if (els.formTagGroups) {
      els.formTagGroups.innerHTML = "";
      const groupEntries = [
        ...TAG_GROUPS.map((g) => ({
          id: g.id,
          label: g.label,
          tags: allTags.filter((t) => classifyTagGroup(t) === g.id),
        })),
        { id: "all", label: "전체", tags: allTags },
      ];
      const isSearching = Boolean(formTagState.search.trim());
      for (const grp of groupEntries) {
        if (grp.id !== "all" && !grp.tags.length) continue;
        const selCount = grp.tags.filter((t) =>
          currentLowerSet.has(t.toLowerCase())
        ).length;
        const isActive = !isSearching && formTagState.activeGroup === grp.id;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.role = "tab";
        btn.setAttribute("aria-selected", String(isActive));
        btn.className = `rag-tag-group-tab${isActive ? " active" : ""}`;
        btn.innerHTML = `<span>${escapeHtml(grp.label)}</span><span class="rag-tag-group-badge">${grp.tags.length}</span>${
          selCount > 0 && grp.id !== "all"
            ? `<span class="rag-tag-group-selected-dot">${selCount}</span>`
            : ""
        }`;
        btn.addEventListener("click", () => {
          formTagState.activeGroup = grp.id;
          if (formTagState.search.trim()) {
            formTagState.search = "";
            if (els.formTagSearch) els.formTagSearch.value = "";
          }
          renderTagSuggestions();
        });
        els.formTagGroups.appendChild(btn);
      }
    }

    els.tagSuggestions.innerHTML = "";
    const visibleTags = getVisibleFormTags(allTags);
    if (!visibleTags.length) {
      els.tagSuggestions.innerHTML =
        '<span class="meta-subtle">일치하는 태그가 없습니다. 직접 입력란에 쉼표로 추가할 수도 있습니다.</span>';
      return;
    }

    for (const tag of visibleTags) {
      const isSelected = currentLowerSet.has(tag.toLowerCase());
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `tag-chip${isSelected ? " active" : ""}`;
      btn.textContent = isSelected ? `#${tag} ✓` : `#${tag}`;
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.addEventListener("click", () => toggleTagInFormInput(tag));
      els.tagSuggestions.appendChild(btn);
    }
  }

  function openCreateModal(presetTags = []) {
    els.form.reset();
    els.inputId.value = "";
    els.formTitle.textContent = "새 업무 가이드 작성";
    els.formSubmit.textContent = "저장";
    formTagState.activeGroup = "budget";
    formTagState.search = "";
    if (els.formTagSearch) els.formTagSearch.value = "";
    if (presetTags.length) {
      els.inputTags.value = presetTags.join(", ");
    }
    renderTagSuggestions();
    openModal("guide-form-modal");
    els.inputTitle.focus();
  }

  function openEditModal(guide) {
    if (!canModifyGuide(guide)) {
      showToast("작성자 또는 관리자만 업무 가이드를 수정할 수 있습니다.", "error");
      return;
    }
    els.form.reset();
    els.inputId.value = guide.id;
    els.formTitle.textContent = isGuideOwner(guide)
      ? "업무 가이드 수정"
      : "업무 가이드 수정 (관리자 권한)";
    els.formSubmit.textContent = "수정 저장";
    els.inputTitle.value = guide.title || "";
    els.inputCategory.value = guide.category || "기타";
    els.inputTags.value = (guide.tags || []).join(", ");
    els.inputContent.value = guide.content || "";
    els.inputLinks.value = guide.links || "";
    formTagState.activeGroup = "budget";
    formTagState.search = "";
    if (els.formTagSearch) els.formTagSearch.value = "";
    renderTagSuggestions();
    openModal("guide-form-modal");
    els.inputTitle.focus();
  }

  function renderDetailContent(guide) {
    const isOwner = isGuideOwner(guide);
    const canModify = canModifyGuide(guide);
    els.detailCategory.textContent = guide.category || "기타";
    const updatedText = formatTimestamp(guide.updatedAt || guide.createdAt);
    const editedByOther =
      guide.updatedByEmail &&
      guide.authorEmail &&
      guide.updatedByEmail.toLowerCase() !== guide.authorEmail.toLowerCase();
    els.detailUpdated.textContent = updatedText
      ? editedByOther
        ? `최종 수정 ${updatedText} (${guide.updatedByEmail})`
        : `최종 수정 ${updatedText}`
      : "";
    els.detailTitle.textContent = guide.title;
    els.detailAuthor.textContent = getAuthorDisplay(guide);

    els.btnEdit.classList.toggle("hidden", !canModify);
    els.btnDelete.classList.toggle("hidden", !canModify);

    if (!canModify) {
      els.detailReadonlyNote.textContent =
        "작성자 또는 관리자만 수정 및 삭제할 수 있습니다.";
      els.detailReadonlyNote.classList.remove("hidden", "admin-note");
    } else if (!isOwner) {
      const roleText = currentUserRole === "master" ? "마스터" : "매니저";
      els.detailReadonlyNote.textContent = `${roleText} 권한으로 다른 구성원의 가이드를 수정·삭제할 수 있습니다.`;
      els.detailReadonlyNote.classList.remove("hidden");
      els.detailReadonlyNote.classList.add("admin-note");
    } else {
      els.detailReadonlyNote.classList.add("hidden");
      els.detailReadonlyNote.classList.remove("admin-note");
    }

    els.detailTags.innerHTML = (guide.tags || []).length
      ? (guide.tags || [])
          .map((tag) => `<span class="tag-chip static">#${escapeHtml(tag)}</span>`)
          .join("")
      : `<span class="meta-subtle">태그 없음</span>`;

    els.detailContent.innerHTML = renderFormattedContent(
      guide.content,
      "작성된 가이드 본문이 없습니다."
    );

    const safeLinks = parseSafeLinks(guide.links);
    if (safeLinks.length) {
      els.detailLinksWrap.classList.remove("hidden");
      els.detailLinks.innerHTML = safeLinks
        .map(
          (url) =>
            `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
              url
            )}</a></li>`
        )
        .join("");
    } else {
      els.detailLinksWrap.classList.add("hidden");
      els.detailLinks.innerHTML = "";
    }

    // 연결된 업무 목록
    const related = findTasksByGuide(guide);
    els.relatedTasksCount.textContent = String(related.length);
    els.relatedTasks.innerHTML = "";

    if (!related.length) {
      els.relatedTasks.innerHTML =
        '<div class="related-empty">이 가이드의 태그와 연결된 학과 업무가 아직 없습니다.</div>';
      return;
    }

    const statusLabelMap = {
      todo: "예정",
      in_progress: "진행 중",
      done: "완료",
    };

    for (const { task, matchedTags } of related) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(task.title)}</div>
          <div class="related-item-sub">
            마감일 ${escapeHtml(task.dueDate || "-")} · 일치 태그: ${matchedTags
              .map((t) => `#${escapeHtml(t)}`)
              .join(" ")}
          </div>
        </div>
        <span class="badge badge-${escapeHtml(task.status || "todo")}">
          ${escapeHtml(statusLabelMap[task.status] || "예정")}
        </span>
      `;
      item.addEventListener("click", () => {
        closeModal("guide-detail-modal");
        onOpenTaskDetail(task.id);
      });
      els.relatedTasks.appendChild(item);
    }
  }

  function openDetailModal(guideId) {
    const guide = guides.find((g) => g.id === guideId);
    if (!guide) {
      showToast("해당 가이드를 찾을 수 없습니다.", "error");
      return;
    }
    activeGuideId = guideId;
    renderDetailContent(guide);
    openModal("guide-detail-modal");
  }

  async function handleFormSubmit(event) {
    event.preventDefault();
    if (!currentUid) return;

    const title = els.inputTitle.value.trim();
    const category = els.inputCategory.value;
    const tags = parseTags(els.inputTags.value);
    const content = els.inputContent.value.trim();
    const links = els.inputLinks.value.trim();

    if (!title || !content) {
      showToast("제목과 가이드 본문을 입력해주세요.", "error");
      return;
    }

    if (!tags.length) {
      showToast("업무와 연동할 태그를 1개 이상 입력해주세요.", "error");
      return;
    }

    const guideId = els.inputId.value;
    if (guideId) {
      const existingGuide = guides.find((g) => g.id === guideId);
      if (!canModifyGuide(existingGuide)) {
        showToast("작성자 또는 관리자만 업무 가이드를 수정할 수 있습니다.", "error");
        return;
      }
    }

    els.formSubmit.disabled = true;

    try {
      if (guideId) {
        const existingGuide = guides.find((g) => g.id === guideId);
        const preservedAuthorEmail =
          existingGuide?.authorEmail ||
          (isGuideOwner(existingGuide) ? currentUserEmail : "");
        await updateDoc(doc(db, "guides", guideId), {
          title,
          category,
          tags,
          content,
          links,
          authorEmail: preservedAuthorEmail,
          updatedByUid: currentUid,
          updatedByEmail: currentUserEmail,
          updatedAt: serverTimestamp(),
        });
        showToast("업무 가이드가 수정되었습니다.", "success");
      } else {
        await addDoc(collection(db, "guides"), {
          uid: currentUid,
          authorEmail: currentUserEmail,
          title,
          category,
          tags,
          content,
          links,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        showToast("새 업무 가이드가 등록되었습니다.", "success");
      }
      closeModal("guide-form-modal");
    } catch (error) {
      console.error("[Guide Save Error]", error);
      if (error?.code === "permission-denied") {
        showToast("작성자 또는 관리자만 업무 가이드를 수정할 수 있습니다.", "error");
      } else {
        showToast("가이드 저장 중 오류가 발생했습니다.", "error");
      }
    } finally {
      els.formSubmit.disabled = false;
    }
  }

  async function handleDeleteActiveGuide() {
    if (!activeGuideId) return;
    const guide = guides.find((g) => g.id === activeGuideId);
    if (!guide) return;

    if (!canModifyGuide(guide)) {
      showToast("작성자 또는 관리자만 업무 가이드를 삭제할 수 있습니다.", "error");
      return;
    }

    const confirmMessage = isGuideOwner(guide)
      ? `"${guide.title}" 가이드를 삭제하시겠습니까?`
      : `[관리자 권한] ${getAuthorDisplay(guide)} 님이 작성한 "${guide.title}" 가이드를 삭제하시겠습니까?`;

    if (!window.confirm(confirmMessage)) {
      return;
    }

    try {
      await deleteDoc(doc(db, "guides", activeGuideId));
      closeModal("guide-detail-modal");
      activeGuideId = null;
      showToast("업무 가이드가 삭제되었습니다.");
    } catch (error) {
      console.error("[Guide Delete Error]", error);
      if (error?.code === "permission-denied") {
        showToast("작성자 또는 관리자만 업무 가이드를 삭제할 수 있습니다.", "error");
      } else {
        showToast("가이드 삭제 중 오류가 발생했습니다.", "error");
      }
    }
  }

  async function seedSampleGuides(uid, authorEmail = "") {
    const samples = [
      {
        title: "국가장학금 및 교내장학금 학과 추천 절차",
        category: "장학",
        tags: ["장학금", "학생지원처", "서류제출"],
        content: [
          "# 추천 대상자 확인",
          "1. 학사정보시스템 > 장학관리에서 신청자 목록 엑셀 다운로드",
          "2. 직전 학기 평점(3.0 이상) 및 최소 이수학점(12학점) 충족 여부 확인",
          "3. 이중 수혜 제한 항목 및 학적 변동(휴학/제적) 여부 필터링",
          "",
          "# 결재 및 제출",
          "1. 학과 장학위원회(또는 학과장) 검토 및 서명 날인",
          "2. 전자결재 공문 첨부 후 학생지원처 장학팀으로 기한 내 송부",
          "",
          "# 주의사항",
          "- 마감일 당일 시스템 접속 지연이 잦으므로 최소 1일 전 제출 권장",
          "- 문의: 학생지원처 장학팀 (내선 1234)",
        ].join("\n"),
        links: "https://www.kosaf.go.kr",
      },
      {
        title: "수강신청 증원 요청 및 분반 조정 매뉴얼",
        category: "학사",
        tags: ["수강신청", "학사", "시간표"],
        content: [
          "# 증원 처리 절차",
          "1. 담당 교원에게 강의실 수용 인원 기준 증원 가능 여부 확인",
          "2. 학사행정시스템 > 개설강좌관리에서 수강 정원 수정",
          "3. 정원 반영 시간(매시 정각)을 학생에게 학과 공지로 안내",
          "",
          "# 졸업예정자 우선 배정 기준",
          "- 4학년 졸업 필수 과목 미이수자를 최우선 배정",
          "- 증원 불가 시 유사 대체 교과목 인정 여부를 학과장과 협의",
        ].join("\n"),
        links: "",
      },
      {
        title: "학과 운영비 예산 집행 및 정산 가이드",
        category: "예산/행정",
        tags: ["예산", "정산", "법인카드"],
        content: [
          "# 집행 전 확인사항",
          "1. 학과 예산 잔액 및 세목(회의비, 사무용품비, 특강료 등) 일치 여부 확인",
          "2. 10만 원 이상 지출 시 사전 품의서 작성 및 학과장 승인 필수",
          "",
          "# 정산 서류 구비",
          "- 법인카드 매출전표 원본 또는 전자세금계산서",
          "- 회의비의 경우 회의록(일시, 장소, 참석자 명단, 회의 내용) 필수 첨부",
          "- 특강료 지급 시 이력서, 통장사본, 신분증 사본, 강의확인서 첨부",
        ].join("\n"),
        links: "",
      },
    ];

    for (const sample of samples) {
      await addDoc(collection(db, "guides"), {
        uid,
        authorEmail,
        ...sample,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  // 이벤트 바인딩
  els.searchInput.addEventListener("input", (e) => {
    filters.search = e.target.value;
    render();
  });

  els.categoryFilter.addEventListener("change", (e) => {
    filters.category = e.target.value;
    render();
  });

  if (els.tagSearchInput) {
    els.tagSearchInput.addEventListener("input", (e) => {
      filters.tagSearch = e.target.value;
      renderTagFilters();
    });
    els.tagSearchInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const query = filters.tagSearch.trim();
      if (!query) return;
      e.preventDefault();
      const matches = getVisibleGuideTags(getAllGuideTags());
      if (!matches.length) return;
      const firstTag = matches[0];
      if (filters.selectedTags.has(firstTag)) {
        filters.selectedTags.delete(firstTag);
      } else {
        filters.selectedTags.add(firstTag);
      }
      filters.tagSearch = "";
      els.tagSearchInput.value = "";
      render();
    });
  }

  if (els.btnClearTags) {
    els.btnClearTags.addEventListener("click", () => {
      filters.selectedTags.clear();
      render();
    });
  }

  if (els.inputTags) {
    els.inputTags.addEventListener("input", () => {
      renderTagSuggestions();
    });
  }

  if (els.formTagSearch) {
    els.formTagSearch.addEventListener("input", (e) => {
      formTagState.search = e.target.value;
      renderTagSuggestions();
    });
    els.formTagSearch.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const q = formTagState.search.trim();
      if (!q) return;
      e.preventDefault();
      const matches = getVisibleFormTags(getSuggestedTags());
      if (!matches.length) return;
      toggleTagInFormInput(matches[0]);
      formTagState.search = "";
      els.formTagSearch.value = "";
      renderTagSuggestions();
    });
  }

  els.btnAdd.addEventListener("click", () => openCreateModal());
  els.btnEmptyAdd.addEventListener("click", () => openCreateModal());
  els.form.addEventListener("submit", handleFormSubmit);

  els.btnEdit.addEventListener("click", () => {
    const guide = guides.find((g) => g.id === activeGuideId);
    if (!guide) return;
    if (!canModifyGuide(guide)) {
      showToast("작성자 또는 관리자만 업무 가이드를 수정할 수 있습니다.", "error");
      return;
    }
    closeModal("guide-detail-modal");
    openEditModal(guide);
  });

  els.btnDelete.addEventListener("click", handleDeleteActiveGuide);

  function setUserRole(role = "member") {
    currentUserRole = role || "member";
    render();
  }

  function subscribe(uid, email = "", role = "member") {
    unsubscribe();
    currentUid = uid;
    currentUserEmail = email;
    currentUserRole = role || "member";
    const guidesRef = collection(db, "guides");
    unsubscribeSnapshot = onSnapshot(
      guidesRef,
      (snapshot) => {
        guides = snapshot.docs
          .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
          .sort(compareGuidesByTitle);
        render();
        onGuidesChanged();
      },
      (error) => {
        console.error("[Guides Snapshot Error]", error);
        showToast("업무 가이드를 불러오지 못했습니다. Firestore 규칙을 확인하세요.", "error");
      }
    );
  }

  function unsubscribe() {
    if (unsubscribeSnapshot) {
      unsubscribeSnapshot();
      unsubscribeSnapshot = null;
    }
    currentUid = null;
    currentUserEmail = "";
    currentUserRole = "member";
    guides = [];
    activeGuideId = null;
    render();
  }

  return {
    subscribe,
    unsubscribe,
    setUserRole,
    getGuides: () => guides,
    getAllGuideTags,
    findGuidesByTags,
    openCreateModal,
    openDetailModal,
    refreshUI: render,
    seedSampleGuides,
  };
}
