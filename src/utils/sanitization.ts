import { ClinicianNote } from '../types';

export const clampStr = (val: string, max: number): string => val.trim().slice(0, max);

export function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 64);
}

export function sanitizeClinicNotes(notes: ClinicianNote[]): ClinicianNote[] {
  return notes.slice(0, 25).map((note) => ({
    ...note,
    id: clampStr(note.id, 64) || `N-${Date.now()}`,
    author: clampStr(note.author, 120) || 'Clinic Staff',
    createdAt: clampStr(note.createdAt, 20),
    text: clampStr(note.text, 1000) || '-',
  }));
}

export function sanitizeCustomAnswers(
  answers: Record<string, string>
): Record<string, string> {
  const entries = Object.entries(answers).slice(0, 15);
  return entries.reduce<Record<string, string>>((acc, [key, value]) => {
    const cleanKey = clampStr(key, 64);
    if (cleanKey) {
      acc[cleanKey] = clampStr(String(value ?? ''), 500);
    }
    return acc;
  }, {});
}

export function escapeCsvCell(raw: string): string {
  const safeFormula = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safeFormula.replace(/"/g, '""')}"`;
}
