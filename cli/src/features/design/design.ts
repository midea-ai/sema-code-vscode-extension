import type {
  CliDesignSkillInfo,
  CliDesignSystemColor,
  CliDesignSystemInfo,
} from './types.js';

const SWATCH_PRIORITY = [
  'accent',
  'primary',
  'brand',
  'foreground',
  'background',
  'muted',
  'surface',
];

export function sortDesignSwatches(
  colors: readonly CliDesignSystemColor[],
): readonly CliDesignSystemColor[] {
  const score = (key: string) => {
    const idx = SWATCH_PRIORITY.indexOf((key || '').toLowerCase());
    return idx === -1 ? 999 : idx;
  };
  return [...colors].sort((a, b) => score(a.key) - score(b.key));
}

export function filterDesignSkills(
  skills: readonly CliDesignSkillInfo[],
  query: string,
): readonly CliDesignSkillInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return skills;
  return skills.filter(
    (s) =>
      s.folderName.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q),
  );
}

export function filterDesignSystems(
  systems: readonly CliDesignSystemInfo[],
  query: string,
): readonly CliDesignSystemInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return systems;
  return systems.filter(
    (s) =>
      s.folderName.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q),
  );
}

export function formatSwatchLine(
  colors: readonly CliDesignSystemColor[],
  maxItems = 4,
): string {
  if (!colors.length) return '';
  return sortDesignSwatches(colors)
    .slice(0, maxItems)
    .map((c) => `${c.key}:${c.value}`)
    .join(' · ');
}
