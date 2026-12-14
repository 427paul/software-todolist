// 공통 텍스트 이스케이프, 태그 파싱 및 구조화 본문(# 소제목, 1. 번호 목록, - 항목) 렌더링 유틸리티

export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function parseTags(raw) {
  if (!raw) return [];
  const seen = new Set();
  const result = [];
  for (const part of String(raw).split(",")) {
    const cleaned = part.trim().replace(/^#/, "").trim();
    const key = cleaned.toLowerCase();
    if (cleaned && !seen.has(key)) {
      seen.add(key);
      result.push(cleaned);
    }
  }
  return result;
}

export function renderFormattedContent(rawText, emptyMessage = "등록된 내용이 없습니다.") {
  const lines = String(rawText || "").split(/\r?\n/);
  const html = [];
  let listType = null; // "ul" | "ol" | null
  let olNextNumber = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
      olNextNumber = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    const headingMatch = line.match(/^#{1,3}\s*([^\s#].*)$/);
    if (headingMatch) {
      closeList();
      html.push(`<h4>${escapeHtml(headingMatch[1].trim())}</h4>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${escapeHtml(ulMatch[1].trim())}</li>`);
      continue;
    }

    const olMatch = line.match(/^(\d+)\.(?!\d)\s*(.+)$/);
    if (olMatch) {
      const itemNumber = Number.parseInt(olMatch[1], 10);
      const isValidNumber = Number.isInteger(itemNumber) && itemNumber <= 2147483647;
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        if (isValidNumber) {
          olNextNumber = itemNumber;
          html.push(itemNumber === 1 ? "<ol>" : `<ol start="${itemNumber}">`);
        } else {
          olNextNumber = 1;
          html.push("<ol>");
        }
      }
      const valueAttr =
        isValidNumber && itemNumber !== olNextNumber ? ` value="${itemNumber}"` : "";
      html.push(`<li${valueAttr}>${escapeHtml(olMatch[2].trim())}</li>`);
      olNextNumber = (isValidNumber ? itemNumber : olNextNumber) + 1;
      continue;
    }

    closeList();
    html.push(`<p>${escapeHtml(line)}</p>`);
  }

  closeList();
  return html.join("") || `<p class="meta-subtle">${escapeHtml(emptyMessage)}</p>`;
}

export function stripFormattingForPreview(rawText) {
  return String(rawText || "")
    .replace(/^#{1,3}\s*/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .trim();
}
