// AI 업무 도우미 실행 로그(Tracing) 및 사용자 피드백 Firestore 저장 모듈
// BigQuery 동기화 스크립트(scripts/sync_firestore_to_bq.mjs)가 이 컬렉션을 BigQuery dept_warehouse.rag_logs로 적재합니다.

import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  updateDoc,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";

const RAG_LOGS_COLLECTION = "rag_logs";

export async function saveRagLog(record) {
  if (!record || !record.user_uid) return null;
  try {
    const docRef = await addDoc(collection(db, RAG_LOGS_COLLECTION), {
      user_uid: String(record.user_uid),
      user_email: String(record.user_email || ""),
      search_mode: String(record.search_mode || ""),
      selected_tags: Array.isArray(record.selected_tags) ? record.selected_tags : [],
      question: String(record.question || ""),
      model: String(record.model || ""),
      router_model: String(record.router_model || ""),
      retrieved_guide_ids: Array.isArray(record.retrieved_guide_ids)
        ? record.retrieved_guide_ids
        : [],
      retrieved_guide_titles: Array.isArray(record.retrieved_guide_titles)
        ? record.retrieved_guide_titles
        : [],
      retrieved_count: Number(record.retrieved_count) || 0,
      router_reason: String(record.router_reason || ""),
      answer: String(record.answer || ""),
      answer_length: Number(record.answer_length) || 0,
      stage1_latency_ms: Number(record.stage1_latency_ms) || 0,
      stage2_latency_ms: Number(record.stage2_latency_ms) || 0,
      total_latency_ms: Number(record.total_latency_ms) || 0,
      status: String(record.status || "success"),
      error_message: String(record.error_message || ""),
      feedback: null,
      feedback_at: null,
      created_at: serverTimestamp(),
    });
    return docRef.id;
  } catch (error) {
    console.warn("[RAG Log Save Skipped]", error);
    return null;
  }
}

export async function updateRagLogFeedback(logId, feedback) {
  if (!logId || (feedback !== "up" && feedback !== "down")) return false;
  try {
    await updateDoc(doc(db, RAG_LOGS_COLLECTION, logId), {
      feedback,
      feedback_at: serverTimestamp(),
    });
    return true;
  } catch (error) {
    console.warn("[RAG Feedback Save Failed]", error);
    return false;
  }
}
