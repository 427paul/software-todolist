// 3가지 RAG 검색 방식(smart / all / fast) 자동 벤치마크 및 리포트 생성 스크립트
// 사용법:
//   1) 검색 재현율만 무료 오프라인 측정:
//      node eval/run_eval.mjs --retrieval-only
//   2) 전체 3모드(smart, all, fast) 실제 Gemini API 정확도·속도·토큰 벤치마크:
//      GEMINI_API_KEY="YOUR_KEY" node eval/run_eval.mjs --model=gemini-3.8-flash
//   옵션:
//      --modes=smart,all,fast   실행할 모드 지정
//      --limit=12               문항 수 제한 (빠른 테스트 시 --limit=3)
//      --no-judge               LLM-as-a-Judge 채점 생략 (규칙 기반 팩트 체크만)
//      --model=gemini-3.8-flash 사용할 Gemini 모델 ID (--model=auto 시 자동 조회)
//      --list-models            API 키로 호출 가능한 모델 목록 조회 후 종료
//      --delay-ms=800           API 호출 간 대기 시간(ms, 무료 한도 429 방지)
//      --resume                 이전 eval/results.json에서 완료된 문항을 건너뛰고 이어서 실행

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RAG_PROMPT_TEMPLATE,
  buildGuideCatalogIndex,
  retrieveGuides,
  shouldUseSmartRouter,
} from "../public/js/rag.js";

const PROJECT_ID = "software-todolist";
const MAX_GUIDES_DEFAULT = 7;

function parseArgs() {
  const args = process.argv.slice(2);
  const getVal = (prefix, fallback) => {
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
  };
  return {
    retrievalOnly: args.includes("--retrieval-only"),
    listModels: args.includes("--list-models"),
    noJudge: args.includes("--no-judge"),
    resume: args.includes("--resume"),
    model: getVal("--model=", process.env.GEMINI_MODEL || "auto"),
    delayMs: Math.max(0, Number(getVal("--delay-ms=", "800")) || 0),
    modes: getVal("--modes=", "smart,all,fast")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    limit: Number(getVal("--limit=", "999")) || 999,
    maxGuides: Number(getVal("--max-guides=", String(MAX_GUIDES_DEFAULT))) || MAX_GUIDES_DEFAULT,
    guidesCache: getVal("--guides-cache=", "eval/guides_snapshot.json"),
  };
}

async function getFirebaseAccessToken() {
  const cfgPath = path.join(os.homedir(), ".config", "configstore", "firebase-tools.json");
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

async function loadGuides(cachePath) {
  const token = await getFirebaseAccessToken();
  if (token) {
    try {
      const res = await fetch(
        `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/guides?pageSize=200`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.ok) {
        const data = await res.json();
        const guides = (data.documents || []).map((d) => ({
          id: d.name.split("/").pop(),
          uid: d.fields?.uid?.stringValue || "",
          authorEmail: d.fields?.authorEmail?.stringValue || "",
          title: d.fields?.title?.stringValue || "",
          category: d.fields?.category?.stringValue || "기타",
          tags: (d.fields?.tags?.arrayValue?.values || []).map((v) => v.stringValue),
          content: d.fields?.content?.stringValue || "",
          links: d.fields?.links?.stringValue || "",
        }));
        fs.writeFileSync(cachePath, JSON.stringify(guides, null, 2), "utf8");
        console.log(`[GUIDES] Firestore에서 실시간 ${guides.length}건 로드 완료 (스냅샷 저장: ${cachePath})`);
        return guides;
      }
    } catch (err) {
      console.warn(`[WARN] Firestore 조회 실패, 캐시 사용 시도: ${err.message}`);
    }
  }

  if (fs.existsSync(cachePath)) {
    const guides = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    console.log(`[GUIDES] 로컬 스냅샷(${cachePath})에서 ${guides.length}건 로드`);
    return guides;
  }

  throw new Error(
    "Firestore 가이드 로드 실패: firebase login 상태이거나 eval/guides_snapshot.json이 필요합니다."
  );
}

function buildRetrievedContext(matches) {
  return matches
    .map(({ guide, matchedTags }, index) => {
      const tagText = (guide.tags || []).map((t) => `#${t}`).join(", ");
      const matchedText = matchedTags.length
        ? matchedTags.map((t) => `#${t}`).join(", ")
        : "키워드 일치";
      const lines = [
        `=== [참고 가이드 ${index + 1}] ===`,
        `제목: ${guide.title || "(제목 없음)"}`,
        `분류: ${guide.category || "기타"}`,
        `태그: ${tagText || "없음"}`,
        `일치 태그: ${matchedText}`,
        `작성자: ${guide.authorEmail || "구성원"}`,
        `내용:`,
        String(guide.content || "").trim(),
      ];
      if (guide.links) lines.push(`참고 링크:\n${String(guide.links).trim()}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

function buildFinalPrompt(matches, questionText, selectedTags) {
  const retrievedGuidesText = buildRetrievedContext(matches);
  const userParts = [];
  if (selectedTags.length) {
    userParts.push(`[선택한 업무 태그] ${selectedTags.map((t) => `#${t}`).join(", ")}`);
  }
  userParts.push(questionText.trim());
  return RAG_PROMPT_TEMPLATE.replace("{{retrieved_guides}}", retrievedGuidesText).replace(
    "{{user_question}}",
    userParts.join("\n\n")
  );
}

function parseRouterJson(rawText) {
  const text = String(rawText || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  const jsonStr = start !== -1 && end > start ? candidate.slice(start, end + 1) : candidate;
  const parsed = JSON.parse(jsonStr);
  return {
    selectedIds: Array.isArray(parsed.selected_ids)
      ? parsed.selected_ids.map((id) => String(id).trim()).filter(Boolean)
      : [],
    reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "",
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchAvailableModels(apiKey) {
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
    { headers: { "x-goog-api-key": apiKey } }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`모델 목록 조회 실패 (HTTP ${res.status}): ${data?.error?.message || ""}`);
  }
  return (data.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter((id) => id.startsWith("gemini-") && !/(embedding|imagen|veo|tts|image|audio)/i.test(id));
}

async function resolveModel(apiKey, requestedModel) {
  if (requestedModel && requestedModel !== "auto") return requestedModel;
  const models = await fetchAvailableModels(apiKey);
  if (!models.length) throw new Error("사용 가능한 Gemini 텍스트 모델을 찾지 못했습니다.");
  const preferred = models.find((id) => /flash/i.test(id) && !/lite/i.test(id)) || models[0];
  console.log(`[MODEL] 자동 선택된 모델: ${preferred} (조회 가능 ${models.length}개)`);
  return preferred;
}

async function callGemini({ apiKey, model, prompt, temperature = 0.15, responseMimeType = null, maxRetries = 3 }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;
  const generationConfig = { temperature };
  if (responseMimeType) generationConfig.responseMimeType = responseMimeType;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const t0 = Date.now();
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig,
      }),
    });
    const latencyMs = Date.now() - t0;
    const data = await res.json().catch(() => ({}));

    if ((res.status === 429 || res.status === 503) && attempt < maxRetries) {
      const waitMs = (attempt + 1) * 5000;
      process.stdout.write(`[HTTP ${res.status}, ${waitMs / 1000}s 대기 후 재시도] `);
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      throw new Error(`Gemini HTTP ${res.status}: ${data?.error?.message || JSON.stringify(data)}`);
    }
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || "")
      .join("\n")
      .trim();
    const usage = data?.usageMetadata || {};
    return {
      text,
      latencyMs,
      promptTokens: usage.promptTokenCount || 0,
      candidateTokens: usage.candidatesTokenCount || 0,
      totalTokens: usage.totalTokenCount || 0,
    };
  }
  throw new Error("Gemini API 재시도 한도 초과");
}

function evaluateDeterministicFacts(answerText, item) {
  const normalized = String(answerText || "").toLowerCase();
  const compactAnswer = normalized.replace(/\s+/g, "");
  const checkpointResults = (item.checkpoints || []).map((cp) => {
    const passed = (cp.mustIncludeAny || []).some((kw) => {
      const kwLower = String(kw).toLowerCase();
      return (
        normalized.includes(kwLower) ||
        compactAnswer.includes(kwLower.replace(/\s+/g, ""))
      );
    });
    return { label: cp.label, passed };
  });

  let hallucinationTrapTriggered = false;
  for (const pat of item.forbiddenPatterns || []) {
    if (new RegExp(pat, "i").test(answerText)) {
      hallucinationTrapTriggered = true;
    }
  }

  const passedCount = checkpointResults.filter((c) => c.passed).length;
  const totalCount = checkpointResults.length || 1;
  const rawPct = Math.round((passedCount / totalCount) * 100);
  const scorePct = hallucinationTrapTriggered ? 0 : rawPct;

  return {
    passedCount,
    totalCount,
    scorePct,
    hallucinationTrapTriggered,
    missed: checkpointResults.filter((c) => !c.passed).map((c) => c.label),
  };
}

function computeRetrievalRecall(retrievedIds, expectedIds) {
  if (!expectedIds?.length) return 100;
  const set = new Set(retrievedIds);
  const hit = expectedIds.filter((id) => set.has(id)).length;
  return Math.round((hit / expectedIds.length) * 100);
}

async function judgeAnswerWithLLM({ apiKey, model, item, answerText }) {
  const judgePrompt = `당신은 대학 학과 행정 RAG 시스템의 엄격한 평가 채점관입니다.
[질문], [PDF 원문 정답(Ground Truth)], [필수 체크포인트]와 [AI 모델 답변]을 비교해 객관적으로 채점하세요.

[질문]
${item.question}

[PDF 원문 정답]
${item.groundTruth}

[필수 체크포인트]
${item.checkpoints.map((c, i) => `${i + 1}. ${c.label}`).join("\n")}

[AI 모델 답변]
${answerText}

아래 JSON 형식으로만 채점 결과를 응답하세요:
{
  "accuracy_score": 0~100 정수 (정답 대비 사실 정확도·핵심 누락 없음 기준),
  "conciseness_score": 0~100 정수 (질문에 필요한 내용 위주로 군더더기 없이 답변했는지),
  "hallucination": true 또는 false (PDF 원문에 없는 숫자·규정·비밀번호 등을 지어냈으면 true),
  "summary": "채점 근거 한 문장 요약"
}`;

  const res = await callGemini({
    apiKey,
    model,
    prompt: judgePrompt,
    temperature: 0.0,
    responseMimeType: "application/json",
  });
  const text = res.text;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const parsed = JSON.parse(start !== -1 && end > start ? text.slice(start, end + 1) : text);
  return {
    accuracyScore: Number(parsed.accuracy_score) || 0,
    concisenessScore: Number(parsed.conciseness_score) || 0,
    hallucination: Boolean(parsed.hallucination),
    summary: String(parsed.summary || ""),
  };
}

async function runSingleMode({ mode, item, guides, apiKey, model, maxGuides, noJudge }) {
  const localRetrieval = retrieveGuides(guides, item.tags, item.question, maxGuides);
  let finalMatches = localRetrieval.matches;
  let stage1LatencyMs = 0;
  let stage1Tokens = 0;
  let stage1PromptTokens = 0;
  let stage1CandidateTokens = 0;
  let routerReason = "";
  let apiCalls = 1;

  if (mode === "all") {
    finalMatches = guides.map((guide) => ({
      guide,
      matchedTags: (guide.tags || []).filter((t) => item.tags.includes(t)),
    }));
  } else if (mode === "smart") {
    const needsRouter = shouldUseSmartRouter(localRetrieval, item.tags);
    if (!needsRouter) {
      apiCalls = 1;
      routerReason = "로컬 매칭 확실 -> 1단계 생략";
    } else {
      apiCalls = 2;
      const routerTargetMax = Math.min(maxGuides, 5);
      const catalog = buildGuideCatalogIndex(guides);
      const tagLine = item.tags.length
        ? item.tags.map((t) => `#${t}`).join(", ")
        : "(선택 태그 없음)";
      const routerPrompt = `당신은 대학 학과 행정업무 RAG 시스템의 문서 선별 라우터입니다.
아래 [전체 가이드 목차]를 보고 [사용자 질문]과 [선택 태그]에 빠짐없이 정확하게 답하기 위해 반드시 읽어야 할 가이드 ID를 선별하세요.

[선별 규칙]
1. 복합 상황(예산 + 구매 품목 + 기안 양식 + 결재선 + 지출결의 + 학과 실명 가이드)인 경우 관련된 모든 축의 가이드를 빠짐없이 선택하세요.
2. 질문과 무관한 다른 예산 전용 가이드는 제외하세요.
3. 중요도가 높은 순서대로 최대 ${routerTargetMax}개의 ID만 선택하세요.
4. 반드시 아래 JSON 형식으로만 간결하게 응답하세요 (reason은 25자 이내 한국어 한 줄).
{"selected_ids": ["가이드ID1", "가이드ID2"], "reason": "선별 핵심 25자 이내 요약"}

[선택 태그]
${tagLine}

[사용자 질문]
${item.question}

[전체 가이드 목차]
${catalog}`;

      const stage1 = await callGemini({
        apiKey,
        model,
        prompt: routerPrompt,
        temperature: 0.0,
        responseMimeType: "application/json",
      });
      stage1LatencyMs = stage1.latencyMs;
      stage1Tokens = stage1.totalTokens;
      stage1PromptTokens = stage1.promptTokens;
      stage1CandidateTokens = stage1.candidateTokens;

      try {
        const routed = parseRouterJson(stage1.text);
        routerReason = routed.reason;
        const guideById = new Map(guides.map((g) => [g.id, g]));
        const localTagMap = new Map(
          localRetrieval.matches.map((m) => [m.guide.id, m.matchedTags])
        );
        const merged = [];
        const seen = new Set();
        for (const id of routed.selectedIds) {
          const guide = guideById.get(id);
          if (!guide || seen.has(id)) continue;
          seen.add(id);
          const mt = localTagMap.get(id) || [];
          merged.push({ guide, matchedTags: mt.length ? mt : ["AI 선별"] });
        }
        const localTopScore = localRetrieval.matches[0]?.score || 0;
        for (const m of localRetrieval.matches) {
          if (merged.length >= routerTargetMax) break;
          if (seen.has(m.guide.id)) continue;
          if (merged.length >= 2 && m.score < localTopScore * 0.55) break;
          seen.add(m.guide.id);
          merged.push(m);
        }
        if (merged.length) finalMatches = merged.slice(0, maxGuides);
      } catch {
        routerReason = "(라우터 파싱 실패 -> 로컬 폴백)";
      }
    }
  }

  const retrievedIds = finalMatches.map((m) => m.guide.id);
  const retrievalRecallPct = computeRetrievalRecall(retrievedIds, item.expectedGuides);
  const prompt = buildFinalPrompt(finalMatches, item.question, item.tags);
  const stage2 = await callGemini({
    apiKey,
    model,
    prompt,
    temperature: 0.15,
  });

  const det = evaluateDeterministicFacts(stage2.text, item);
  let judge = null;
  if (!noJudge) {
    try {
      judge = await judgeAnswerWithLLM({
        apiKey,
        model,
        item,
        answerText: stage2.text,
      });
    } catch (err) {
      judge = {
        accuracyScore: null,
        concisenessScore: null,
        hallucination: false,
        summary: `Judge 오류: ${err.message}`,
      };
    }
  }

  return {
    mode,
    apiCalls,
    retrievedCount: retrievedIds.length,
    retrievedIds,
    retrievalRecallPct,
    routerReason,
    stage1LatencyMs,
    stage2LatencyMs: stage2.latencyMs,
    totalLatencyMs: stage1LatencyMs + stage2.latencyMs,
    promptTokens: stage1PromptTokens + stage2.promptTokens,
    candidateTokens: stage1CandidateTokens + stage2.candidateTokens,
    totalTokens: stage1Tokens + stage2.totalTokens,
    factScorePct: det.scorePct,
    factPassed: `${det.passedCount}/${det.totalCount}`,
    factMissed: det.missed,
    hallucinationTrap: det.hallucinationTrapTriggered,
    judge,
    answerPreview: stage2.text.slice(0, 600),
    answerFull: stage2.text,
  };
}

function avg(arr) {
  const valid = arr.filter((v) => typeof v === "number" && !Number.isNaN(v));
  if (!valid.length) return 0;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function generateMarkdownReport({ model, guidesCount, modes, results }) {
  const modeNames = {
    smart: "AI 스마트 선별 + 태그 (추천)",
    all: "전체 가이드 직접 참조 (PDF급)",
    fast: "태그·키워드 빠른 검색 (1회 호출)",
  };

  const lines = [
    `# AI 업무 도우미 RAG 3종 검색 방식 성능 평가 리포트`,
    "",
    `- **평가 일시**: ${new Date().toISOString()}`,
    `- **평가 모델**: \`${model}\``,
    `- **Firestore 가이드 수**: ${guidesCount}건`,
    `- **평가 문항 수**: ${results.length}문항 (PDF 6건 원문 기반)`,
    "",
    "## 1. 검색 방식별 종합 성능 비교",
    "",
    "| 검색 방식 | 검색 재현율(Recall) | 팩트 체크율 | LLM 채점 정확도 | 간결성 점수 | 환각 발생 | 평균 응답 속도 | 평균 총 토큰 | API 호출 |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];

  for (const mode of modes) {
    const modeRows = results.map((r) => r.modes[mode]).filter(Boolean);
    const avgRecall = avg(modeRows.map((x) => x.retrievalRecallPct)).toFixed(1);
    const avgFact = avg(modeRows.map((x) => x.factScorePct)).toFixed(1);
    const judgeAccs = modeRows.map((x) => x.judge?.accuracyScore).filter((v) => typeof v === "number");
    const judgeConcs = modeRows.map((x) => x.judge?.concisenessScore).filter((v) => typeof v === "number");
    const avgJudgeAcc = judgeAccs.length ? `${avg(judgeAccs).toFixed(1)}%` : "-";
    const avgJudgeConc = judgeConcs.length ? `${avg(judgeConcs).toFixed(1)}%` : "-";
    const hallCount = modeRows.filter((x) => x.hallucinationTrap || x.judge?.hallucination).length;
    const avgLatencySec = (avg(modeRows.map((x) => x.totalLatencyMs)) / 1000).toFixed(2);
    const avgTokens = Math.round(avg(modeRows.map((x) => x.totalTokens))).toLocaleString();
    const calls = mode === "smart" ? "2회" : "1회";

    lines.push(
      `| **${modeNames[mode] || mode}** | ${avgRecall}% | ${avgFact}% | ${avgJudgeAcc} | ${avgJudgeConc} | ${hallCount}건 | ${avgLatencySec}초 | ${avgTokens} | ${calls} |`
    );
  }

  lines.push("", "## 2. 문항별 상세 비교 (정확도 / 재현율 / 응답속도)", "");
  const headerCols = modes.map((m) => `${m} (팩트/채점/재현율/속도)`).join(" | ");
  lines.push(`| 문항 | 평가 유형 | ${headerCols} |`);
  lines.push(`|---|---|${modes.map(() => "---").join("|")}|`);

  for (const r of results) {
    const cols = modes
      .map((m) => {
        const d = r.modes[m];
        if (!d) return "-";
        const j = typeof d.judge?.accuracyScore === "number" ? `${d.judge.accuracyScore}%` : "-";
        return `${d.factScorePct}% / ${j} / ${d.retrievalRecallPct}% / ${(d.totalLatencyMs / 1000).toFixed(1)}s`;
      })
      .join(" | ");
    lines.push(`| **${r.id}** | ${r.category} | ${cols} |`);
  }

  lines.push("", "## 3. 누락 체크포인트 및 오류 분석", "");
  for (const r of results) {
    const issues = [];
    for (const m of modes) {
      const d = r.modes[m];
      if (!d) continue;
      if (d.factMissed.length || d.retrievalRecallPct < 100 || d.judge?.hallucination) {
        issues.push(
          `- **${m}**: 재현율 ${d.retrievalRecallPct}%, 누락 체크포인트=[${
            d.factMissed.join(" / ") || "없음"
          }]${d.judge?.summary ? ` · 채점평: ${d.judge.summary}` : ""}`
        );
      }
    }
    if (issues.length) {
      lines.push(`### ${r.id}. ${r.category}`, ...issues, "");
    }
  }

  return lines.join("\n");
}

async function main() {
  const opts = parseArgs();
  const dataset = JSON.parse(fs.readFileSync("eval/dataset.json", "utf8")).slice(0, opts.limit);
  const guides = await loadGuides(opts.guidesCache);

  if (opts.retrievalOnly) {
    console.log(`\n=== [오프라인 검색 재현율(Retrieval Recall) 베이스라인 평가] (maxGuides=${opts.maxGuides}) ===`);
    let totalRecall = 0;
    let perfectCount = 0;
    const rows = [];
    for (const item of dataset) {
      const res = retrieveGuides(guides, item.tags, item.question, opts.maxGuides);
      const ids = res.matches.map((m) => m.guide.id);
      const recall = computeRetrievalRecall(ids, item.expectedGuides);
      const missedExpected = item.expectedGuides.filter((id) => !ids.includes(id));
      totalRecall += recall;
      if (recall === 100) perfectCount += 1;
      rows.push({ id: item.id, category: item.category, recall, ids, missedExpected });
      console.log(
        `${item.id} | Recall=${String(recall).padStart(3)}% | top=${ids.slice(0, 4).join(", ")}${
          missedExpected.length ? ` | MISSED=[${missedExpected.join(", ")}]` : ""
        }`
      );
    }
    console.log(
      `\n평균 검색 재현율 (fast 모드, top-${opts.maxGuides}): ${(totalRecall / dataset.length).toFixed(1)}% (100% 달성 ${perfectCount}/${dataset.length}문항)`
    );
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    console.error(
      "ERROR: GEMINI_API_KEY 환경 변수가 필요합니다.\n예: GEMINI_API_KEY=\"YOUR_KEY\" node eval/run_eval.mjs"
    );
    process.exit(1);
  }

  if (opts.listModels) {
    const models = await fetchAvailableModels(apiKey);
    console.log("사용 가능한 Gemini 모델 목록:\n- " + models.join("\n- "));
    return;
  }

  const activeModel = await resolveModel(apiKey, opts.model);

  console.log(
    `\n=== [3모드 End-to-End RAG 벤치마크 시작] 모델=${activeModel} | 모드=${opts.modes.join(",")} | 문항=${dataset.length}건 ===\n`
  );

  const existingById = new Map();
  if (opts.resume && fs.existsSync("eval/results.json")) {
    try {
      const prev = JSON.parse(fs.readFileSync("eval/results.json", "utf8"));
      for (const row of prev) existingById.set(row.id, row);
      console.log(`[RESUME] 기존 eval/results.json에서 ${existingById.size}개 문항 결과 로드`);
    } catch (err) {
      console.warn(`[WARN] 기존 결과 로드 실패, 새로 시작합니다: ${err.message}`);
    }
  }

  const results = [];
  const saveProgress = () => {
    fs.writeFileSync("eval/results.json", JSON.stringify(results, null, 2), "utf8");
    const reportMd = generateMarkdownReport({
      model: activeModel,
      guidesCount: guides.length,
      modes: opts.modes,
      results,
    });
    fs.writeFileSync("eval/report.md", reportMd, "utf8");
  };

  for (const item of dataset) {
    const prevRow = existingById.get(item.id);
    const hasAllModes =
      prevRow && opts.modes.every((m) => prevRow.modes && prevRow.modes[m]);
    if (hasAllModes) {
      console.log(`\n--- [${item.id}] ${item.category} (이전 결과 재사용) ---`);
      results.push(prevRow);
      continue;
    }

    console.log(`\n--- [${item.id}] ${item.category} ---`);
    const modeOutputs = { ...(prevRow?.modes || {}) };
    for (const mode of opts.modes) {
      if (modeOutputs[mode]) {
        console.log(`  건너뜀 (완료됨): ${mode}`);
        continue;
      }
      process.stdout.write(`  실행 중: ${mode} ... `);
      try {
        const out = await runSingleMode({
          mode,
          item,
          guides,
          apiKey,
          model: activeModel,
          maxGuides: opts.maxGuides,
          noJudge: opts.noJudge,
        });
        modeOutputs[mode] = out;
        console.log(
          `완료 (${(out.totalLatencyMs / 1000).toFixed(1)}s | Recall=${out.retrievalRecallPct}% | Fact=${out.factScorePct}%${
            out.judge ? ` | Judge=${out.judge.accuracyScore}%` : ""
          } | Tokens=${out.totalTokens})`
        );
      } catch (err) {
        console.error(`\n  [중단] ${item.id}/${mode} 오류: ${err.message}`);
        if (Object.keys(modeOutputs).length) {
          results.push({
            id: item.id,
            category: item.category,
            question: item.question,
            tags: item.tags,
            expectedGuides: item.expectedGuides,
            modes: modeOutputs,
          });
        }
        if (results.length) {
          saveProgress();
          console.log(`[저장됨] 지금까지 완료된 ${results.length}문항을 eval/report.md 및 eval/results.json에 저장했습니다. (--resume로 이어서 실행 가능)`);
        }
        throw err;
      }
      if (opts.delayMs > 0) await sleep(opts.delayMs);
    }
    results.push({
      id: item.id,
      category: item.category,
      question: item.question,
      tags: item.tags,
      expectedGuides: item.expectedGuides,
      modes: modeOutputs,
    });
    saveProgress();
  }

  saveProgress();
  console.log("\n==========================================");
  console.log("평가 완료! 리포트 생성: eval/report.md (원본 데이터: eval/results.json)");
}

main().catch((err) => {
  console.error("EVAL ERROR:", err.message);
  process.exit(1);
});
