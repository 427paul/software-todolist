// 이메일/비밀번호 회원가입, 로그인, 로그아웃 및 세션 상태 관리

import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth, isFirebaseConfigured } from "./firebase-config.js";

let authMode = "login"; // "login" | "signup"

const elements = {
  loadingOverlay: document.getElementById("loading-overlay"),
  configWarning: document.getElementById("config-warning"),
  authView: document.getElementById("auth-view"),
  appView: document.getElementById("app-view"),
  tabLogin: document.getElementById("tab-login"),
  tabSignup: document.getElementById("tab-signup"),
  authForm: document.getElementById("auth-form"),
  emailInput: document.getElementById("auth-email"),
  passwordInput: document.getElementById("auth-password"),
  confirmGroup: document.getElementById("auth-password-confirm-group"),
  confirmInput: document.getElementById("auth-password-confirm"),
  errorBox: document.getElementById("auth-error"),
  submitBtn: document.getElementById("auth-submit-btn"),
  userEmail: document.getElementById("user-email"),
  logoutBtn: document.getElementById("btn-logout"),
};

function mapAuthError(code) {
  switch (code) {
    case "auth/invalid-email":
      return "올바른 이메일 형식을 입력해주세요.";
    case "auth/user-disabled":
      return "비활성화된 계정입니다. 관리자에게 문의하세요.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "이메일 또는 비밀번호가 올바르지 않습니다.";
    case "auth/email-already-in-use":
      return "이미 가입된 이메일 주소입니다.";
    case "auth/weak-password":
      return "비밀번호는 6자 이상으로 설정해주세요.";
    case "auth/too-many-requests":
      return "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해주세요.";
    case "auth/network-request-failed":
      return "네트워크 연결을 확인해주세요.";
    case "auth/operation-not-allowed":
      return "Firebase 콘솔에서 이메일/비밀번호 로그인을 활성화해주세요.";
    case "auth/invalid-api-key":
    case "auth/configuration-not-found":
      return "Firebase 설정(firebase-config.js)이 올바르지 않습니다.";
    default:
      return "인증 처리 중 오류가 발생했습니다. 설정과 입력값을 확인해주세요.";
  }
}

function showAuthError(message) {
  if (!message) {
    elements.errorBox.textContent = "";
    elements.errorBox.classList.add("hidden");
    return;
  }
  elements.errorBox.textContent = message;
  elements.errorBox.classList.remove("hidden");
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignup = mode === "signup";

  elements.tabLogin.classList.toggle("active", !isSignup);
  elements.tabLogin.setAttribute("aria-selected", String(!isSignup));
  elements.tabSignup.classList.toggle("active", isSignup);
  elements.tabSignup.setAttribute("aria-selected", String(isSignup));

  elements.confirmGroup.classList.toggle("hidden", !isSignup);
  elements.confirmInput.required = isSignup;
  elements.passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
  elements.submitBtn.textContent = isSignup ? "회원가입" : "로그인";
  showAuthError("");
}

export function initAuth({ onUserChange, showToast }) {
  if (!isFirebaseConfigured) {
    elements.configWarning.classList.remove("hidden");
  }

  elements.tabLogin.addEventListener("click", () => setAuthMode("login"));
  elements.tabSignup.addEventListener("click", () => setAuthMode("signup"));

  elements.authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showAuthError("");

    if (!isFirebaseConfigured) {
      showAuthError(
        "public/js/firebase-config.js 파일에 실제 Firebase 프로젝트 설정을 입력한 뒤 다시 시도하세요."
      );
      return;
    }

    const email = elements.emailInput.value.trim();
    const password = elements.passwordInput.value;
    const confirmPassword = elements.confirmInput.value;

    if (!email || !password) {
      showAuthError("이메일과 비밀번호를 모두 입력해주세요.");
      return;
    }

    if (password.length < 6) {
      showAuthError("비밀번호는 6자 이상 입력해주세요.");
      return;
    }

    if (authMode === "signup" && password !== confirmPassword) {
      showAuthError("비밀번호 확인이 일치하지 않습니다.");
      return;
    }

    elements.submitBtn.disabled = true;
    const originalLabel = elements.submitBtn.textContent;
    elements.submitBtn.textContent = authMode === "signup" ? "가입 처리 중..." : "로그인 중...";

    try {
      if (authMode === "signup") {
        await createUserWithEmailAndPassword(auth, email, password);
        showToast("회원가입이 완료되었습니다.", "success");
      } else {
        await signInWithEmailAndPassword(auth, email, password);
        showToast("로그인되었습니다.", "success");
      }
      elements.authForm.reset();
      setAuthMode("login");
    } catch (error) {
      console.error("[Auth Error]", error);
      showAuthError(mapAuthError(error.code));
    } finally {
      elements.submitBtn.disabled = false;
      elements.submitBtn.textContent = originalLabel;
    }
  });

  elements.logoutBtn.addEventListener("click", async () => {
    try {
      await signOut(auth);
      showToast("로그아웃되었습니다.");
    } catch (error) {
      console.error("[SignOut Error]", error);
      showToast("로그아웃 중 오류가 발생했습니다.", "error");
    }
  });

  if (!isFirebaseConfigured) {
    elements.loadingOverlay.classList.add("hidden");
    elements.authView.classList.remove("hidden");
    elements.appView.classList.add("hidden");
    onUserChange(null);
    return;
  }

  onAuthStateChanged(auth, (user) => {
    elements.loadingOverlay.classList.add("hidden");

    if (user) {
      elements.userEmail.textContent = user.email || "";
      elements.authView.classList.add("hidden");
      elements.appView.classList.remove("hidden");
    } else {
      elements.userEmail.textContent = "";
      elements.appView.classList.add("hidden");
      elements.authView.classList.remove("hidden");
    }

    onUserChange(user);
  });
}
