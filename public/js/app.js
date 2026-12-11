// 앱 진입점: 인증, 권한 동기화, 탭 전환, 모달 제어, 업무/가이드/관리자 모듈 연동

import {
  canAccessAdminPanel,
  checkUserSuspension,
  createAdminController,
  formatSuspendedMessage,
  getRoleLabel,
  isMasterEmail,
  subscribeUserRole,
  syncUserProfile,
} from "./admin.js?v=20261211-8";
import { initAuth } from "./auth.js?v=20261211-8";
import { createGuidesController } from "./guides.js?v=20261211-8";
import { createRagController } from "./rag.js?v=20261211-8";
import { saveRagLog, updateRagLogFeedback } from "./rag-logs.js?v=20261211-8";
import { createTasksController } from "./tasks.js?v=20261211-8";

const toastContainer = document.getElementById("toast-container");
const navTasksBtn = document.getElementById("nav-tasks");
const navGuidesBtn = document.getElementById("nav-guides");
const navRagBtn = document.getElementById("nav-rag");
const navAdminBtn = document.getElementById("nav-admin");
const sectionTasks = document.getElementById("section-tasks");
const sectionGuides = document.getElementById("section-guides");
const sectionRag = document.getElementById("section-rag");
const sectionAdmin = document.getElementById("section-admin");
const userRoleBadge = document.getElementById("user-role-badge");
const btnLoadSample = document.getElementById("btn-load-sample");

let currentUser = null;
let currentUserRole = "member";
let unsubscribeRole = null;

function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = `toast${type === "success" ? " toast-success" : ""}${
    type === "error" ? " toast-error" : ""
  }`;
  toast.textContent = message;
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 3200);
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add("hidden");

  const anyOpen = document.querySelector(".modal-backdrop:not(.hidden)");
  if (!anyOpen) {
    document.body.style.overflow = "";
  }
}

function switchSection(section) {
  const target =
    section === "admin" && !canAccessAdminPanel(currentUserRole) ? "tasks" : section;
  const isTasks = target === "tasks";
  const isGuides = target === "guides";
  const isRag = target === "rag";
  const isAdmin = target === "admin";

  navTasksBtn.classList.toggle("active", isTasks);
  navGuidesBtn.classList.toggle("active", isGuides);
  if (navRagBtn) navRagBtn.classList.toggle("active", isRag);
  if (navAdminBtn) navAdminBtn.classList.toggle("active", isAdmin);

  sectionTasks.classList.toggle("hidden", !isTasks);
  sectionGuides.classList.toggle("hidden", !isGuides);
  if (sectionRag) sectionRag.classList.toggle("hidden", !isRag);
  if (sectionAdmin) sectionAdmin.classList.toggle("hidden", !isAdmin);

  if (isTasks) {
    tasksController.updateCalendarSize();
  } else if (isRag && ragController) {
    ragController.refreshUI();
  }
}

function applyUserRole(role) {
  currentUserRole = role || "member";
  const canAdmin = canAccessAdminPanel(currentUserRole);

  if (navAdminBtn) {
    navAdminBtn.classList.toggle("hidden", !canAdmin);
  }

  if (userRoleBadge) {
    if (currentUserRole === "master" || currentUserRole === "manager") {
      userRoleBadge.textContent = getRoleLabel(currentUserRole);
      userRoleBadge.className = `badge badge-role-${currentUserRole}`;
      userRoleBadge.classList.remove("hidden");
    } else {
      userRoleBadge.textContent = "";
      userRoleBadge.className = "badge hidden";
    }
  }

  if (guidesController) {
    guidesController.setUserRole(currentUserRole);
  }

  if (adminController) {
    if (canAdmin && currentUser) {
      adminController.subscribe(currentUser, currentUserRole);
    } else {
      adminController.unsubscribe();
    }
  }

  if (!canAdmin && sectionAdmin && !sectionAdmin.classList.contains("hidden")) {
    switchSection("tasks");
  }
}

// 모달 닫기 버튼 / 배경 클릭 / ESC 키 공통 처리
document.addEventListener("click", (event) => {
  const closeBtn = event.target.closest("[data-close-modal]");
  if (closeBtn) {
    closeModal(closeBtn.dataset.closeModal);
    return;
  }

  if (event.target.classList.contains("modal-backdrop")) {
    closeModal(event.target.id);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const openModals = document.querySelectorAll(".modal-backdrop:not(.hidden)");
  if (openModals.length) {
    closeModal(openModals[openModals.length - 1].id);
  }
});

// 업무, 가이드, RAG AI 도우미, 마스터 권한 관리 컨트롤러 초기화 (상호 참조 연결)
let tasksController = null;
let guidesController = null;
let ragController = null;
const adminController = createAdminController({ showToast });

guidesController = createGuidesController({
  showToast,
  openModal,
  closeModal,
  getTasks: () => (tasksController ? tasksController.getTasks() : []),
  onOpenTaskDetail: (taskId) => {
    switchSection("tasks");
    tasksController.openDetailModal(taskId);
  },
  onGuidesChanged: () => {
    if (tasksController) tasksController.refreshUI();
    if (ragController) ragController.refreshUI();
  },
});

ragController = createRagController({
  showToast,
  getGuides: () => (guidesController ? guidesController.getGuides() : []),
  getAllGuideTags: () => (guidesController ? guidesController.getAllGuideTags() : []),
  getCurrentUser: () => currentUser,
  saveRagLog,
  updateRagLogFeedback,
  onOpenGuideDetail: (guideId) => {
    guidesController.openDetailModal(guideId);
  },
});

tasksController = createTasksController({
  showToast,
  openModal,
  closeModal,
  findGuidesByTags: (tags) => guidesController.findGuidesByTags(tags),
  getAllGuideTags: () => guidesController.getAllGuideTags(),
  onOpenGuideDetail: (guideId) => {
    guidesController.openDetailModal(guideId);
  },
  onCreateGuideWithTags: (presetTags) => {
    guidesController.openCreateModal(presetTags);
  },
  onAskRagFromTask: (task) => {
    switchSection("rag");
    ragController.prefillFromTask(task);
  },
  onTasksChanged: () => {
    guidesController.refreshUI();
  },
});

// 상단 섹션 탭 이벤트
navTasksBtn.addEventListener("click", () => switchSection("tasks"));
navGuidesBtn.addEventListener("click", () => switchSection("guides"));
if (navRagBtn) {
  navRagBtn.addEventListener("click", () => switchSection("rag"));
}
if (navAdminBtn) {
  navAdminBtn.addEventListener("click", () => switchSection("admin"));
}

// 학과 샘플 데이터 원클릭 추가
btnLoadSample.addEventListener("click", async () => {
  if (!currentUser) return;
  if (
    !window.confirm(
      "학과 업무 예시 4건과 공유 업무 가이드 예시 3건을 추가하시겠습니까?"
    )
  ) {
    return;
  }

  btnLoadSample.disabled = true;
  try {
    await Promise.all([
      guidesController.seedSampleGuides(currentUser.uid, currentUser.email || ""),
      tasksController.seedSampleTasks(currentUser.uid),
    ]);
    showToast("샘플 학과 업무와 가이드가 추가되었습니다.", "success");
  } catch (error) {
    console.error("[Seed Sample Error]", error);
    showToast("샘플 데이터 추가 중 오류가 발생했습니다.", "error");
  } finally {
    btnLoadSample.disabled = false;
  }
});

// 인증 초기화 (활동정지 계정 로그인 즉시 차단 및 실시간 강제 로그아웃 포함)
const authController = initAuth({
  showToast,
  checkAccess: async (user) => {
    const status = await checkUserSuspension(user);
    if (status.suspended) {
      return {
        allowed: false,
        message: formatSuspendedMessage(status.reason),
      };
    }
    return { allowed: true };
  },
  onUserChange: (user) => {
    if (unsubscribeRole) {
      unsubscribeRole();
      unsubscribeRole = null;
    }

    currentUser = user;
    if (user) {
      const initialRole = isMasterEmail(user.email) ? "master" : "member";
      applyUserRole(initialRole);
      syncUserProfile(user);

      guidesController.subscribe(user.uid, user.email || "", initialRole);
      tasksController.subscribe(user.uid);

      unsubscribeRole = subscribeUserRole(
        user,
        (role) => {
          applyUserRole(role);
        },
        (reason) => {
          if (authController) {
            authController.forceSignOutWithError(formatSuspendedMessage(reason));
          }
        }
      );
      switchSection("tasks");
    } else {
      applyUserRole("member");
      guidesController.unsubscribe();
      tasksController.unsubscribe();
      adminController.unsubscribe();
      ragController.resetSession();
    }
  },
});
