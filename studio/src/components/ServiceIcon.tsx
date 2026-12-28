import { CalendarHeart, Crown, Droplets, Gem, Gift, Hand, Scissors, Star, type LucideIcon } from 'lucide-react';

// Pictures for the salon menu. All ready-made, from free icon sets, copied in so
// they work offline. Don't draw new ones here: pick one at icones.js.org.
//   IconPark (Apache 2.0) · Health Icons (MIT) · Lucide and Lucide Lab (ISC) · Material Symbols and Material Design Icons (Apache 2.0)

const LUCIDE = {
  star: Star, scissors: Scissors, drops: Droplets, gem: Gem, gift: Gift, calendarHeart: CalendarHeart, crown: Crown, hand: Hand,
} satisfies Record<string, LucideIcon>;

/** [grid size, the icon's own drawing, extra line weight so thin sets match the rest] */
const COPIED = {
  // icon-park-outline:eyebrow
  brow: [48, '<g fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="4"><path d="M24 40c9.941 0 18-10 18-10s-8.059-10-18-10S6 30 6 30s8.059 10 18 10Z"/><path d="M24 34a4 4 0 1 0 0-8a4 4 0 0 0 0 8Zm4-28c-7 0-18 3.5-21 6s-1 7 1 6s15.2-5.8 20-7s11.667.833 14 2c-2.333-2-7-7-14-7Z"/></g>'],
  // mdi:face-woman-outline
  face: [24, '<path fill="currentColor" d="M12 2C6.5 2 2 6.5 2 12v10h20V12c0-5.5-4.5-10-10-10m0 2c2.9 0 5.44 1.56 6.84 3.88c-.43.07-.88.12-1.34.12c-2.9 0-5.44-1.56-6.84-3.88c.43-.07.88-.12 1.34-.12M8.08 5.03a8.05 8.05 0 0 1-3.66 4.44a8.05 8.05 0 0 1 3.66-4.44M4 11.86c2.6-.98 4.69-2.99 5.74-5.55A10 10 0 0 0 17.5 10c.75 0 1.47-.09 2.17-.24c.21.71.33 1.46.33 2.24c0 4.41-3.59 8-8 8s-8-3.59-8-8zM4 20v-2c.57.75 1.25 1.43 2 2zm16 0h-2c.75-.57 1.43-1.25 2-2zm-6.25-7a1.25 1.25 0 1 1 2.5 0a1.25 1.25 0 0 1-2.5 0m-6 0a1.25 1.25 0 1 1 2.5 0a1.25 1.25 0 0 1-2.5 0"/>'],
  // mdi:arm-flex-outline
  underarm: [24, '<path fill="currentColor" d="M7 7.76v8.49h4.08l.6-.91c1.16-1.79 3.25-2.59 4.79-2.59c.53 0 .98.09 1.32.25c.91.41 1.16 1.18 1.21 1.74c.08 1.13-.5 2.29-1.5 2.97c-.9.62-3.06 1.29-5.63 1.29c-1.75 0-4.26-.31-6.75-1.7c.29-2.45.88-6.42 1.88-9.54M7 3C4 7.09 3 18.34 3 18.34C5.9 20.31 9.08 21 11.87 21c2.99 0 5.52-.79 6.77-1.64c3-2.04 3.3-6.65 0-8.18c-.64-.29-1.38-.43-2.17-.43c-2.3 0-4.97 1.21-6.47 3.5H9V7.09h2L12 4z"/>'],
  // healthicons:arm-outline
  arm: [48, '<path fill="currentColor" d="M4 27a1 1 0 0 1 1-1h11.523a13 13 0 0 1 3.153.388l1.863.466a13 13 0 0 1 6.586-5.194L32 20.293v-1.39a5 5 0 0 1 1.096-3.123l3.123-3.905a1 1 0 0 1 1.417-.146l.367.302c.22.182.409.39.564.615l.43-.593a3 3 0 0 1 4.227-.635l.376.282a1 1 0 0 1 .39.942l-1 7a1 1 0 0 1-.476.716l-4.819 2.891l-3.83 5.426a13 13 0 0 1-5.792 4.573l-1.511.604l-.683.684A5 5 0 0 1 22.343 36h-1.18l-4 1.333a13 13 0 0 1-4.11.667H5a1 1 0 0 1-1-1v-1h9.053c1.182 0 2.356-.19 3.478-.564l4.153-1.385a1 1 0 0 1 .316-.05h1.343a3 3 0 0 0 2.122-.88l.828-.828q.145-.145.336-.221l1.701-.681a11 11 0 0 0 4.902-3.87l3.951-5.598a1 1 0 0 1 .303-.28l4.591-2.756l.848-5.934a1 1 0 0 0-1.31.277l-2.806 3.858a1 1 0 1 1-1.618-1.176l.712-.978a1 1 0 0 0 .144-.892l-2.39 2.987A3 3 0 0 0 34 18.903V21a1 1 0 0 1-.667.943l-4.542 1.603a11 11 0 0 0-5.667 4.543l-.276.441a1 1 0 0 1-1.09.44l-2.567-.642A11 11 0 0 0 16.523 28H4z"/>', 1],
  // healthicons:leg-outline
  leg: [48, '<path fill="currentColor" d="M22.748 4H21.5a1 1 0 0 0-.975.78l-3.353 14.847A7 7 0 0 0 17 21.17v2.322a7 7 0 0 0 .385 2.29l3.854 11.133L15.814 39H13a1 1 0 0 0-1 1v1a3 3 0 0 0 3 3h3.32a3 3 0 0 0 .536-.048l4.011-.73a3 3 0 0 1 1.878.269l.061.03a3.934 3.934 0 0 0 4.747-6.08l-1.536-1.791l.369-8.115a9 9 0 0 0-1.359-5.178l-.779-1.247a54 54 0 0 0 3.699-4.727c2.143-3.09 4.511-7.254 5.044-11.25A1 1 0 0 0 34 4h-.667l-.529 2c-.717 3.181-2.62 6.531-4.5 9.242a52 52 0 0 1-3.704 4.712l-.31.34l-.014.017l-.004.003c-.311.331-.36.83-.12 1.216l1.18 1.886a7 7 0 0 1 1.056 4.028L26 35.954a1 1 0 0 0 .24.697l1.793 2.092a1.934 1.934 0 0 1-2.333 2.99l-.061-.031a5 5 0 0 0-3.13-.447l-4.012.729q-.088.015-.178.016H15a1 1 0 0 1-1-1h2a1 1 0 0 0 .359-.067l6.5-2.5a1 1 0 0 0 .586-1.26l-4.17-12.047A5 5 0 0 1 19 23.491v-2.322a5 5 0 0 1 .123-1.101z"/>', 1],
  // healthicons:body-outline
  body: [48, '<g fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"><path d="M24 12a3 3 0 1 0 0-6a3 3 0 0 0 0 6m0 2a5 5 0 1 0 0-10a5 5 0 0 0 0 10"/><path d="M17.374 18.314A2 2 0 0 1 19 20.28V41a1 1 0 0 0 1 1h.087a1 1 0 0 0 .996-.91L22 31a2 2 0 0 1 4 0l.917 10.09a1 1 0 0 0 .996.91H28a1 1 0 0 0 1-1V20.317a2 2 0 0 1 1.626-1.965c1.756-.334 3.613-.797 5.654-1.392a1 1 0 1 0-.56-1.92c-4.634 1.35-8.19 1.976-11.716 1.96c-3.53-.016-7.09-.674-11.737-1.963a1 1 0 1 0-.534 1.927c2.033.564 3.886 1.016 5.641 1.35m5.604 23.489A3 3 0 0 1 20.087 44H20a3 3 0 0 1-3-3V20.28c-1.826-.348-3.735-.816-5.802-1.39a3 3 0 1 1 1.604-5.78c4.57 1.267 7.935 1.875 11.211 1.89c3.266.014 6.618-.56 11.148-1.88a3 3 0 1 1 1.678 5.76c-2.084.608-4.004 1.088-5.839 1.437V41a3 3 0 0 1-3 3h-.087a3 3 0 0 1-2.988-2.728l-.917-10.09a2 2 0 0 1-.008-.177q0 .088-.008.176l-.918 10.09a3 3 0 0 1-.096.532"/></g>', 1],
  // icon-park-outline:facial-cleanser
  cleanser: [48, '<g fill="none" stroke="currentColor" stroke-width="4"><path stroke-linecap="round" stroke-linejoin="round" d="M15 34v10h18V34"/><path d="M31.935 4h-15.95C9.043 4 8.514 8.605 9.25 11.04L14.989 34h17.942s4.644-17.817 5.888-22.96c.589-2.435.09-7.057-6.884-7.04Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M20.488 19.09c1.64-1.944 2.903-4.631 3.586-6.09c1.196 1.459 3.792 5.118 4.612 7.063c1.025 2.432-1.537 5.35-4.612 5.35c-3.074 0-5.636-3.89-3.586-6.322"/></g>'],
  // icon-park-outline:hair-dryer
  dryer: [48, '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="4"><path d="m19.193 21.544l2.319 18.552a3.473 3.473 0 0 1-6.892.862l-2.374-18.989"/><path d="M13 4a9 9 0 0 0 0 18c1.578 0 3.74-.175 6.193-.456l12.403-2.022L44 17.5v-9L28.5 6.25zm24 4.2v9.6m7-.3l-12.403 2.022M44 8.5L28.5 6.25"/><path d="M16 13a3 3 0 1 1-6 0a3 3 0 0 1 6 0"/></g>'],
  // icon-park-outline:comb
  comb: [48, '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" d="M4.201 31.071L16.93 43.8L43.8 16.93L31.071 4.201M9.151 26.122l7.071 7.071m-1.414-12.728l7.07 7.071m-1.413-12.728l7.07 7.071M26.121 9.151l7.071 7.071M12.687 39.557l26.87-26.87"/>'],
  // icon-park-outline:foundation-makeup
  bottle: [48, '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" d="M13 19a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v19s0 6-6 6h-8c-6 0-6-6-6-6zm5-7h10v5H18zm0 0V9c0-3 3-5 6-5h11s-7 2-7 6v2"/>'],
  // material-symbols:spa-outline
  spa: [24, '<path fill="currentColor" d="M12 22q-1.825-.225-3.625-.987t-3.212-2.188t-2.288-3.6T2 10V9h1q1.275 0 2.625.325t2.525.975q.3-2.15 1.363-4.413T12 2q1.425 1.625 2.488 3.888T15.85 10.3q1.175-.65 2.525-.975T21 9h1v1q0 3.05-.875 5.225t-2.287 3.6t-3.2 2.188T12 22m-.05-2.05q-.275-4.15-2.463-6.275T4.05 11.05q.275 4.275 2.538 6.375t5.362 2.525M12 13.6q.375-.55.913-1.137t1.037-1.013q-.05-1.425-.562-2.975T12 5.45q-.875 1.475-1.388 3.025t-.562 2.975q.5.425 1.05 1.013T12 13.6m1.95 5.9q.925-.3 1.925-.875t1.863-1.562t1.475-2.463t.737-3.55q-2.35.35-4.125 1.563T13.1 15.7q.3.8.513 1.75t.337 2.05M12 22"/>'],
  // icon-park-outline:foot
  foot: [48, '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" d="M19 8c1.766 7.879 2.783 24.837-5.693 28.618c-.481.316-2.15.851-5.618.473c-2.006-.219-4.284 2.263-1.123 5.673c.776.838 2.504 1.702 6.741.945h7.705c1.926 0 5.105-2.363 8.186-8.036c1.124-1.576 4.334-4.822 8.187-5.2c2.408-.158 6.838-2.08 5.297-8.51C39.926 15.506 33.54 9.296 32 4"/>'],
  // icon-park-outline:lipstick
  lipstick: [48, '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" d="M29 24h12v20H29zM7 24h14v20H7zm3-12.545V24h8V4c-6.5 0-8 5.636-8 7.454M7 32h14"/>'],
  // lucide-lab:gem-ring
  ring: [24, '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M13.2 8.1L16 4.4L14.4 2H9.6L8 4.4l2.8 3.7"/><circle cx="12" cy="15" r="7"/></g>'],
} satisfies Record<string, [number, string, number?]>;

export type ServiceIconName = keyof typeof LUCIDE | keyof typeof COPIED;

/** Which picture fits a service or category, from its English name, so new services get one by themselves. */
export function iconFor(name: string): ServiceIconName {
  const n = name.toLowerCase();
  if (n.includes('brow') || n.includes('waxing & threading')) return 'brow';
  if (n.includes('thread')) return 'face';
  if (n.includes('wax')) {
    if (n.includes('face')) return 'face';
    if (n.includes('underarm')) return 'underarm';
    if (n.includes('arm')) return 'arm';
    if (n.includes('leg')) return 'leg';
    return 'body';
  }
  if (n.includes('hydra')) return 'drops';
  if (/diamond|gold|pearl/.test(n) && n.includes('facial')) return 'gem';
  if (n.includes('facial')) return 'face';
  if (n.includes('cleanup')) return 'cleanser';
  if (/straighten|styling/.test(n)) return 'comb';
  if (n.includes('dryer')) return 'dryer';
  if (/condition|oil/.test(n)) return 'bottle';
  if (n.includes('spa')) return 'spa';
  if (/cut|trim|hair/.test(n)) return 'scissors';
  if (n.includes('mani')) return 'hand';
  if (n.includes('bleach')) return 'cleanser';
  if (n.includes('pedi')) return 'foot';
  if (n.includes('pre-bridal')) return 'calendarHeart';
  if (n.includes('package') || n.includes('offer')) return 'gift';
  if (n.includes('bridal')) return 'crown';
  if (n.includes('engagement')) return 'ring';
  if (/party|makeup/.test(n)) return 'lipstick';
  return 'star';
}

/** Pictures only earn their place in a list when they tell its rows apart: not six scissors in a row. */
export const picturesHelp = (items: { name_en: string }[]) => {
  const count = new Map<string, number>();
  for (const s of items) count.set(iconFor(s.name_en), (count.get(iconFor(s.name_en)) ?? 0) + 1);
  return count.size > 1 && Math.max(...count.values()) <= items.length / 2;
};

export function ServiceIcon({ name, size = 24 }: { name: ServiceIconName; size?: number }) {
  if (name in LUCIDE) {
    const Icon = LUCIDE[name as keyof typeof LUCIDE];
    return <Icon size={size} aria-hidden="true" />;
  }
  const [grid, body, extra] = COPIED[name as keyof typeof COPIED] as [number, string, number?];
  // The drawings are fixed text in this file, never anything typed by a person.
  return (
    <svg width={size} height={size} viewBox={`0 0 ${grid} ${grid}`} fill="none" aria-hidden="true"
      {...(extra && { stroke: 'currentColor', strokeWidth: extra })} dangerouslySetInnerHTML={{ __html: body }} />
  );
}
