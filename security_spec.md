# MediFollow AI Security Specification (Firestore Rules)

## 1. Data Invariants
1. **Authentication & Email Verification**: Unauthenticated users and unverified email accounts have zero read/write access to any collection.
2. **PII Profile Isolation (`/users/{userId}`)**: A user profile contains email and assigned `clinicId`. Only the owner (`request.auth.uid == userId`) may read or write their own profile; listing `/users` is strictly denied.
3. **Clinic-Level Isolation (Master Gate)**: All clinic records (`patients`, `appointments`, `checkIns`, `activities`) live under `/clinics/{clinicId}/...`. Access requires an active membership document at `/clinics/{clinicId}/members/$(request.auth.uid)` with `status == 'active'` AND document `clinicId == clinicId`.
4. **Immutable Ownership & Clinic Binding**: `clinicId`, `createdByUid`, `createdAt`, and `ownerUid` cannot be changed after creation.
5. **Strict Server Timestamps & Bounded Payloads**: `createdAt` and `updatedAt` must equal `request.time`. Strings and lists have strict `.size()` upper bounds, and document IDs must match `^[a-zA-Z0-9_\-]+$`.
6. **Referential Integrity on Sub-Resources**: Appointments and check-ins must reference a `patientId` belonging to a valid patient document in the same clinic (`exists(/databases/$(database)/documents/clinics/$(clinicId)/patients/$(incoming().patientId))`) or created atomically in the same batch (`existsAfter`).
7. **Terminal State Protection**: Cancelled/Completed appointments cannot regress unless modified by an active clinic clinician/owner, and reviewed check-ins preserve `reviewedBy`/`reviewedAt`.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)
1. **Unauthenticated List**: `GET /clinics/clinic_a/patients` with `auth == null`.
2. **Cross-Clinic Read**: User assigned to `clinic_a` attempts `GET /clinics/clinic_b/patients/MF-1042`.
3. **Cross-Clinic Write**: User assigned to `clinic_a` attempts `CREATE /clinics/clinic_b/patients/MF-9999`.
4. **Clinic ID Spoofing in Payload**: Member of `clinic_a` creates `/clinics/clinic_a/patients/MF-9999` with `clinicId: "clinic_b"`.
5. **Unverified Email Spoof**: User with `email_verified: false` attempts to create a patient or clinic.
6. **Shadow Ghost Field Injection**: Creating a patient with an unexpected key `isVerified: true` or `adminOverride: true`.
7. **Self-Privilege Escalation on User Profile**: Updating `/users/{uid}` to change `clinicId` to another clinic without a corresponding active membership document.
8. **ID Poisoning**: Creating a document at `/clinics/clinic_a/patients/` with a 500-character ID or invalid characters (`../evil`).
9. **Resource Exhaustion (1MB String)**: Creating a patient with `name` of 50,000 characters or `clinicNotes` array with 100 entries.
10. **Client Timestamp Forgery**: Creating a patient with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
11. **Orphaned Appointment**: Creating an appointment under `clinic_a` referencing a non-existent `patientId: "MF-DOES-NOT-EXIST"`.
12. **Blanket User Listing**: `LIST /users` by any authenticated user to harvest clinician emails.
