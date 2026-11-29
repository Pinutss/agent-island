// What the companion can wear, drawn in the mascot's own 44x40 box (body x 4–40,
// y 12–32; eyes at y 16–24). A hat (`head`) takes the skin's own accessory off.
// Each unlocks at a bond level; the island and the app read the same list.

const INK = '#2A1A12'

function flower(cx, cy, petal) {
  return `<g><circle cx="${cx - 1.8}" cy="${cy}" r="1.7" fill="${petal}"/><circle cx="${cx + 1.8}" cy="${cy}" r="1.7" fill="${petal}"/><circle cx="${cx}" cy="${cy - 1.8}" r="1.7" fill="${petal}"/><circle cx="${cx}" cy="${cy + 1.8}" r="1.7" fill="${petal}"/><circle cx="${cx}" cy="${cy}" r="1.2" fill="#FFD84D"/></g>`
}

export const OUTFITS = [
  {
    id: 'bow',
    level: 2,
    svg: `<path d="M22 29.5L16.5 26.5V32.5Z M22 29.5L27.5 26.5V32.5Z" fill="#E5484D"/><circle cx="22" cy="29.5" r="1.6" fill="#B3262B"/>`,
  },
  {
    id: 'glasses',
    level: 4,
    svg: `<g fill="none" stroke="${INK}" stroke-width="1.4"><circle cx="14" cy="20" r="4.6"/><circle cx="30" cy="20" r="4.6"/><path d="M18.6 20h6.8M4 18.5h5.4M34.6 18.5H40"/></g><path d="M11.5 17.5l2 -1.2" stroke="#fff" stroke-opacity=".7" stroke-width="1"/>`,
  },
  {
    id: 'scarf',
    level: 6,
    svg: `<rect x="4" y="25" width="36" height="4.2" fill="#3E7CE0"/><path d="M4 27.1h36" stroke="#fff" stroke-opacity=".35" stroke-width="1"/><rect x="28" y="27" width="5.4" height="10" rx="1" fill="#3568C4"/><path d="M28.5 35h4.4" stroke="#fff" stroke-opacity=".45" stroke-width="1"/>`,
  },
  {
    id: 'flowers',
    level: 7,
    head: true,
    svg: `<path d="M5 12.5Q22 8 39 12.5" stroke="#4E9B3E" stroke-width="1.6" fill="none"/>${flower(9, 10.6, '#FF8FB1')}${flower(17, 9.2, '#FFFFFF')}${flower(25, 9, '#B79CFF')}${flower(33, 10.4, '#FF8FB1')}`,
  },
  {
    id: 'beanie',
    level: 8,
    head: true,
    svg: `<path d="M5 13Q5 -1 22 -1Q39 -1 39 13Z" fill="#7C5CDB"/><path d="M12 2v9M18 0v11M26 0v11M32 2v9" stroke="#6A4BC9" stroke-width="1.2"/><rect x="4" y="9.5" width="36" height="4.5" rx="2.2" fill="#5B3FB8"/><circle cx="22" cy="-2.5" r="3.6" fill="#F2E9FF"/>`,
  },
  {
    id: 'pumpkin',
    level: 9,
    head: true,
    svg: `<ellipse cx="14.5" cy="6.5" rx="6.5" ry="6.5" fill="#E67A1E"/><ellipse cx="29.5" cy="6.5" rx="6.5" ry="6.5" fill="#E67A1E"/><ellipse cx="22" cy="6" rx="7.5" ry="7.2" fill="#F59331"/><rect x="20.8" y="-3.6" width="2.6" height="4.6" rx="1" fill="#4E7D2A"/><path d="M23.4 -1.5q4 -2 6 0.5" stroke="#5FA33A" stroke-width="1.4" fill="none" stroke-linecap="round"/>`,
  },
  {
    id: 'crown',
    level: 10,
    head: true,
    svg: `<path d="M8 12L8 2L14 7L22 -1L30 7L36 2L36 12Z" fill="#FFCC33" stroke="#D9A21B" stroke-width="1" stroke-linejoin="round"/><circle cx="22" cy="6.5" r="1.9" fill="#E5484D"/><circle cx="13.5" cy="9.5" r="1.3" fill="#3EA6FF"/><circle cx="30.5" cy="9.5" r="1.3" fill="#3EA6FF"/>`,
  },
]

// The `dress` argument of mascotSvg for an outfit id ('' or unknown: nothing worn).
export function dressFor(id) {
  const outfit = OUTFITS.find(o => o.id === id)

  return outfit ? { svg: outfit.svg, bare: outfit.head === true } : {}
}
