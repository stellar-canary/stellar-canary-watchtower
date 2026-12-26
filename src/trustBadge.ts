import { RiskBreakdown } from './types.js';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function gradeColor(grade: RiskBreakdown['grade']): string {
  switch (grade) {
    case 'A+':
    case 'A':
      return '#10b981';
    case 'B':
      return '#38bdf8';
    case 'C':
      return '#f59e0b';
    case 'D':
    case 'F':
    default:
      return '#ef4444';
  }
}

export function renderTrustBadgeSvg(params: {
  code: string;
  grade: RiskBreakdown['grade'];
  score: number;
  watched: boolean;
}): string {
  const leftText = `Stellar Canary · ${escapeXml(params.code)}`;
  const rightText = params.watched
    ? `${escapeXml(params.grade)} (${params.score}/100)`
    : 'UNTRACKED';
  const color = params.watched ? gradeColor(params.grade) : '#64748b';

  const leftWidth = Math.max(118, leftText.length * 6.8 + 18);
  const rightWidth = Math.max(78, rightText.length * 6.8 + 18);
  const totalWidth = Math.round(leftWidth + rightWidth);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" role="img" aria-label="${leftText}: ${rightText}">
  <linearGradient id="sc-grad" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".12"/>
    <stop offset="1" stop-opacity=".12"/>
  </linearGradient>
  <clipPath id="sc-clip">
    <rect width="${totalWidth}" height="22" rx="4" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#sc-clip)">
    <rect width="${Math.round(leftWidth)}" height="22" fill="#0f172a"/>
    <rect x="${Math.round(leftWidth)}" width="${Math.round(rightWidth)}" height="22" fill="${color}"/>
    <rect width="${totalWidth}" height="22" fill="url(#sc-grad)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace" font-size="11" font-weight="600">
    <text x="${Math.round(leftWidth / 2)}" y="15">${leftText}</text>
    <text x="${Math.round(leftWidth + rightWidth / 2)}" y="15">${rightText}</text>
  </g>
</svg>`;
}
