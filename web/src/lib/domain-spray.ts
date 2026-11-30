export const DOMAIN_SPRAY_COLORS = ['#79adfa', '#edc65b', '#ed8fa9', '#89d7ad', '#b9a2f4', '#f5e4cd'] as const;
export const DOMAIN_SPRAY_BRUSHES = [
  { id: 'fine', label: '细喷' },
  { id: 'wide', label: '宽喷' },
  { id: 'solid', label: '实笔' },
] as const;
export const DEFAULT_DOMAIN_SPRAY_BRUSH = 'wide';
export const DOMAIN_SPRAY_POINTS = 48;
export const DOMAIN_SPRAY_LAYERS = 24;
export const DOMAIN_SPRAY_SPACE = 1000;

export type DomainSprayColor = typeof DOMAIN_SPRAY_COLORS[number];
export type DomainSprayBrush = typeof DOMAIN_SPRAY_BRUSHES[number]['id'];
export type DomainSprayPoint = [x: number, y: number];
export type DomainSprayPaths = { color: DomainSprayColor; points: DomainSprayPoint[]; brush?: DomainSprayBrush };
export type DomainSprayStroke = DomainSprayPaths & { id: number };

export function parseDomainSpray(color: unknown, points: unknown, brushId: unknown): DomainSprayPaths | null {
  const paint = DOMAIN_SPRAY_COLORS.find(value => value === color);
  const brush = brushId === undefined ? DEFAULT_DOMAIN_SPRAY_BRUSH : DOMAIN_SPRAY_BRUSHES.find(option => option.id === brushId)?.id;
  if (!paint || !brush || !Array.isArray(points) || !points.length || points.length > DOMAIN_SPRAY_POINTS) return null;
  const coordinate = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= DOMAIN_SPRAY_SPACE;
  const path: DomainSprayPoint[] = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !coordinate(point[0]) || !coordinate(point[1])) return null;
    path.push([point[0], point[1]]);
  }
  return { color: paint, points: path, brush };
}
