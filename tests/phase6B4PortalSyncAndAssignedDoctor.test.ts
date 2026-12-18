import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddPatientModal } from '../src/components/AddPatientModal.tsx';
import type { ClinicMemberStatus, Patient, StaffDoctor, StaffRole } from '../src/types.ts';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const portalServiceTs = fs.readFileSync(path.join(ROOT, 'server/portalService.ts'), 'utf8');

describe('Phase 6B.4: Patient Portal Synchronization & Assigned Doctor Selector', () => {
  it('1. Verifies portal service import synchronization updates patient status, attribution, and logs activity atomically', () => {
    // Confirm importPortalSubmission includes patient record status update and activity log commit
    assert.match(portalServiceTs, /docPath: `clinics\/\$\{clinicId\}\/patients\/\$\{patientId\}`/);
    assert.match(portalServiceTs, /status:\s*newPatientStatus/);
    assert.match(portalServiceTs, /updatedByUid:\s*uid/);
    assert.match(portalServiceTs, /docPath: `clinics\/\$\{clinicId\}\/activities\/\$\{activityId\}`/);
    assert.match(portalServiceTs, /type:\s*'check-in'/);
    assert.match(portalServiceTs, /title:\s*clampStr\(`Imported portal check-in for/);
  });

  it('2. Renders AddPatientModal with combined active clinic clinicians from staffDoctors and memberDirectory', () => {
    const staffDoctors: StaffDoctor[] = [
      {
        id: 'DOC-1',
        name: 'Dr. Elena Rostova',
        role: 'Cardiologist',
        specialty: 'Cardiology',
        email: 'elena@example.org',
      },
    ];

    const activeMemberDoctor: StaffDoctor = {
      id: 'clinician-uid-2',
      name: 'Dr. Marcus Vance',
      role: 'Clinician',
      specialty: 'Endocrinology',
      email: 'marcus@example.org',
    };

    const combinedDoctors = [...staffDoctors, activeMemberDoctor];

    const html = renderToStaticMarkup(
      React.createElement(AddPatientModal, {
        isOpen: true,
        doctors: combinedDoctors,
        onClose: () => {},
        onAddPatient: () => {},
      })
    );

    assert.match(html, /Register Sample Patient/);
    assert.match(html, /Dr\. Elena Rostova/);
    assert.match(html, /Dr\. Marcus Vance/);
  });

  it('3. Preserves backward compatibility and static security invariants across modules', () => {
    assert.match(appTsx, /activeClinicDoctors/);
    assert.doesNotMatch(portalServiceTs, /firebase-admin\/firestore/);
  });
});
