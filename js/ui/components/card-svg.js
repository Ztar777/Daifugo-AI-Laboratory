import {
  RANK_A,
  RANK_J,
  RANK_K,
  RANK_Q,
  SUIT_COLORS,
  SUIT_SYMBOLS,
  getRankIndex,
  getRankLabel,
  getSuit,
  isJoker,
  isValidCardId,
} from '../../core/constants.js';

function drawSuitGlyph(suit, cx, cy, size, color) {
  const s = size / 2;
  if (suit === 0) {
    // Spade
    return `<path d="M${cx} ${cy - s} C${cx + s * 0.95} ${cy - s * 0.1}, ${cx + s * 0.98} ${cy + s * 0.62}, ${cx} ${cy + s * 0.42} C${cx - s * 0.98} ${cy + s * 0.62}, ${cx - s * 0.95} ${cy - s * 0.1}, ${cx} ${cy - s} Z M${cx - s * 0.24} ${cy + s * 0.9} L${cx} ${cy + s * 0.28} L${cx + s * 0.24} ${cy + s * 0.9} Z" fill="${color}" />`;
  }
  if (suit === 1) {
    // Heart
    return `<path d="M${cx} ${cy + s * 0.92} C${cx - s * 1.05} ${cy + s * 0.12}, ${cx - s * 1.02} ${cy - s * 0.85}, ${cx - s * 0.42} ${cy - s * 0.85} C${cx - s * 0.12} ${cy - s * 0.85}, ${cx} ${cy - s * 0.56}, ${cx} ${cy - s * 0.4} C${cx} ${cy - s * 0.56}, ${cx + s * 0.12} ${cy - s * 0.85}, ${cx + s * 0.42} ${cy - s * 0.85} C${cx + s * 1.02} ${cy - s * 0.85}, ${cx + s * 1.05} ${cy + s * 0.12}, ${cx} ${cy + s * 0.92} Z" fill="${color}" />`;
  }
  if (suit === 2) {
    // Diamond
    return `<path d="M${cx} ${cy - s * 0.98} L${cx + s * 0.78} ${cy} L${cx} ${cy + s * 0.98} L${cx - s * 0.78} ${cy} Z" fill="${color}" />`;
  }
  // Club
  const r = s * 0.38;
  return `<circle cx="${cx}" cy="${cy - s * 0.42}" r="${r}" fill="${color}" /><circle cx="${cx - s * 0.44}" cy="${cy + s * 0.08}" r="${r}" fill="${color}" /><circle cx="${cx + s * 0.44}" cy="${cy + s * 0.08}" r="${r}" fill="${color}" /><path d="M${cx - s * 0.25} ${cy + s * 0.9} L${cx} ${cy + s * 0.12} L${cx + s * 0.25} ${cy + s * 0.9} Z" fill="${color}" />`;
}

function drawJokerSvg() {
  return `
    <svg viewBox="0 0 80 112" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="ジョーカー">
      <rect x="1.5" y="1.5" width="77" height="109" rx="9" fill="#f8fbfe" stroke="#4496d3" stroke-width="2.5" />
      <rect x="6" y="6" width="68" height="100" rx="6" fill="none" stroke="#d3e7f7" stroke-width="1.5" />
      <text x="11" y="21" font-family="ui-sans-serif,system-ui,sans-serif" font-size="13" font-weight="800" fill="#1b6ca8">J</text>
      <text x="11" y="33" font-family="ui-sans-serif,system-ui,sans-serif" font-size="10" font-weight="800" fill="#1b6ca8">K</text>
      <text x="69" y="99" font-family="ui-sans-serif,system-ui,sans-serif" font-size="13" font-weight="800" fill="#1b6ca8" text-anchor="end">J</text>
      <text x="69" y="87" font-family="ui-sans-serif,system-ui,sans-serif" font-size="10" font-weight="800" fill="#1b6ca8" text-anchor="end">K</text>
      <!-- Jester Hat Crown -->
      <path d="M21 63 L17 44 L31 53 L40 35 L49 53 L63 44 L59 63 Z" fill="#1b6ca8" />
      <circle cx="17" cy="41" r="4" fill="#4496d3" />
      <circle cx="40" cy="31" r="4.5" fill="#d97706" />
      <circle cx="63" cy="41" r="4" fill="#4496d3" />
      <rect x="21" y="65" width="38" height="7" rx="3.5" fill="#4496d3" />
      <text x="40" y="86" font-family="ui-sans-serif,system-ui,sans-serif" font-size="11" font-weight="800" letter-spacing="0.08em" fill="#1b6ca8" text-anchor="middle">JOKER</text>
    </svg>
  `;
}

export function createCardBackSvg() {
  return `
    <svg viewBox="0 0 80 112" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="1.5" y="1.5" width="77" height="109" rx="9" fill="#ffffff" stroke="#b8c6d4" stroke-width="2" />
      <rect x="6" y="6" width="68" height="100" rx="6" fill="#1b6ca8" />
      <rect x="11" y="11" width="58" height="90" rx="4" fill="none" stroke="#8cc3ea" stroke-width="1.5" stroke-dasharray="3 3" />
      <path d="M40 34 L54 56 L40 78 L26 56 Z" fill="#4496d3" opacity="0.88" />
      <path d="M40 42 L49 56 L40 70 L31 56 Z" fill="#d3e7f7" />
    </svg>
  `;
}

export function createCardSvg(cardId) {
  if (isJoker(cardId)) return drawJokerSvg();
  if (!isValidCardId(cardId)) {
    return createCardBackSvg();
  }

  const suit = getSuit(cardId);
  const rankIdx = getRankIndex(cardId);
  const rankLabel = getRankLabel(rankIdx);
  const isRed = SUIT_COLORS[suit] === 'red';
  const color = isRed ? '#c62828' : '#18222d';
  const suitName = ['スペード', 'ハート', 'ダイヤ', 'クラブ'][suit];
  const isCourt = rankIdx === RANK_J || rankIdx === RANK_Q || rankIdx === RANK_K;
  const isAce = rankIdx === RANK_A;

  const fontSizeRank = rankLabel === '10' ? 17 : 20;
  const cornerX = rankLabel === '10' ? 10 : 12;

  const centerArt = isCourt
    ? `
      <rect x="20" y="29" width="40" height="54" rx="6" fill="${isRed ? '#fdf0f0' : '#f1f5f9'}" stroke="${color}" stroke-width="1.2" opacity="0.95" />
      <text x="40" y="59" font-family="Georgia,serif" font-size="25" font-weight="700" fill="${color}" text-anchor="middle">${rankLabel}</text>
      ${drawSuitGlyph(suit, 40, 72, 13, color)}
    `
    : drawSuitGlyph(suit, 40, 58, isAce ? 34 : 28, color);

  return `
    <svg viewBox="0 0 80 112" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${suitName}の${rankLabel}">
      <rect x="1.5" y="1.5" width="77" height="109" rx="9" fill="#f8fbfe" stroke="#b8c6d4" stroke-width="2" />
      <text x="${cornerX}" y="24" font-family="ui-sans-serif,system-ui,sans-serif" font-size="${fontSizeRank}" font-weight="800" fill="${color}">${rankLabel}</text>
      ${drawSuitGlyph(suit, 16, 36, 13, color)}
      ${centerArt}
      <g transform="rotate(180 40 56)">
        <text x="${cornerX}" y="24" font-family="ui-sans-serif,system-ui,sans-serif" font-size="${fontSizeRank}" font-weight="800" fill="${color}">${rankLabel}</text>
        ${drawSuitGlyph(suit, 16, 36, 13, color)}
      </g>
    </svg>
  `;
}

/**
 * ジョーカーがペアや階段の一部として出されたとき、仮想の役割表示（例：JK→♠6）を作る。
 */
export function formatResolvedJokerHint(field) {
  if (!field || !field.usesJokerAsWild || !Array.isArray(field.resolvedCards)) {
    return null;
  }
  const jokers = field.resolvedCards.filter((c) => c.isJoker);
  if (jokers.length === 0) return null;
  const parts = jokers.map((j) => {
    const suitText = Number.isInteger(j.suit) ? SUIT_SYMBOLS[j.suit] : '';
    const rankText = Number.isInteger(j.rankIndex) ? getRankLabel(j.rankIndex) : '';
    return `JK→${suitText}${rankText}`;
  });
  return parts.join(' / ');
}
