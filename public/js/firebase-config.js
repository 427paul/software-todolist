// Firebase 초기화 및 설정 모듈
// 실제 배포/테스트 전 아래 firebaseConfig 값을 Firebase 콘솔의 웹 앱 설정으로 교체하세요.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyBpZFwkSMalDGLlP49QzFPJ-3W_RnybCdI",
  authDomain: "software-todolist.firebaseapp.com",
  projectId: "software-todolist",
  storageBucket: "software-todolist.firebasestorage.app",
  messagingSenderId: "1089554788769",
  appId: "1:1089554788769:web:4241e1884221ccb0141be0",
  measurementId: "G-4PM2NQBXRZ"
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.startsWith("YOUR_") &&
    firebaseConfig.projectId &&
    !firebaseConfig.projectId.startsWith("YOUR_")
);

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
