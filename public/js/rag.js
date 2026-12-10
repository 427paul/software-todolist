// 태그 기반 가이드 RAG 검색 및 Google AI Studio(Gemini) 업무 도우미 모듈

import { escapeHtml } from "./format.js";

const STORAGE_API_KEY = "dept_manager_gemini_api_key";
const STORAGE_MODEL_KEY = "dept_manager_gemini_model";
const DEFAULT_MODEL = "gemini-3.8-flash";
const MAX_CONTEXT_CHARS = 90000;

const FALLBACK_MODELS = [
  { id: "gemini-3.8-flash", label: "gemini-3.8-flash (추천)" },
  { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite (빠름·경량)" },
  { id: "gemini-3.6-flash", label: "gemini-3.6-flash" },
  { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen" },
  { id: "gemini-4-carbon", label: "gemini-4-carbon (고성능)" },
];

export const RAG_PROMPT_TEMPLATE = `당신은 대학 학과 행정업무를 지원하는 AI 업무 도우미입니다.

사용자의 질문에 답변할 때 반드시 제공된 참고 가이드 내용을 우선적으로 활용해야 합니다.

[답변 원칙]
- 참고 가이드에 명시된 내용을 근거로 정확하게 답변합니다.
- 가이드에 없는 내용을 사실처럼 만들어내지 않으며, 근거가 없는 항목은 확인이 필요하다고 명시합니다.
- 관련 가이드가 여러 개라면 질문에 필요한 내용만 선별·종합하여 답변합니다.
- 질문에서 묻지 않은 불필요한 섹션이나 군더더기 설명은 넣지 말고, 질문 의도에 가장 알맞은 구조와 길이로 간결하고 실용적으로 답변합니다.
- 결재선을 안내할 때는 예산별 기본 결재선과 품목별 추가 협조 부서(재산관리과·구매과·전산운영과·건설개발과 등)를 실제 상신 순서대로 하나로 통합하되, 가이드에 명시된 결재자·협조자를 단 한 명도 생략하거나 '등'으로 축약하지 말고 전원 순서대로 기재합니다.
- 기안문이나 지출결의서 작성법을 물은 경우, 참고 가이드의 제목 예시·본문 항목·적요/사용내역·붙임 서류를 바로 복사·활용할 수 있게 구체적으로 제시합니다.
- 서로 다른 가이드의 내용이 충돌하면(예: 예산별 기획처 협조 금액 기준 차이, IR센터 협조 인원 구성 차이 등) 임의로 판단하거나 일부만 남기지 말고, 충돌 사실과 양쪽 기준의 전체 내용을 비교 제시한 뒤 확인 방법을 안내합니다.

[참고 가이드]
{{retrieved_guides}}

[사용자 질문]
{{user_question}}

[출력 지침]
- 고정된 양식에 억지로 맞추지 말고, 사용자 질문에 가장 적합한 소제목과 목록으로 자연스럽게 구성하세요.
- 답변 맨 마지막에만 실제로 참고한 가이드 제목을 간단히 나열하세요.`;

const QUICK_EXAMPLES = [
  {
    label: "학부 실험실습비 기자재 구매",
    tags: ["실험실습비", "기자재", "기안문", "결재선", "구매과"],
    question:
      "학부 실험실습비로 단가 50만원짜리 PC 본체 2대와 18만원짜리 모니터 2대를 함께 구매하려고 합니다. 결재선, 예산전용 여부, 구매 절차와 필수 첨부서류를 알려주세요.",
  },
  {
    label: "비교과 전문가 초청 특강",
    tags: ["비교과실험실습비", "강사료", "기안문", "지출결의서", "두드림"],
    question:
      "비교과 실험실습비로 외부 기업 임원(B급) 2시간 특강을 진행하려고 합니다. 두드림 일정, 기안 및 지출결의 결재선, 강사료 한도·원천징수, 필수 첨부서류를 정리해주세요.",
  },
  {
    label: "학과운영비 18만원 다과/소모품 법인카드",
    tags: ["학과운영비", "소모품", "법인카드", "20만원이하", "지출결의서"],
    question:
      "학과운영비로 18만원 상당의 회의 다과 및 소모품을 법인카드로 결제했습니다. 사전기안이 필요한지, Paperless 처리 방법과 적요·첨부서류·접수 마감일을 알려주세요.",
  },
];

function safeGetStorage(key) {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function safeSetStorage(key, value) {
  try {
    if (value) {
      window.localStorage.setItem(key, value);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // localStorage 사용 불가 환경 무시
  }
}

// 배타적 예산 태그 그룹 (특정 예산 선택 시 타 예산 전용 가이드가 상위권을 점유하지 않도록 가중치 조정)
const BUDGET_TAG_KEYS = new Set([
  "실험실습비",
  "대학원실험실습비",
  "비교과실험실습비",
  "학과운영비",
  "saica 인센티브",
  "saica",
  "발전기금",
]);

// 질문 본문에서 자동으로 추론할 행정 도메인 개념 -> 태그/키워드 매핑
const DOMAIN_CONCEPT_RULES = [
  {
    pattern:
      /(pc|컴퓨터|노트북|워크스테이션|모니터|장비|기자재|비품|기계기구|집기|책상|의자|프린터|복합기|프로젝터|전자교탁)/i,
    tags: ["기자재", "구매과", "예산전용"],
    keywords: ["기계기구", "집기비품", "재산관리과", "구매요청", "구입신청", "검수"],
  },
  {
    pattern: /(구매|구입|발주|견적|납품|입찰|수의계약)/i,
    tags: ["구매과", "거래처등록"],
    keywords: ["견적서", "비교견적", "규격서", "구매요청"],
  },
  {
    pattern: /(소모품|토너|문구|복사용지|재료|우산|기념품)/i,
    tags: ["소모품", "구매과"],
    keywords: ["자체구매", "소모품"],
  },
  {
    pattern: /(소프트웨어|\bsw\b|라이선스|구독|전산시스템|유지보수)/i,
    tags: ["소프트웨어", "구매과"],
    keywords: ["전산운영", "전산개발"],
  },
  {
    pattern: /(공사|용역|도어락|냉난방|에어컨|수리)/i,
    tags: ["공사/용역", "구매과"],
    keywords: ["건설개발과", "준공", "검수조서"],
  },
  {
    pattern: /(saica|사이카)/i,
    tags: ["SAICA 인센티브"],
    keywords: ["SAICA", "IR센터"],
  },
  {
    pattern: /(비교과|두드림|dodream|cqi)/i,
    tags: ["비교과실험실습비", "두드림"],
    keywords: ["IR센터", "이수처리", "CQI"],
  },
  {
    pattern: /(특강|강연|강사|세미나|초청)/i,
    tags: ["강사료", "인건비", "원천징수"],
    keywords: ["강사료", "기타소득"],
  },
  {
    pattern: /(근로장학|근로학생|조교|실습실\s*관리)/i,
    tags: ["근로장학생", "인건비"],
    keywords: ["근로일지", "최저임금"],
  },
  {
    pattern: /(심사|공모전|경시대회|대회|학술제|상금|시상|상품)/i,
    tags: ["시상금", "심사비", "답사/대회", "원천징수"],
    keywords: ["심사자료", "수령확인서"],
  },
  {
    pattern: /(답사|견학|현장실습|숙박|버스|여행자보험|학습소모임)/i,
    tags: ["답사/대회", "식대"],
    keywords: ["여행자보험", "숙박비"],
  },
  {
    pattern: /(식대|다과|식사|회의비|회의수당|업무추진비|간담회)/i,
    tags: ["식대", "회의비", "업무추진비"],
    keywords: ["회의록", "15,000원", "13,000원"],
  },
  {
    pattern: /(법인카드|법카|카드결제|세금계산서|현금영수증|개인카드|간이영수증|해외송금|외화)/i,
    tags: ["법인카드", "세금계산서", "지출결의서"],
    keywords: ["Paperless", "종이", "거래명세서"],
  },
  {
    pattern: /(출장|학회|여비|연회비|교육\s*참가)/i,
    tags: ["출장"],
    keywords: ["여비교통비", "출장결의서"],
  },
  {
    pattern: /(환불|반환|휴학|자퇴)/i,
    tags: ["환불"],
    keywords: ["선수금", "환불"],
  },
  {
    pattern: /(전용|실행부서|반납|전표\s*수정)/i,
    tags: ["예산전용"],
    keywords: ["예산전용", "실행부서", "요약전"],
  },
];

function extractKeywords(text) {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s/]/gu, " ");
  const rawTokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  const stopWords = new Set([
    "하려고",
    "합니다",
    "알려주세요",
    "정리해주세요",
    "어떻게",
    "무엇을",
    "있나요",
    "인가요",
    "대한",
    "관련",
    "경우",
    "필요한",
    "어디",
    "언제",
    "사용해서",
    "작성하면",
    "설정하면",
    "되고",
    "되지",
    "예산",
  ]);
  const expanded = new Set();
  for (const token of rawTokens) {
    if (stopWords.has(token)) continue;
    expanded.add(token);
    // 한국어 조사(을/를/은/는/이/가/의/에/로/으로/에서) 간단 제거
    const stemmed = token.replace(/(에서|으로|에게|까지|부터|[을를은는이가의에로와과도])$/u, "");
    if (stemmed.length >= 2 && !stopWords.has(stemmed)) {
      expanded.add(stemmed);
    }
  }
  return [...expanded].slice(0, 30);
}

function inferConceptsFromQuestion(questionText) {
  const text = String(questionText || "");
  const inferredTags = new Set();
  const inferredKeywords = new Set();
  for (const rule of DOMAIN_CONCEPT_RULES) {
    if (rule.pattern.test(text)) {
      for (const t of rule.tags) inferredTags.add(t.toLowerCase());
      for (const kw of rule.keywords) inferredKeywords.add(kw.toLowerCase());
    }
  }
  return { inferredTags, inferredKeywords };
}

/**
 * IDF 가중치 태그 매칭 + 질문 도메인 개념 추론 + 배타적 예산 필터링을 결합한 하이브리드 RAG 검색
 */
export function retrieveGuides(guides, selectedTags = [], questionText = "", maxGuides = 6) {
  if (!guides.length) return { matches: [], totalMatched: 0, mode: "empty" };

  const selectedLower = new Set(selectedTags.map((t) => t.toLowerCase()));
  const questionLower = String(questionText || "").toLowerCase();
  const keywords = extractKeywords(questionText);
  const { inferredTags, inferredKeywords } = inferConceptsFromQuestion(questionText);
  const hasSelectedTags = selectedLower.size > 0;

  // 태그별 역문서빈도(IDF) 계산: 희소·구체적 태그(예: SAICA 인센티브, 기자재)에 높은 가중치 부여
  const tagDocFreq = new Map();
  for (const guide of guides) {
    const uniqueGuideTags = new Set((guide.tags || []).map((t) => t.toLowerCase()));
    for (const tag of uniqueGuideTags) {
      tagDocFreq.set(tag, (tagDocFreq.get(tag) || 0) + 1);
    }
  }
  const totalDocs = guides.length;
  const getTagIdf = (tagLower) => {
    const df = tagDocFreq.get(tagLower) || 1;
    return Math.log((totalDocs + 1) / (df + 1)) + 1;
  };

  // 사용자가 명시했거나 질문에 언급한 특정 예산 식별
  const activeBudgets = new Set();
  for (const tag of selectedLower) {
    if (BUDGET_TAG_KEYS.has(tag)) activeBudgets.add(tag);
  }
  for (const tag of inferredTags) {
    if (BUDGET_TAG_KEYS.has(tag)) activeBudgets.add(tag);
  }
  if (activeBudgets.has("saica 인센티브")) activeBudgets.add("saica");
  if (activeBudgets.has("saica")) activeBudgets.add("saica 인센티브");

  // 질문에서 추론된 비예산 품목/행위 태그 (예: PC 구매 -> 기자재, 구매과)
  const inferredActionTags = new Set(
    [...inferredTags].filter((t) => !BUDGET_TAG_KEYS.has(t))
  );

  const scored = [];

  for (const guide of guides) {
    const guideTags = guide.tags || [];
    const guideTagsLower = guideTags.map((t) => t.toLowerCase());
    const titleLower = String(guide.title || "").toLowerCase();
    const contentLower = String(guide.content || "").toLowerCase();

    const matchedTags = guideTags.filter((tag) => {
      const lower = tag.toLowerCase();
      if (selectedLower.has(lower)) return true;
      for (const sel of selectedLower) {
        if (lower.includes(sel) || sel.includes(lower)) return true;
      }
      return false;
    });

    const matchedInferredTags = guideTags.filter((tag) => {
      const lower = tag.toLowerCase();
      return (
        !matchedTags.includes(tag) &&
        (inferredTags.has(lower) ||
          (tag.length >= 2 && questionLower.includes(lower)))
      );
    });

    // IDF 가중 선택 태그 점수
    let selectedTagScore = 0;
    for (const tag of matchedTags) {
      selectedTagScore += 10 * getTagIdf(tag.toLowerCase());
    }

    // 질문에서 추론된 도메인 태그 점수 (예: PC -> 기자재, 구매과)
    let inferredTagScore = 0;
    let actionTagHitCount = 0;
    for (const tag of matchedInferredTags) {
      const lower = tag.toLowerCase();
      const idf = getTagIdf(lower);
      inferredTagScore += 9 * idf;
      if (inferredActionTags.has(lower)) actionTagHitCount += 1;
    }
    // 이미 선택한 태그 중에서도 품목/행위 태그가 일치하면 카운트
    for (const tag of matchedTags) {
      if (inferredActionTags.has(tag.toLowerCase())) actionTagHitCount += 1;
    }

    // 본문/제목 키워드 점수 (직접 키워드 + 도메인 확장 키워드)
    let keywordScore = 0;
    for (const kw of keywords) {
      if (titleLower.includes(kw)) keywordScore += 5;
      if (guideTagsLower.some((t) => t.includes(kw))) keywordScore += 5;
      if (contentLower.includes(kw)) keywordScore += 2;
    }
    for (const kw of inferredKeywords) {
      if (titleLower.includes(kw)) keywordScore += 4;
      if (contentLower.includes(kw)) keywordScore += 1.5;
    }

    // 배타적 예산 충돌 감점: 사용자가 특정 예산(예: SAICA)을 지정했는데,
    // 이 가이드가 다른 예산 전용(예: 비교과/대학원/학과운영비)이면서 선택 예산에 해당하지 않는 경우 감점
    let budgetPenalty = 0;
    if (activeBudgets.size > 0) {
      const guideBudgets = guideTagsLower.filter((t) => BUDGET_TAG_KEYS.has(t));
      const matchesActiveBudget = guideBudgets.some((b) => activeBudgets.has(b));
      const hasOtherBudgetOnly = guideBudgets.length > 0 && !matchesActiveBudget;
      if (hasOtherBudgetOnly) {
        // 다른 예산 결재선 가이드가 범용 태그(#300만원미만, #기안문, #결재선)만으로 상위권을 점유하지 않도록 감점
        // 단, 질문의 품목/행위(예: PC -> 기자재)와 강하게 일치하는 가이드는 감점을 최소화
        budgetPenalty = actionTagHitCount > 0 ? 12 : 38;
      }
    }

    const matchesSelectedOrAction =
      matchedTags.length > 0 || actionTagHitCount > 0 || matchedInferredTags.length > 0;

    if (hasSelectedTags && !matchesSelectedOrAction) continue;

    const totalScore =
      selectedTagScore + inferredTagScore + keywordScore - budgetPenalty;

    if (!hasSelectedTags && totalScore <= 0) continue;

    const combinedDisplayTags = [...new Set([...matchedTags, ...matchedInferredTags])];

    scored.push({
      guide,
      matchedTags: combinedDisplayTags,
      selectedMatchedCount: matchedTags.length,
      actionTagHitCount,
      score: totalScore,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.selectedMatchedCount !== a.selectedMatchedCount) {
      return b.selectedMatchedCount - a.selectedMatchedCount;
    }
    return String(a.guide.title || "").localeCompare(String(b.guide.title || ""), "ko");
  });

  const selected = [];
  let charBudget = 0;
  for (const item of scored) {
    if (selected.length >= maxGuides) break;
    const contentLen = String(item.guide.content || "").length;
    if (selected.length > 0 && charBudget + contentLen > MAX_CONTEXT_CHARS) {
      continue;
    }
    selected.push(item);
    charBudget += contentLen;
  }

  return {
    matches: selected,
    totalMatched: scored.length,
    mode: hasSelectedTags ? "tags" : "keywords",
  };
}

function buildRetrievedGuidesContext(matches) {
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
      if (guide.links) {
        lines.push(`참고 링크:\n${String(guide.links).trim()}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function buildUserQuestionBlock(questionText, selectedTags) {
  const parts = [];
  if (selectedTags.length) {
    parts.push(`[선택한 업무 태그] ${selectedTags.map((t) => `#${t}`).join(", ")}`);
  }
  parts.push(questionText.trim());
  return parts.join("\n\n");
}

function buildFinalPrompt(matches, questionText, selectedTags) {
  const retrievedGuidesText = buildRetrievedGuidesContext(matches);
  const userQuestionText = buildUserQuestionBlock(questionText, selectedTags);
  return RAG_PROMPT_TEMPLATE.replace("{{retrieved_guides}}", retrievedGuidesText).replace(
    "{{user_question}}",
    userQuestionText
  );
}

function extractGuideSummaryForIndex(guide) {
  const content = String(guide.content || "").trim();
  const applyMatch = content.match(/#\s*적용\s*상황\s*\n([\s\S]*?)(?:\n#\s|$)/);
  const raw = applyMatch ? applyMatch[1] : content;
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 170);
}

/**
 * 1단계 AI 가이드 선별용 경량 카탈로그 목차 생성 (전체 가이드 ~30건 기준 4KB 내외)
 */
export function buildGuideCatalogIndex(guides) {
  return guides
    .map((g, idx) => {
      const tags = (g.tags || []).map((t) => `#${t}`).join(", ");
      const summary = extractGuideSummaryForIndex(g);
      return `${idx + 1}. [ID: ${g.id}] 제목: ${g.title} | 분류: ${
        g.category || "기타"
      } | 작성자: ${g.authorEmail || "구성원"} | 태그: ${tags} | 요약: ${summary}`;
    })
    .join("\n");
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

/**
 * 1단계: Gemini가 전체 가이드 목차를 직접 검토해 누락 없이 필요한 가이드 ID를 선별합니다.
 */
async function selectGuidesWithAI({
  apiKey,
  model,
  guides,
  selectedTags,
  questionText,
  maxGuides,
  signal,
}) {
  const catalog = buildGuideCatalogIndex(guides);
  const tagLine = selectedTags.length
    ? selectedTags.map((t) => `#${t}`).join(", ")
    : "(선택 태그 없음)";

  const routerPrompt = `당신은 대학 학과 행정업무 RAG 시스템의 문서 선별 라우터입니다.
아래 [전체 가이드 목차]를 보고 [사용자 질문]과 [선택 태그]에 빠짐없이 정확하게 답하기 위해 반드시 읽어야 할 가이드 ID를 선별하세요.

[선별 규칙]
1. 복합 상황(예산 + 구매 품목 + 기안 양식 + 결재선 + 지출결의 + 학과 실명 가이드)인 경우 관련된 모든 축의 가이드를 빠짐없이 선택하세요.
2. 예를 들어 특정 예산(SAICA 인센티브, 비교과 등)으로 PC·기자재를 구매하는 질문이라면, 해당 예산 결재선 가이드 + 학과 기존 실명 가이드 + 기자재/비품 구매 가이드 + 구매과/거래처 가이드 + 예산전용/실행부서 가이드를 모두 함께 선택하세요.
3. 질문과 무관한 다른 예산 전용 가이드(예: SAICA 질문에 비교과·대학원·소모품 가이드)는 제외하세요.
4. 중요도가 높은 순서대로 최대 ${maxGuides}개의 ID만 선택하세요.
5. 반드시 아래 JSON 형식으로만 응답하세요.
{"selected_ids": ["가이드ID1", "가이드ID2"], "reason": "선별 이유를 한국어 한 문장으로 요약"}

[선택 태그]
${tagLine}

[사용자 질문]
${questionText.trim()}

[전체 가이드 목차]
${catalog}`;

  const rawText = await callGeminiAPI({
    apiKey,
    model,
    prompt: routerPrompt,
    signal,
    temperature: 0.0,
    responseMimeType: "application/json",
  });

  return parseRouterJson(rawText);
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/**
 * Gemini 마크다운 응답을 안전하게(XSS 방지) 구조화 HTML로 렌더링합니다.
 */
function renderRagMarkdown(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const html = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  const sectionHeadingRegex =
    /^(?:\d+\.\s*)?(?:\[|\*\*)?\s*(업무 요약|진행 절차(?:\s*\([^)]+\))?|필요한 서류|주의사항|참고한 가이드 제목)\s*(?:\]|\*\*)?:?$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    if (/^[-*_]{3,}$/.test(line)) {
      closeList();
      html.push("<hr />");
      continue;
    }

    const headingMatch = line.match(/^#{1,4}\s*(.+)$/);
    if (headingMatch) {
      closeList();
      const titleText = headingMatch[1].replace(/\*\*/g, "").trim();
      html.push(`<h4>${escapeHtml(titleText)}</h4>`);
      continue;
    }

    const sectionMatch = line.match(sectionHeadingRegex);
    if (sectionMatch) {
      closeList();
      html.push(`<h4>${escapeHtml(sectionMatch[1])}</h4>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${formatInlineMarkdown(escapeHtml(ulMatch[1].trim()))}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+\.(?!\d)\s+(.+)$/);
    if (olMatch) {
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${formatInlineMarkdown(escapeHtml(olMatch[1].trim()))}</li>`);
      continue;
    }

    closeList();
    html.push(`<p>${formatInlineMarkdown(escapeHtml(line))}</p>`);
  }

  closeList();
  return html.join("");
}

function mapGeminiError(status, apiErrorMessage = "") {
  const lower = String(apiErrorMessage || "").toLowerCase();
  const detail = apiErrorMessage ? ` (${apiErrorMessage})` : "";
  if (
    status === 400 &&
    (lower.includes("api key") || lower.includes("api_key_invalid"))
  ) {
    return `Google AI Studio API 키가 올바르지 않습니다.${detail}`;
  }
  if (status === 401 || status === 403) {
    return `API 키 인증 또는 권한 오류가 발생했습니다.${detail}`;
  }
  if (status === 404) {
    return `선택한 Gemini 모델을 사용할 수 없습니다. '모델 불러오기'로 최신 모델을 선택해주세요.${detail}`;
  }
  if (status === 429) {
    return `API 호출 한도(Rate Limit/Quota)를 초과했습니다. 잠시 후 다시 시도하거나 다른 모델을 선택해주세요.${detail}`;
  }
  if (apiErrorMessage) {
    return `Gemini API 오류 (${status}): ${apiErrorMessage}`;
  }
  return `Gemini API 요청 중 오류가 발생했습니다 (HTTP ${status}).`;
}

function isUsableTextModel(modelObj) {
  const methods = modelObj?.supportedGenerationMethods || [];
  if (!methods.includes("generateContent")) return false;
  const rawName = String(modelObj?.name || "");
  const id = rawName.replace(/^models\//, "");
  if (!id.toLowerCase().startsWith("gemini-")) return false;
  // 텍스트 RAG에 부적합한 전용 모델 제외
  if (/(embedding|imagen|veo|tts|live|audio|computer-use|robotics|aqa|vision-only)/i.test(id)) {
    return false;
  }
  return true;
}

function rankModelId(id) {
  const lower = id.toLowerCase();
  if (lower === "gemini-3.8-flash") return 100;
  if (lower === "gemini-3.5-flash-lite") return 95;
  if (lower.includes("flash") && !lower.includes("preview") && !lower.includes("exp")) return 90;
  if (lower.startsWith("gemini-4-hydrogen")) return 88;
  if (lower.startsWith("gemini-4-")) return 85;
  if (lower.includes("flash")) return 80;
  if (lower.includes("pro") && !lower.includes("preview")) return 75;
  return 60;
}

async function fetchAvailableModels(apiKey) {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
    {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg = data?.error?.message || "";
    throw new Error(mapGeminiError(response.status, errMsg));
  }

  const list = (data.models || [])
    .filter(isUsableTextModel)
    .map((m) => {
      const id = String(m.name || "").replace(/^models\//, "");
      const displayName = m.displayName && m.displayName !== id ? `${id} (${m.displayName})` : id;
      return { id, label: displayName };
    })
    .sort((a, b) => {
      const diff = rankModelId(b.id) - rankModelId(a.id);
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id, "en", { numeric: true });
    });

  return list;
}

async function callGeminiAPI({
  apiKey,
  model,
  prompt,
  signal,
  temperature = 0.15,
  responseMimeType = null,
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const generationConfig = { temperature };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig,
    }),
    signal,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg = data?.error?.message || "";
    throw new Error(mapGeminiError(response.status, errMsg));
  }

  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const text = parts
    .map((part) => part.text || "")
    .join("\n")
    .trim();

  if (!text) {
    const finishReason = candidate?.finishReason || data?.promptFeedback?.blockReason;
    throw new Error(
      finishReason
        ? `모델이 응답을 생성하지 못했습니다 (사유: ${finishReason}).`
        : "모델로부터 빈 응답을 받았습니다."
    );
  }

  return text;
}

export function createRagController({
  showToast,
  getGuides,
  getAllGuideTags,
  onOpenGuideDetail,
}) {
  let apiKey = safeGetStorage(STORAGE_API_KEY);
  let selectedModel = safeGetStorage(STORAGE_MODEL_KEY) || DEFAULT_MODEL;
  let availableModels = [...FALLBACK_MODELS];
  let modelsLoadedForKey = "";
  let selectedTags = new Set();
  let tagSearchQuery = "";
  let searchMode = "smart"; // "smart" | "fast" | "all"
  let maxGuides = 8;
  let lastAnswerMarkdown = "";
  let isGenerating = false;
  let activeAbortController = null;

  const els = {
    // API Key config
    apiStatusBadge: document.getElementById("rag-api-status"),
    apiKeyInput: document.getElementById("rag-api-key"),
    btnToggleKey: document.getElementById("btn-rag-toggle-key"),
    btnSaveKey: document.getElementById("btn-rag-save-key"),
    btnClearKey: document.getElementById("btn-rag-clear-key"),
    modelSelect: document.getElementById("rag-model-select"),
    btnRefreshModels: document.getElementById("btn-rag-refresh-models"),
    apiKeyAlert: document.getElementById("rag-api-key-alert"),

    // Query & Tag selection
    quickExamples: document.getElementById("rag-quick-examples"),
    tagSearchInput: document.getElementById("rag-tag-search"),
    btnClearTags: document.getElementById("btn-rag-clear-tags"),
    selectedTagsWrap: document.getElementById("rag-selected-tags"),
    tagPool: document.getElementById("rag-tag-pool"),
    searchModeSelect: document.getElementById("rag-search-mode"),
    maxGuidesSelect: document.getElementById("rag-max-guides"),
    questionInput: document.getElementById("rag-question"),
    btnAsk: document.getElementById("btn-rag-ask"),
    btnCancel: document.getElementById("btn-rag-cancel"),

    // Matched guides preview
    matchedCount: document.getElementById("rag-matched-count"),
    matchedHint: document.getElementById("rag-matched-hint"),
    matchedList: document.getElementById("rag-matched-guides"),

    // Answer output
    answerCard: document.getElementById("rag-answer-card"),
    answerLoading: document.getElementById("rag-answer-loading"),
    answerLoadingText: document.getElementById("rag-answer-loading-text"),
    answerEmpty: document.getElementById("rag-answer-empty"),
    answerBodyWrap: document.getElementById("rag-answer-body-wrap"),
    answerMeta: document.getElementById("rag-answer-meta"),
    answerContent: document.getElementById("rag-answer-content"),
    answerSourcesWrap: document.getElementById("rag-answer-sources-wrap"),
    answerSources: document.getElementById("rag-answer-sources"),
    btnCopyAnswer: document.getElementById("btn-rag-copy-answer"),
  };

  function hasApiKey() {
    return Boolean(apiKey && apiKey.trim());
  }

  function renderModelOptions() {
    if (!els.modelSelect) return;
    const list = availableModels.length ? availableModels : FALLBACK_MODELS;
    els.modelSelect.innerHTML = "";
    for (const item of list) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.label;
      els.modelSelect.appendChild(opt);
    }

    const exists = list.some((m) => m.id === selectedModel);
    if (!exists) {
      selectedModel = list[0].id;
      safeSetStorage(STORAGE_MODEL_KEY, selectedModel);
    }
    els.modelSelect.value = selectedModel;
  }

  async function loadModelsForCurrentKey({ silent = false } = {}) {
    if (!hasApiKey()) return;
    const key = apiKey.trim();
    if (els.btnRefreshModels) {
      els.btnRefreshModels.disabled = true;
      els.btnRefreshModels.textContent = "조회 중...";
    }
    try {
      const models = await fetchAvailableModels(key);
      if (models.length) {
        availableModels = models;
        modelsLoadedForKey = key;
        renderModelOptions();
        if (!silent) {
          showToast(
            `사용 가능한 Gemini 모델 ${models.length}개를 불러왔습니다. (선택: ${selectedModel})`,
            "success"
          );
        }
      } else if (!silent) {
        showToast("사용 가능한 Gemini 텍스트 모델을 찾지 못했습니다.", "error");
      }
    } catch (error) {
      console.error("[Gemini List Models Error]", error);
      if (!silent) {
        showToast(error.message || "모델 목록을 불러오지 못했습니다.", "error");
      }
    } finally {
      if (els.btnRefreshModels) {
        els.btnRefreshModels.disabled = false;
        els.btnRefreshModels.textContent = "모델 조회";
      }
    }
  }

  function renderApiKeyState() {
    if (!els.apiStatusBadge) return;
    const configured = hasApiKey();

    els.apiStatusBadge.textContent = configured ? "API 키 등록됨" : "API 키 필요";
    els.apiStatusBadge.className = `badge ${
      configured ? "badge-done" : "badge-priority-medium"
    }`;

    els.apiKeyInput.value = apiKey;
    els.btnClearKey.classList.toggle("hidden", !configured);
    els.apiKeyAlert.classList.toggle("hidden", configured);
    if (els.btnRefreshModels) {
      els.btnRefreshModels.disabled = !configured;
    }

    renderModelOptions();
    updateAskButtonState();
  }

  function updateAskButtonState() {
    if (!els.btnAsk) return;
    els.btnAsk.disabled = isGenerating || !hasApiKey();
    els.btnAsk.textContent = isGenerating ? "AI 답변 생성 중..." : "AI 업무 답변 생성";
    els.btnCancel.classList.toggle("hidden", !isGenerating);
  }

  function renderQuickExamples() {
    if (!els.quickExamples) return;
    els.quickExamples.innerHTML = "";
    for (const ex of QUICK_EXAMPLES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tag-suggest-btn";
      btn.textContent = `예시: ${ex.label}`;
      btn.addEventListener("click", () => {
        const allTagsMap = new Map(
          getAllGuideTags().map((t) => [t.toLowerCase(), t])
        );
        selectedTags = new Set();
        for (const tag of ex.tags) {
          const canonical = allTagsMap.get(tag.toLowerCase()) || tag;
          selectedTags.add(canonical);
        }
        els.questionInput.value = ex.question;
        renderTags();
        renderMatchedGuides();
        els.questionInput.focus();
      });
      els.quickExamples.appendChild(btn);
    }
  }

  function renderTags() {
    if (!els.tagPool || !els.selectedTagsWrap) return;

    const allTags = getAllGuideTags();
    // 존재하지 않게 된 태그 정리(사용자 직접 입력이 아닌 경우 유지해도 무방)
    const selectedArr = [...selectedTags];

    // 선택된 태그 바
    els.selectedTagsWrap.innerHTML = "";
    if (!selectedArr.length) {
      els.selectedTagsWrap.innerHTML =
        '<span class="meta-subtle">선택된 태그가 없습니다. 아래에서 업무에 해당하는 태그를 선택하세요.</span>';
      els.btnClearTags.classList.add("hidden");
    } else {
      els.btnClearTags.classList.remove("hidden");
      for (const tag of selectedArr) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "tag-chip active";
        chip.textContent = `#${tag} ×`;
        chip.title = "클릭하여 선택 해제";
        chip.addEventListener("click", () => {
          selectedTags.delete(tag);
          renderTags();
          renderMatchedGuides();
        });
        els.selectedTagsWrap.appendChild(chip);
      }
    }

    // 전체 태그 풀 (검색 필터 적용)
    const query = tagSearchQuery.trim().toLowerCase();
    const visibleTags = query
      ? allTags.filter((tag) => tag.toLowerCase().includes(query))
      : allTags;

    els.tagPool.innerHTML = "";
    if (!visibleTags.length) {
      els.tagPool.innerHTML =
        '<span class="meta-subtle">표시할 가이드 태그가 없습니다.</span>';
      return;
    }

    for (const tag of visibleTags) {
      const isSelected = selectedTags.has(tag);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `tag-chip${isSelected ? " active" : ""}`;
      chip.textContent = `#${tag}`;
      chip.setAttribute("aria-pressed", String(isSelected));
      chip.addEventListener("click", () => {
        if (selectedTags.has(tag)) {
          selectedTags.delete(tag);
        } else {
          selectedTags.add(tag);
        }
        renderTags();
        renderMatchedGuides();
      });
      els.tagPool.appendChild(chip);
    }
  }

  function getCurrentRetrieval() {
    const guides = getGuides();
    const questionText = els.questionInput ? els.questionInput.value : "";
    if (searchMode === "all") {
      return {
        matches: guides.map((guide) => ({
          guide,
          matchedTags: (guide.tags || []).filter((t) => selectedTags.has(t)),
          score: 1,
        })),
        totalMatched: guides.length,
        mode: "all",
      };
    }
    return retrieveGuides(guides, [...selectedTags], questionText, maxGuides);
  }

  function renderMatchedGuides() {
    if (!els.matchedList) return;
    const { matches, totalMatched, mode } = getCurrentRetrieval();

    els.matchedCount.textContent =
      totalMatched > matches.length
        ? `${matches.length} / ${totalMatched}`
        : String(matches.length);

    if (mode === "all") {
      els.matchedHint.textContent =
        "전체 가이드 직접 참조 모드입니다. 등록된 모든 가이드를 AI에 전달해 누락 없이 답변합니다.";
    } else if (searchMode === "smart") {
      els.matchedHint.textContent =
        "아래는 태그·키워드 1차 후보입니다. 질문 실행 시 AI가 전체 가이드 목차를 한 번 더 검토해 누락 문서를 자동 보강합니다.";
    } else if (mode === "tags") {
      els.matchedHint.textContent =
        "선택한 태그와 질문 키워드 점수가 높은 상위 가이드를 AI 참고 자료로 전달합니다.";
    } else if (mode === "keywords") {
      els.matchedHint.textContent =
        "태그 미선택 상태입니다. 질문 내용과 일치하는 가이드를 자동 검색했습니다. 태그를 선택하면 정확도가 높아집니다.";
    } else {
      els.matchedHint.textContent = "등록된 업무 가이드가 없습니다.";
    }

    els.matchedList.innerHTML = "";
    if (!matches.length) {
      els.matchedList.innerHTML =
        '<div class="related-empty">일치하는 참고 가이드가 없습니다. 태그를 선택하거나 업무 키워드를 입력해보세요.</div>';
      return;
    }

    for (const { guide, matchedTags } of matches) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(guide.title)}</div>
          <div class="related-item-sub">
            ${escapeHtml(guide.category || "기타")} · 일치 태그: ${
              matchedTags.length
                ? matchedTags.map((t) => `#${escapeHtml(t)}`).join(" ")
                : "본문 키워드 일치"
            }
          </div>
        </div>
        <span class="btn btn-ghost btn-sm">원문 보기 &rarr;</span>
      `;
      item.addEventListener("click", () => {
        onOpenGuideDetail(guide.id);
      });
      els.matchedList.appendChild(item);
    }
  }

  function renderAnswerSources(matches) {
    if (!els.answerSourcesWrap || !els.answerSources) return;
    if (!matches.length) {
      els.answerSourcesWrap.classList.add("hidden");
      els.answerSources.innerHTML = "";
      return;
    }

    els.answerSourcesWrap.classList.remove("hidden");
    els.answerSources.innerHTML = "";

    for (const { guide, matchedTags } of matches) {
      const item = document.createElement("div");
      item.className = "related-item";
      item.innerHTML = `
        <div class="related-item-main">
          <div class="related-item-title">${escapeHtml(guide.title)}</div>
          <div class="related-item-sub">
            ${escapeHtml(guide.category || "기타")} · ${
              matchedTags.length
                ? matchedTags.map((t) => `#${escapeHtml(t)}`).join(" ")
                : "키워드 참고"
            }
          </div>
        </div>
        <span class="btn btn-ghost btn-sm">가이드 열기 &rarr;</span>
      `;
      item.addEventListener("click", () => {
        onOpenGuideDetail(guide.id);
      });
      els.answerSources.appendChild(item);
    }
  }

  async function handleAskSubmit() {
    if (isGenerating) return;

    if (!hasApiKey()) {
      showToast("먼저 상단에서 Google AI Studio API 키를 입력·저장해주세요.", "error");
      els.apiKeyInput?.focus();
      return;
    }

    const questionText = els.questionInput.value.trim();
    if (!questionText) {
      showToast("질문할 업무 내용을 입력해주세요.", "error");
      els.questionInput.focus();
      return;
    }

    const allGuides = getGuides();
    if (!allGuides.length) {
      showToast("등록된 업무 가이드가 없습니다.", "error");
      return;
    }

    const localRetrieval = getCurrentRetrieval();
    if (searchMode === "fast" && !localRetrieval.matches.length) {
      showToast(
        "선택한 태그 또는 질문과 일치하는 참고 가이드가 없습니다. 태그를 선택하거나 'AI 스마트 선별' 모드를 사용해보세요.",
        "error"
      );
      return;
    }

    const selectedTagsArr = [...selectedTags];

    isGenerating = true;
    activeAbortController = new AbortController();
    updateAskButtonState();

    els.answerEmpty.classList.add("hidden");
    els.answerBodyWrap.classList.add("hidden");
    els.answerLoading.classList.remove("hidden");

    const startedAt = Date.now();
    try {
      let finalMatches = localRetrieval.matches;
      let routerReason = "";

      if (searchMode === "all") {
        if (els.answerLoadingText) {
          els.answerLoadingText.textContent = `전체 가이드 ${allGuides.length}건을 종합 분석해 답변을 작성하고 있습니다...`;
        }
        finalMatches = allGuides.map((guide) => ({
          guide,
          matchedTags: (guide.tags || []).filter((t) => selectedTags.has(t)),
        }));
      } else if (searchMode === "smart") {
        if (els.answerLoadingText) {
          els.answerLoadingText.textContent = `1/2단계: AI가 전체 가이드 ${allGuides.length}건 목차에서 필요한 문서를 선별하고 있습니다...`;
        }
        try {
          const routed = await selectGuidesWithAI({
            apiKey: apiKey.trim(),
            model: selectedModel,
            guides: allGuides,
            selectedTags: selectedTagsArr,
            questionText,
            maxGuides,
            signal: activeAbortController.signal,
          });
          routerReason = routed.reason;

          const guideById = new Map(allGuides.map((g) => [g.id, g]));
          const localTagMap = new Map(
            localRetrieval.matches.map((m) => [m.guide.id, m.matchedTags])
          );
          const merged = [];
          const seen = new Set();

          // AI 선별 가이드 우선 포함
          for (const id of routed.selectedIds) {
            const guide = guideById.get(id);
            if (!guide || seen.has(id)) continue;
            seen.add(id);
            const matchedTags = localTagMap.get(id) || [];
            merged.push({
              guide,
              matchedTags: matchedTags.length ? matchedTags : ["AI 선별"],
            });
          }

          // 로컬 태그·키워드 상위 후보도 예산 내에서 보강 합집합
          for (const item of localRetrieval.matches) {
            if (merged.length >= maxGuides) break;
            if (seen.has(item.guide.id)) continue;
            seen.add(item.guide.id);
            merged.push(item);
          }

          if (merged.length) {
            finalMatches = merged.slice(0, maxGuides);
          }
        } catch (routerError) {
          if (routerError.name === "AbortError") throw routerError;
          console.warn("[RAG Smart Router Fallback]", routerError);
          // 1단계 선별 실패 시 로컬 하이브리드 검색 결과로 자동 폴백
        }

        if (!finalMatches.length) {
          throw new Error(
            "질문과 관련된 참고 가이드를 찾지 못했습니다. 업무 태그를 선택하거나 질문을 더 구체적으로 입력해주세요."
          );
        }

        if (els.answerLoadingText) {
          els.answerLoadingText.textContent = `2/2단계: 선별된 가이드 ${finalMatches.length}건 원문을 바탕으로 답변을 작성하고 있습니다...`;
        }
      } else {
        if (els.answerLoadingText) {
          els.answerLoadingText.textContent = `참고 가이드 ${finalMatches.length}건을 분석해 답변을 작성하고 있습니다...`;
        }
      }

      const prompt = buildFinalPrompt(finalMatches, questionText, selectedTagsArr);
      const answerText = await callGeminiAPI({
        apiKey: apiKey.trim(),
        model: selectedModel,
        prompt,
        signal: activeAbortController.signal,
        temperature: 0.15,
      });

      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      lastAnswerMarkdown = answerText;

      const modeLabel =
        searchMode === "all"
          ? "전체 가이드 참조"
          : searchMode === "smart"
          ? "AI 스마트 선별"
          : "태그 빠른 검색";
      els.answerMeta.textContent = `모델: ${selectedModel} · ${modeLabel} (${finalMatches.length}건) · ${elapsedSec}초 소요${
        routerReason ? ` · ${routerReason}` : ""
      }`;
      els.answerContent.innerHTML = renderRagMarkdown(answerText);
      renderAnswerSources(finalMatches);

      els.answerLoading.classList.add("hidden");
      els.answerBodyWrap.classList.remove("hidden");
      showToast("참고 가이드를 바탕으로 AI 업무 답변이 생성되었습니다.", "success");
    } catch (error) {
      els.answerLoading.classList.add("hidden");
      if (error.name === "AbortError") {
        showToast("AI 답변 생성을 취소했습니다.");
        if (lastAnswerMarkdown) {
          els.answerBodyWrap.classList.remove("hidden");
        } else {
          els.answerEmpty.classList.remove("hidden");
        }
      } else {
        console.error("[RAG Gemini Error]", error);
        showToast(error.message || "AI 답변 생성 중 오류가 발생했습니다.", "error");
        if (lastAnswerMarkdown) {
          els.answerBodyWrap.classList.remove("hidden");
        } else {
          els.answerEmpty.classList.remove("hidden");
        }
      }
    } finally {
      isGenerating = false;
      activeAbortController = null;
      updateAskButtonState();
    }
  }

  function prefillFromTask(task) {
    if (!task) return;

    const allTagsMap = new Map(
      getAllGuideTags().map((t) => [t.toLowerCase(), t])
    );
    selectedTags = new Set();
    for (const tag of task.tags || []) {
      const canonical = allTagsMap.get(tag.toLowerCase());
      if (canonical) selectedTags.add(canonical);
    }

    const lines = [`업무 제목: ${task.title || ""}`];
    if (task.dueDate) {
      lines.push(`마감일: ${task.dueDate}`);
    }
    if (task.description) {
      lines.push(`상세 내용:\n${task.description}`);
    }
    lines.push("이 업무를 처리하기 위한 결재선, 진행 절차, 적요, 필수 첨부서류 및 주의사항을 알려주세요.");

    els.questionInput.value = lines.join("\n");
    renderTags();
    renderMatchedGuides();
    els.questionInput.focus();
  }

  function refreshUI() {
    renderTags();
    renderMatchedGuides();
    if (hasApiKey() && modelsLoadedForKey !== apiKey.trim()) {
      loadModelsForCurrentKey({ silent: true });
    }
  }

  function resetSession() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    isGenerating = false;
    selectedTags = new Set();
    tagSearchQuery = "";
    lastAnswerMarkdown = "";
    if (els.tagSearchInput) els.tagSearchInput.value = "";
    if (els.questionInput) els.questionInput.value = "";
    if (els.answerBodyWrap) els.answerBodyWrap.classList.add("hidden");
    if (els.answerLoading) els.answerLoading.classList.add("hidden");
    if (els.answerEmpty) els.answerEmpty.classList.remove("hidden");
    renderApiKeyState();
    refreshUI();
  }

  // 이벤트 바인딩
  if (els.btnToggleKey) {
    els.btnToggleKey.addEventListener("click", () => {
      const isHidden = els.apiKeyInput.type === "password";
      els.apiKeyInput.type = isHidden ? "text" : "password";
      els.btnToggleKey.textContent = isHidden ? "숨기기" : "보기";
    });
  }

  if (els.btnSaveKey) {
    els.btnSaveKey.addEventListener("click", async () => {
      const nextKey = els.apiKeyInput.value.trim();
      if (!nextKey) {
        showToast("Google AI Studio API 키를 입력해주세요.", "error");
        els.apiKeyInput.focus();
        return;
      }
      apiKey = nextKey;
      modelsLoadedForKey = "";
      safeSetStorage(STORAGE_API_KEY, apiKey);
      els.apiKeyInput.type = "password";
      if (els.btnToggleKey) els.btnToggleKey.textContent = "보기";
      renderApiKeyState();
      showToast("API 키가 저장되었습니다. 사용 가능한 모델 목록을 조회합니다...", "info");
      await loadModelsForCurrentKey({ silent: false });
    });
  }

  if (els.btnRefreshModels) {
    els.btnRefreshModels.addEventListener("click", () => {
      loadModelsForCurrentKey({ silent: false });
    });
  }

  if (els.btnClearKey) {
    els.btnClearKey.addEventListener("click", () => {
      if (!window.confirm("저장된 Google AI Studio API 키를 삭제하시겠습니까?")) {
        return;
      }
      apiKey = "";
      modelsLoadedForKey = "";
      availableModels = [...FALLBACK_MODELS];
      safeSetStorage(STORAGE_API_KEY, "");
      renderApiKeyState();
      showToast("API 키가 삭제되었습니다.");
    });
  }

  if (els.modelSelect) {
    els.modelSelect.addEventListener("change", (e) => {
      selectedModel = e.target.value || DEFAULT_MODEL;
      safeSetStorage(STORAGE_MODEL_KEY, selectedModel);
    });
  }

  if (els.tagSearchInput) {
    els.tagSearchInput.addEventListener("input", (e) => {
      tagSearchQuery = e.target.value;
      renderTags();
    });
  }

  if (els.btnClearTags) {
    els.btnClearTags.addEventListener("click", () => {
      selectedTags.clear();
      renderTags();
      renderMatchedGuides();
    });
  }

  if (els.searchModeSelect) {
    els.searchModeSelect.addEventListener("change", (e) => {
      searchMode = e.target.value || "smart";
      if (els.maxGuidesSelect) {
        els.maxGuidesSelect.disabled = searchMode === "all";
      }
      renderMatchedGuides();
    });
  }

  if (els.maxGuidesSelect) {
    els.maxGuidesSelect.addEventListener("change", (e) => {
      maxGuides = Number(e.target.value) || 8;
      renderMatchedGuides();
    });
  }

  if (els.questionInput) {
    els.questionInput.addEventListener("input", () => {
      renderMatchedGuides();
    });
    els.questionInput.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        handleAskSubmit();
      }
    });
  }

  if (els.btnAsk) {
    els.btnAsk.addEventListener("click", handleAskSubmit);
  }

  if (els.btnCancel) {
    els.btnCancel.addEventListener("click", () => {
      if (activeAbortController) {
        activeAbortController.abort();
      }
    });
  }

  if (els.btnCopyAnswer) {
    els.btnCopyAnswer.addEventListener("click", async () => {
      if (!lastAnswerMarkdown) return;
      try {
        await navigator.clipboard.writeText(lastAnswerMarkdown);
        showToast("AI 답변이 클립보드에 복사되었습니다.", "success");
      } catch {
        showToast("복사에 실패했습니다. 텍스트를 직접 선택해 복사해주세요.", "error");
      }
    });
  }

  // 초기 렌더링
  renderQuickExamples();
  renderApiKeyState();

  return {
    refreshUI,
    prefillFromTask,
    resetSession,
  };
}
