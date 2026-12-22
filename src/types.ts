export type ModuleId =
  | 'dashboard'
  | 'patients'
  | 'patient-profile'
  | 'scheduler'
  | 'check-in'
  | 'patient-portal'
  | 'portal-review'
  | 'tracking'
  | 'reports'
  | 'team'
  | 'settings'
  | 'reminder-delivery'
  | 'google-calendar'
  | 'google-contacts';

export type StaffRole = 'clinician' | 'staff';

export type ClinicMemberStatus = 'active' | 'revoked';

export interface ClinicMember {
  uid: string;
  clinicId: string;
  email: string;
  displayName: string;
  role: StaffRole;
  status: ClinicMemberStatus;
  joinedAt: string;
  invitedByUid: string;
  updatedAt: string;
  invitationId?: string;
}

export type StaffInvitationStatus =
  | 'Pending'
  | 'Accepted'
  | 'Revoked'
  | 'Expired';

export interface StaffInvitation {
  id: string;
  clinicId: string;
  clinicName: string;
  invitedEmail: string;
  role: StaffRole;
  tokenHash?: string;
  status: StaffInvitationStatus;
  expiresAt: string;
  createdAtLabel: string;
  invitedByUid: string;
  invitedByName: string;
  acceptedByUid?: string;
  acceptedAtLabel?: string;
  revokedByUid?: string;
  revokedAtLabel?: string;
}

export interface StaffPublicInvite {
  tokenHash: string;
  invitationId: string;
  clinicId: string;
  clinicName: string;
  invitedEmail: string;
  role: StaffRole;
  invitedByUid: string;
  status: 'Pending' | 'Accepted' | 'Revoked';
  expiresAt: string;
}

export type FollowUpStatus =
  | 'Upcoming'
  | 'Completed'
  | 'Overdue'
  | 'Contact Requested'
  | 'Awaiting Clinic Review';

export type CareCategory =
  | 'Type 2 Diabetes Care'
  | 'Type 1 Diabetes Care'
  | 'Gestational Care'
  | 'Preventive Metabolic';

export type RepeatFrequency =
  | 'One-time'
  | 'Weekly'
  | 'Bi-weekly'
  | 'Monthly'
  | 'Quarterly';

export type ReminderStatus =
  | 'Scheduled'
  | 'Sent'
  | 'Pending'
  | 'Not Configured';

export type FollowUpType =
  | 'Routine Follow-Up'
  | 'A1C Lab Review'
  | 'Care Plan Check-In'
  | 'Annual Screening Coordination'
  | 'Staff Phone Follow-Up';

export interface ClinicianNote {
  id: string;
  author: string;
  createdAt: string;
  category: 'Coordination' | 'Scheduling' | 'Administrative';
  text: string;
}

export type FirestoreTimestampLike =
  | string
  | { seconds: number; nanoseconds: number; toDate?: () => Date };

export type PatientRecordStatus = 'active' | 'archived';

export interface Patient {
  id: string;
  clinicId?: string;
  name: string;
  age: number;
  phone: string;
  email: string;
  careCategory: CareCategory;
  assignedDoctorId: string;
  assignedDoctorName: string;
  lastAppointment: string;
  nextFollowUp: string | null;
  status: FollowUpStatus;
  preferredChannel: 'Phone' | 'Portal' | 'SMS Reminder';
  clinicNotes: ClinicianNote[];
  recordStatus?: PatientRecordStatus;
  archivedAt?: FirestoreTimestampLike | null;
  archivedByUid?: string | null;
  reminderOptIn?: boolean;
  reminderConsentAt?: FirestoreTimestampLike | null;
  reminderConsentSource?: string | null;
  reminderOptOutAt?: FirestoreTimestampLike | null;
  reminderConsentByUid?: string | null;
  createdByUid?: string;
  createdAt?: FirestoreTimestampLike;
  updatedAt?: FirestoreTimestampLike;
  updatedByUid?: string;
}

export interface Appointment {
  id: string;
  clinicId?: string;
  patientId: string;
  patientName: string;
  doctorId?: string;
  doctorName: string;
  date: string;
  time: string;
  type: FollowUpType;
  repeatFrequency: RepeatFrequency;
  status: 'Scheduled' | 'Completed' | 'Overdue' | 'Cancelled' | 'Missed' | 'Rescheduled';
  reminderStatus: ReminderStatus;
  notes: string;
  createdByUid?: string;
  createdAt?: FirestoreTimestampLike;
  updatedAt?: FirestoreTimestampLike;
  updatedByUid?: string;
  completedAt?: string;
  completedByUid?: string;
  cancelledAt?: string;
  cancelledByUid?: string;
  cancellationReason?: string;
}

export interface CheckInSubmission {
  id: string;
  patientId: string;
  patientName: string;
  submittedAt: string;
  feeling: 'Feeling well' | 'Minor concerns' | 'Needs staff check-in';
  concernsForDoctor: string;
  completedCareTasks: 'Yes, all tasks' | 'Partially completed' | 'Not yet';
  contactRequested: boolean;
  preferredContactMethod: 'Phone Call' | 'Clinic Portal Message' | 'No Contact Needed';
  lastScheduledVisit: string;
  customAnswers: Record<string, string>;
  reviewStatus: 'Awaiting Clinic Review' | 'Reviewed';
  reviewedBy?: string;
  reviewedAt?: string;
  source?: 'staff-preview' | 'patient-portal';
  invitationId?: string;
  appointmentId?: string;
  appointmentDate?: string;
  doctorName?: string;
  additionalNotes?: string;
}

export type PortalInvitationStatus =
  | 'Created'
  | 'Submitted'
  | 'Expired'
  | 'Revoked';

export type PortalPublicInviteStatus = 'Created' | 'Submitted' | 'Revoked';

export type PortalFixedQuestionFieldKey =
  | 'feeling'
  | 'concernsForDoctor'
  | 'completedCareTasks'
  | 'contactRequested'
  | 'additionalNotes';

export interface PortalPublicQuestionSnapshot {
  id: string;
  prompt: string;
  fieldKey: PortalFixedQuestionFieldKey;
  required: boolean;
}

export interface PortalQuestionSnapshot {
  id: string;
  prompt: string;
  fieldKey:
    | 'feeling'
    | 'concernsForDoctor'
    | 'completedCareTasks'
    | 'contactRequested'
    | 'additionalNotes'
    | 'lastScheduledVisit'
    | 'custom';
  required: boolean;
}

export interface PortalPublicInvite {
  tokenHash: string;
  clinicId: string;
  clinicName: string;
  appointmentDate: string;
  doctorName: string;
  questionnaire: PortalPublicQuestionSnapshot[];
  status: PortalPublicInviteStatus;
  expiresAt: string;
}

export interface PortalInvitation {
  id: string;
  clinicId: string;
  clinicName: string;
  patientId: string;
  patientName: string;
  appointmentId: string;
  appointmentDate: string;
  appointmentTime: string;
  doctorName: string;
  tokenHash?: string;
  status: PortalInvitationStatus;
  expiresAt: string;
  createdAtLabel: string;
  createdByUid: string;
  createdByName: string;
  submittedAtLabel?: string;
  submissionId?: string;
  revokedAtLabel?: string;
  revokedByUid?: string;
  questionnaire: PortalQuestionSnapshot[];
}

export type PortalSubmissionImportStatus = 'pending' | 'imported' | 'dismissed';

export interface PortalSubmission {
  tokenHash: string;
  clinicId: string;
  feeling: CheckInSubmission['feeling'];
  concernsForDoctor: string;
  completedCareTasks: CheckInSubmission['completedCareTasks'];
  contactRequested: boolean;
  preferredContactMethod: CheckInSubmission['preferredContactMethod'];
  additionalNotes: string;
  importStatus: PortalSubmissionImportStatus;
  submittedAt: string;
  createdAt: string;
  importedByUid?: string;
  importedCheckInId?: string;
  importedAt?: string;
}

export interface ActivityItem {
  id: string;
  clinicId?: string;
  timestamp: string;
  type: 'appointment' | 'check-in' | 'patient' | 'contact' | 'note';
  title: string;
  detail: string;
  patientId?: string;
  createdByUid?: string;
}

export interface QuestionnaireQuestion {
  id: string;
  prompt: string;
  fieldKey:
    | 'feeling'
    | 'concernsForDoctor'
    | 'completedCareTasks'
    | 'contactRequested'
    | 'lastScheduledVisit'
    | 'additionalNotes'
    | 'custom';
  enabled: boolean;
  required: boolean;
}

export interface StaffDoctor {
  id: string;
  name: string;
  role: string;
  specialty: string;
  email: string;
}

export type ReminderLeadTime = '48h' | '24h' | 'due_today';

export interface ClinicNotificationSettings {
  upcomingReminders: boolean;
  overdueAlerts: boolean;
  contactRequestPriority: boolean;
  checkInQueueDigest: boolean;
}

export interface ClinicSettings {
  clinicName: string;
  clinicLocation: string;
  clinicPhone: string;
  timezone?: string;
  reminderLeadTimes?: ReminderLeadTime[];
  primaryDoctor: {
    id: string;
    name: string;
    role: string;
    specialty: string;
    email: string;
    avatarUrl: string;
  };
  staffDoctors: StaffDoctor[];
  notifications: ClinicNotificationSettings;
  questionnaire: QuestionnaireQuestion[];
}
