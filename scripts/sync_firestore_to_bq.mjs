// Firestore 전체 컬렉션 -> BigQuery `software-todolist.dept_warehouse.*` 일괄 동기화 스크립트
// 대상 컬렉션: guides, tasks, users, manager_emails, rag_logs
// - BigQuery Sandbox(무료) 및 유료 모두 지원하는 Load Job(WRITE_TRUNCATE, 멱등성 보장) 방식
// - 인증 자동 감지:
//   1) GitHub Actions / 서버: 환경 변수 FIREBASE_SERVICE_ACCOUNT (JSON 문자열)
//   2) 로컬 터미널: firebase login 상태 (~/.config/configstore/firebase-tools.json)
// - 옵션: --only=guides,tasks  특정 컬렉션만 동기화

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROJECT_ID = process.env.GCP_PROJECT_ID || "software-todolist";
const DATASET_ID = process.env.BQ_DATASET_ID || "dept_warehouse";
const LOCATION = process.env.BQ_LOCATION || "asia-northeast3";

function readFsBool(fields, key) {
  const f = fields?.[key];
  return typeof f?.booleanValue === "boolean" ? f.booleanValue : false;
}

function readFsStr(fields, key) {
  const f = fields?.[key];
  return typeof f?.stringValue === "string" ? f.stringValue : null;
}

function readFsInt(fields, key) {
  const f = fields?.[key];
  if (!f) return null;
  if (f.integerValue !== undefined) return Number(f.integerValue);
  if (f.doubleValue !== undefined) return Math.round(Number(f.doubleValue));
  return null;
}

function readFsTimestamp(fields, key) {
  const f = fields?.[key];
  if (!f) return null;
  if (typeof f.timestampValue === "string") return f.timestampValue;
  if (typeof f.stringValue === "string" && f.stringValue) return f.stringValue;
  return null;
}

function readFsStrArray(fields, key) {
  const vals = fields?.[key]?.arrayValue?.values || [];
  return vals
    .map((v) => (typeof v.stringValue === "string" ? v.stringValue : ""))
    .filter(Boolean);
}

const TABLES = [
  {
    collection: "guides",
    tableId: "guides",
    friendlyName: "공유 업무 가이드",
    description: "Firestore guides 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "guide_id", type: "STRING", mode: "REQUIRED", description: "가이드 문서 ID" },
        { name: "uid", type: "STRING", mode: "NULLABLE", description: "작성자 UID" },
        { name: "author_email", type: "STRING", mode: "NULLABLE", description: "작성자 이메일" },
        { name: "title", type: "STRING", mode: "NULLABLE", description: "가이드 제목" },
        { name: "category", type: "STRING", mode: "NULLABLE", description: "가이드 분류" },
        { name: "tags", type: "STRING", mode: "REPEATED", description: "가이드 태그 목록" },
        { name: "content", type: "STRING", mode: "NULLABLE", description: "가이드 본문" },
        { name: "content_length", type: "INTEGER", mode: "NULLABLE", description: "본문 글자 수" },
        { name: "links", type: "STRING", mode: "NULLABLE", description: "참고 링크" },
        { name: "created_at", type: "TIMESTAMP", mode: "NULLABLE", description: "작성 시각" },
        { name: "updated_at", type: "TIMESTAMP", mode: "NULLABLE", description: "최종 수정 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      const content = readFsStr(f, "content") || "";
      return {
        guide_id: doc.name.split("/").pop(),
        uid: readFsStr(f, "uid"),
        author_email: readFsStr(f, "authorEmail"),
        title: readFsStr(f, "title"),
        category: readFsStr(f, "category"),
        tags: readFsStrArray(f, "tags"),
        content,
        content_length: content.length,
        links: readFsStr(f, "links"),
        created_at: readFsTimestamp(f, "createdAt") || doc.createTime || null,
        updated_at: readFsTimestamp(f, "updatedAt") || doc.updateTime || null,
        synced_at: syncedAt,
      };
    },
  },
  {
    collection: "tasks",
    tableId: "tasks",
    friendlyName: "학과 업무 할일",
    description: "Firestore tasks 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "task_id", type: "STRING", mode: "REQUIRED", description: "업무 문서 ID" },
        { name: "uid", type: "STRING", mode: "NULLABLE", description: "작성자 UID" },
        { name: "title", type: "STRING", mode: "NULLABLE", description: "업무 제목" },
        { name: "description", type: "STRING", mode: "NULLABLE", description: "상세 내용" },
        { name: "status", type: "STRING", mode: "NULLABLE", description: "진행 상태 (todo / in_progress / done)" },
        { name: "priority", type: "STRING", mode: "NULLABLE", description: "우선순위 (low / medium / high)" },
        { name: "start_date", type: "STRING", mode: "NULLABLE", description: "시작일 (YYYY-MM-DD)" },
        { name: "due_date", type: "STRING", mode: "NULLABLE", description: "마감일 (YYYY-MM-DD)" },
        { name: "tags", type: "STRING", mode: "REPEATED", description: "업무 태그 목록" },
        { name: "created_at", type: "TIMESTAMP", mode: "NULLABLE", description: "작성 시각" },
        { name: "updated_at", type: "TIMESTAMP", mode: "NULLABLE", description: "최종 수정 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      return {
        task_id: doc.name.split("/").pop(),
        uid: readFsStr(f, "uid"),
        title: readFsStr(f, "title"),
        description: readFsStr(f, "description"),
        status: readFsStr(f, "status"),
        priority: readFsStr(f, "priority"),
        start_date: readFsStr(f, "startDate"),
        due_date: readFsStr(f, "dueDate"),
        tags: readFsStrArray(f, "tags"),
        created_at: readFsTimestamp(f, "createdAt") || doc.createTime || null,
        updated_at: readFsTimestamp(f, "updatedAt") || doc.updateTime || null,
        synced_at: syncedAt,
      };
    },
  },
  {
    collection: "users",
    tableId: "users",
    friendlyName: "사용자 계정 및 권한",
    description: "Firestore users 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "uid", type: "STRING", mode: "REQUIRED", description: "사용자 UID" },
        { name: "email", type: "STRING", mode: "NULLABLE", description: "이메일" },
        { name: "email_lower", type: "STRING", mode: "NULLABLE", description: "소문자 이메일" },
        { name: "role", type: "STRING", mode: "NULLABLE", description: "권한 (master / manager / member)" },
        { name: "suspended", type: "BOOLEAN", mode: "NULLABLE", description: "활동정지 여부" },
        { name: "suspended_reason", type: "STRING", mode: "NULLABLE", description: "활동정지 사유" },
        { name: "suspended_at", type: "TIMESTAMP", mode: "NULLABLE", description: "활동정지 처리 시각" },
        { name: "suspended_by", type: "STRING", mode: "NULLABLE", description: "활동정지 처리자 이메일" },
        { name: "created_at", type: "TIMESTAMP", mode: "NULLABLE", description: "최초 가입 시각" },
        { name: "last_login_at", type: "TIMESTAMP", mode: "NULLABLE", description: "최근 로그인 시각" },
        { name: "updated_at", type: "TIMESTAMP", mode: "NULLABLE", description: "권한/정보 수정 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      return {
        uid: readFsStr(f, "uid") || doc.name.split("/").pop(),
        email: readFsStr(f, "email"),
        email_lower: readFsStr(f, "emailLower"),
        role: readFsStr(f, "role"),
        suspended: readFsBool(f, "suspended"),
        suspended_reason: readFsStr(f, "suspendedReason"),
        suspended_at: readFsTimestamp(f, "suspendedAt"),
        suspended_by: readFsStr(f, "suspendedBy"),
        created_at: readFsTimestamp(f, "createdAt") || doc.createTime || null,
        last_login_at: readFsTimestamp(f, "lastLoginAt"),
        updated_at: readFsTimestamp(f, "updatedAt") || doc.updateTime || null,
        synced_at: syncedAt,
      };
    },
  },
  {
    collection: "manager_emails",
    tableId: "manager_emails",
    friendlyName: "매니저 사전 지정 이메일",
    description: "Firestore manager_emails 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "email_lower", type: "STRING", mode: "REQUIRED", description: "소문자 이메일 (문서 ID)" },
        { name: "email", type: "STRING", mode: "NULLABLE", description: "이메일 원문" },
        { name: "assigned_by", type: "STRING", mode: "NULLABLE", description: "지정한 마스터 이메일" },
        { name: "assigned_at", type: "TIMESTAMP", mode: "NULLABLE", description: "지정 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      const id = doc.name.split("/").pop();
      return {
        email_lower: id,
        email: readFsStr(f, "email") || id,
        assigned_by: readFsStr(f, "assignedBy") || readFsStr(f, "grantedBy"),
        assigned_at: readFsTimestamp(f, "assignedAt") || readFsTimestamp(f, "grantedAt") || doc.createTime || null,
        synced_at: syncedAt,
      };
    },
  },
  {
    collection: "suspended_emails",
    tableId: "suspended_emails",
    friendlyName: "활동정지 이메일 목록",
    description: "Firestore suspended_emails 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "email_lower", type: "STRING", mode: "REQUIRED", description: "소문자 이메일 (문서 ID)" },
        { name: "email", type: "STRING", mode: "NULLABLE", description: "이메일 원문" },
        { name: "reason", type: "STRING", mode: "NULLABLE", description: "활동정지 사유" },
        { name: "suspended_by", type: "STRING", mode: "NULLABLE", description: "정지 처리자 이메일" },
        { name: "suspended_at", type: "TIMESTAMP", mode: "NULLABLE", description: "정지 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      const id = doc.name.split("/").pop();
      return {
        email_lower: id,
        email: readFsStr(f, "email") || id,
        reason: readFsStr(f, "reason"),
        suspended_by: readFsStr(f, "suspendedBy"),
        suspended_at: readFsTimestamp(f, "suspendedAt") || doc.createTime || null,
        synced_at: syncedAt,
      };
    },
  },
  {
    collection: "rag_logs",
    tableId: "rag_logs",
    friendlyName: "AI 업무 도우미 RAG 실행 로그",
    description: "Firestore rag_logs 컬렉션 전체 동기화",
    schema: {
      fields: [
        { name: "log_id", type: "STRING", mode: "REQUIRED", description: "로그 문서 ID" },
        { name: "created_at", type: "TIMESTAMP", mode: "NULLABLE", description: "질문 실행 시각" },
        { name: "user_uid", type: "STRING", mode: "NULLABLE", description: "질문 계정 UID" },
        { name: "user_email", type: "STRING", mode: "NULLABLE", description: "질문 계정 이메일" },
        { name: "search_mode", type: "STRING", mode: "NULLABLE", description: "검색 방식 (smart / smart_fast_path / all / fast)" },
        { name: "selected_tags", type: "STRING", mode: "REPEATED", description: "선택 태그 목록" },
        { name: "question", type: "STRING", mode: "NULLABLE", description: "사용자 질문 원문" },
        { name: "model", type: "STRING", mode: "NULLABLE", description: "답변 생성 AI 모델 ID" },
        { name: "router_model", type: "STRING", mode: "NULLABLE", description: "1단계 라우터 모델 ID" },
        { name: "retrieved_guide_ids", type: "STRING", mode: "REPEATED", description: "참조된 가이드 ID 목록" },
        { name: "retrieved_guide_titles", type: "STRING", mode: "REPEATED", description: "참조된 가이드 제목 목록" },
        { name: "retrieved_count", type: "INTEGER", mode: "NULLABLE", description: "참조된 가이드 건수" },
        { name: "router_reason", type: "STRING", mode: "NULLABLE", description: "1단계 라우터 선별 사유" },
        { name: "answer", type: "STRING", mode: "NULLABLE", description: "AI 답변 원문" },
        { name: "answer_length", type: "INTEGER", mode: "NULLABLE", description: "답변 글자 수" },
        { name: "stage1_latency_ms", type: "INTEGER", mode: "NULLABLE", description: "1단계 소요 시간(ms)" },
        { name: "stage2_latency_ms", type: "INTEGER", mode: "NULLABLE", description: "2단계 소요 시간(ms)" },
        { name: "total_latency_ms", type: "INTEGER", mode: "NULLABLE", description: "전체 소요 시간(ms)" },
        { name: "status", type: "STRING", mode: "NULLABLE", description: "상태 (success / error / aborted)" },
        { name: "error_message", type: "STRING", mode: "NULLABLE", description: "오류 메시지" },
        { name: "feedback", type: "STRING", mode: "NULLABLE", description: "사용자 평가 (up / down)" },
        { name: "feedback_at", type: "TIMESTAMP", mode: "NULLABLE", description: "평가 시각" },
        { name: "synced_at", type: "TIMESTAMP", mode: "REQUIRED", description: "BigQuery 동기화 시각" },
      ],
    },
    mapDoc: (doc, syncedAt) => {
      const f = doc.fields || {};
      return {
        log_id: doc.name.split("/").pop(),
        created_at: readFsTimestamp(f, "created_at") || doc.createTime || null,
        user_uid: readFsStr(f, "user_uid"),
        user_email: readFsStr(f, "user_email"),
        search_mode: readFsStr(f, "search_mode"),
        selected_tags: readFsStrArray(f, "selected_tags"),
        question: readFsStr(f, "question"),
        model: readFsStr(f, "model"),
        router_model: readFsStr(f, "router_model"),
        retrieved_guide_ids: readFsStrArray(f, "retrieved_guide_ids"),
        retrieved_guide_titles: readFsStrArray(f, "retrieved_guide_titles"),
        retrieved_count: readFsInt(f, "retrieved_count"),
        router_reason: readFsStr(f, "router_reason"),
        answer: readFsStr(f, "answer"),
        answer_length: readFsInt(f, "answer_length"),
        stage1_latency_ms: readFsInt(f, "stage1_latency_ms"),
        stage2_latency_ms: readFsInt(f, "stage2_latency_ms"),
        total_latency_ms: readFsInt(f, "total_latency_ms"),
        status: readFsStr(f, "status"),
        error_message: readFsStr(f, "error_message"),
        feedback: readFsStr(f, "feedback"),
        feedback_at: readFsTimestamp(f, "feedback_at"),
        synced_at: syncedAt,
      };
    },
  },
];

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getAccessTokenFromServiceAccount(saJsonStr) {
  const sa = JSON.parse(saJsonStr);
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope:
        "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/bigquery",
      aud: sa.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const unsigned = `${header}.${claim}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), sa.private_key);
  const jwt = `${unsigned}.${base64UrlEncode(signature)}`;

  const res = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`서비스 계정 토큰 발급 실패: ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

async function getAccessTokenFromFirebaseCli() {
  const cfgPath = path.join(os.homedir(), ".config/configstore/firebase-tools.json");
  if (!fs.existsSync(cfgPath)) return null;
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const tokens = cfg.tokens || {};
  if (tokens.access_token && tokens.expires_at && Date.now() < tokens.expires_at - 60_000) {
    return tokens.access_token;
  }
  const fbAuthPath = "/usr/local/lib/node_modules/firebase-tools/lib/auth.js";
  if (fs.existsSync(fbAuthPath) && tokens.refresh_token) {
    const authMod = await import("file://" + fbAuthPath);
    if (typeof authMod.getAccessToken === "function") {
      const res = await authMod.getAccessToken(tokens.refresh_token, []);
      if (res?.access_token) return res.access_token;
    }
  }
  return tokens.access_token || null;
}

async function getAccessToken() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return getAccessTokenFromServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT);
  }
  const cliToken = await getAccessTokenFromFirebaseCli();
  if (cliToken) return cliToken;
  throw new Error(
    "인증 정보를 찾을 수 없습니다. FIREBASE_SERVICE_ACCOUNT 환경 변수 또는 로컬 firebase login 상태가 필요합니다."
  );
}

async function ensureDatasetAndTables(token, targetTables) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  const dsRes = await fetch(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT_ID}/datasets`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        datasetReference: { projectId: PROJECT_ID, datasetId: DATASET_ID },
        location: LOCATION,
        friendlyName: "학과 업무 관리 전체 데이터 (Firestore 동기화)",
        description: "Firestore guides/tasks/users/manager_emails/rag_logs 통합 분석 데이터셋",
      }),
    }
  );
  if (dsRes.status !== 409 && !dsRes.ok) {
    throw new Error(`BigQuery 데이터셋 생성 실패 (${dsRes.status}): ${await dsRes.text()}`);
  }

  for (const spec of targetTables) {
    const tbRes = await fetch(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT_ID}/datasets/${DATASET_ID}/tables`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          tableReference: {
            projectId: PROJECT_ID,
            datasetId: DATASET_ID,
            tableId: spec.tableId,
          },
          friendlyName: spec.friendlyName,
          description: spec.description,
          schema: spec.schema,
        }),
      }
    );
    if (tbRes.status !== 409 && !tbRes.ok) {
      throw new Error(
        `BigQuery 테이블(${spec.tableId}) 생성 실패 (${tbRes.status}): ${await tbRes.text()}`
      );
    }
  }
}

async function fetchCollectionDocs(token, collectionName) {
  const docs = [];
  let pageToken = "";
  do {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}`
    );
    url.searchParams.set("pageSize", "300");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(
        `Firestore ${collectionName} 조회 실패 (${res.status}): ${await res.text()}`
      );
    }
    const data = await res.json();
    docs.push(...(data.documents || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken);

  return docs;
}

async function loadTableToBigQuery(token, spec, rows) {
  const ndjson = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const metadata = {
    jobReference: {
      projectId: PROJECT_ID,
      location: LOCATION,
    },
    configuration: {
      load: {
        destinationTable: {
          projectId: PROJECT_ID,
          datasetId: DATASET_ID,
          tableId: spec.tableId,
        },
        schema: spec.schema,
        sourceFormat: "NEWLINE_DELIMITED_JSON",
        writeDisposition: "WRITE_TRUNCATE",
        createDisposition: "CREATE_IF_NEEDED",
      },
    },
  };

  const boundary = `bq_sync_${spec.tableId}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n` +
    `${ndjson}\r\n` +
    `--${boundary}--\r\n`;

  const uploadRes = await fetch(
    `https://bigquery.googleapis.com/upload/bigquery/v2/projects/${PROJECT_ID}/jobs?uploadType=multipart`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const job = await uploadRes.json();
  if (!uploadRes.ok) {
    throw new Error(
      `BigQuery Load Job(${spec.tableId}) 생성 실패 (${uploadRes.status}): ${JSON.stringify(job)}`
    );
  }

  const jobId = job?.jobReference?.jobId;
  for (let i = 0; i < 30; i++) {
    const statusRes = await fetch(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT_ID}/jobs/${encodeURIComponent(
        jobId
      )}?location=${encodeURIComponent(LOCATION)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const statusData = await statusRes.json();
    if (!statusRes.ok) {
      throw new Error(`BigQuery Job 상태 조회 실패: ${JSON.stringify(statusData)}`);
    }
    if (statusData?.status?.state === "DONE") {
      if (statusData.status.errorResult) {
        throw new Error(
          `BigQuery Load Job(${spec.tableId}) 실패: ${JSON.stringify(statusData.status.errorResult)}`
        );
      }
      return Number(statusData?.statistics?.load?.outputRows || rows.length);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`BigQuery Load Job(${spec.tableId}, ${jobId}) 타임아웃`);
}

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="));
  const onlySet = onlyArg
    ? new Set(
        onlyArg
          .slice("--only=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      )
    : null;

  const targetTables = onlySet
    ? TABLES.filter((t) => onlySet.has(t.collection) || onlySet.has(t.tableId))
    : TABLES;

  const token = await getAccessToken();
  await ensureDatasetAndTables(token, targetTables);
  const syncedAt = new Date().toISOString();

  console.log(
    `=== Firestore -> BigQuery (${PROJECT_ID}.${DATASET_ID}) 전체 동기화 시작 ===`
  );

  for (const spec of targetTables) {
    const docs = await fetchCollectionDocs(token, spec.collection);
    if (!docs.length) {
      console.log(`- ${spec.collection.padEnd(15)} : 0건 (빈 테이블 유지)`);
      continue;
    }
    const rows = docs.map((d) => spec.mapDoc(d, syncedAt));
    const loaded = await loadTableToBigQuery(token, spec, rows);
    console.log(
      `- ${spec.collection.padEnd(15)} : ${loaded}행 적재 완료 -> ${DATASET_ID}.${spec.tableId}`
    );
  }

  console.log("=== 모든 컬렉션 BigQuery 동기화 완료 ===");
}

main().catch((err) => {
  console.error("SYNC ERROR:", err.message);
  process.exit(1);
});
