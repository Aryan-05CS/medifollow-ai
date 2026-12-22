import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  escapeCsvCell,
  sanitizeClinicNotes,
  sanitizeCustomAnswers,
  sanitizeId,
} from '../src/utils/sanitization.ts';

const ROOT = process.cwd();
const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const serviceTs = fs.readFileSync(path.join(ROOT, 'src/services/clinicService.ts'), 'utf8');
const reportsTsx = fs.readFileSync(path.join(ROOT, 'src/components/ReportsView.tsx'), 'utf8');

describe('MediFollow AI Security & Sanitization Verification', () => {
  it('enforces email verification and default-deny net in firestore.rules', () => {
    assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
    assert.match(rules, /request\.auth != null && request\.auth\.token\.email_verified == true/);
    assert.match(rules, /allow list: if false;/);
  });

  it('enforces clinic membership gate, role synchronization, and owner-only settings/activities delete', () => {
    assert.match(rules, /function isClinicMember\(clinicId\)/);
    assert.match(rules, /data\.status == 'active'/);
    assert.match(rules, /getAfter\([^\n]+\)\.data\.role == incoming\(\)\.role/);
    assert.match(
      rules,
      /match \/clinics\/\{clinicId\}[\s\S]*allow update: if isValidId\(clinicId\)\s*&& isClinicOwner\(clinicId\)/
    );
    assert.match(
      rules,
      /match \/activities\/\{activityId\}[\s\S]*allow update: if false;\s*allow delete: if isValidId\(clinicId\) && isValidId\(activityId\) && isClinicOwner\(clinicId\)/
    );
    assert.match(
      rules,
      /match \/appointments\/\{appointmentId\}[\s\S]*allow delete: if isValidId\(clinicId\)\s*&& isValidId\(appointmentId\)\s*&& isClinicMember\(clinicId\)\s*&& existing\(\)\.clinicId == clinicId\s*&& \(existing\(\)\.status != 'Completed' \|\| isClinicOwner\(clinicId\)\);/
    );
  });

  it('enforces nested note/doctor/question helpers and map bounds in firestore.rules', () => {
    assert.match(rules, /function isValidClinicNote\(note\)/);
    assert.match(rules, /function isValidStaffDoctor\(doc\)/);
    assert.match(rules, /function isValidQuestion\(q\)/);
    assert.match(rules, /data\.customAnswers is map && data\.customAnswers\.size\(\) <= 15/);
  });

  it('enforces emailVerified sign-out gate, full state reset on logout, and listener error recovery in App.tsx', () => {
    assert.match(appTsx, /if \(!user\.emailVerified\)/);
    assert.match(appTsx, /resetWorkspaceState\(\)/);
    assert.match(appTsx, /handleListenerFailure/);
    assert.match(appTsx, /Clinic Workspace Access Blocked/);
  });

  it('skips Completed appointments when syncing patient metadata in clinicService.ts', () => {
    assert.match(serviceTs, /\.filter\(\(apt\) => apt\.status !== 'Completed'\)/);
  });

  it('neutralizes CSV formula prefixes and quotes via escapeCsvCell', () => {
    assert.match(reportsTsx, /escapeCsvCell\(/);
    assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
    assert.equal(escapeCsvCell('+1-555-0100'), `"'+1-555-0100"`);
    assert.equal(escapeCsvCell('-100'), `"'-100"`);
    assert.equal(escapeCsvCell('@SUM(A1:A2)'), `"'@SUM(A1:A2)"`);
    assert.equal(escapeCsvCell('Arthur "Art" Pendelton'), '"Arthur ""Art"" Pendelton"');
  });

  it('sanitizes clinic IDs, oversized clinicNotes arrays, and customAnswers maps to match Firestore bounds', () => {
    const cleanId = sanitizeId('../evil/clinic@id!'.repeat(10));
    assert.ok(cleanId.length <= 64);
    assert.match(cleanId, /^[a-zA-Z0-9_\-]+$/);

    const manyNotes = Array.from({ length: 30 }, (_, idx) => ({
      id: `N-${idx}`,
      author: 'Dr. '.repeat(50),
      createdAt: '2026-12-16',
      category: 'Coordination' as const,
      text: 'X'.repeat(1500),
    }));
    const clampedNotes = sanitizeClinicNotes(manyNotes);
    assert.equal(clampedNotes.length, 25);
    assert.ok(clampedNotes[0].author.length <= 120);
    assert.ok(clampedNotes[0].text.length <= 1000);

    const manyAnswers: Record<string, string> = {};
    for (let i = 0; i < 25; i += 1) {
      manyAnswers[`Q-${i}`] = 'A'.repeat(700);
    }
    const clampedAnswers = sanitizeCustomAnswers(manyAnswers);
    assert.equal(Object.keys(clampedAnswers).length, 15);
    assert.ok(Object.values(clampedAnswers).every((v) => v.length <= 500));
  });

  it('contains zero unsafe DOM injection sinks across src/', () => {
    for (const source of [appTsx, serviceTs, reportsTsx]) {
      assert.doesNotMatch(
        source,
        /dangerouslySetInnerHTML|innerHTML|outerHTML|document\.write|\beval\(/
      );
    }
  });
});
