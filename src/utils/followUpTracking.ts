import { Appointment, Patient } from '../types';

export type TrackingCategory =
  | 'All'
  | 'Due Today'
  | 'Upcoming'
  | 'Overdue'
  | 'Missed'
  | 'Contact Requested'
  | 'Awaiting Clinic Review'
  | 'Completed';

export interface TrackingCategoryCounts {
  all: number;
  dueToday: number;
  upcoming: number;
  overdue: number;
  missed: number;
  contactRequested: number;
  awaitingReview: number;
  completed: number;
}

export function isAppointmentDueToday(
  appointment: Appointment,
  todayIso: string
): boolean {
  return (
    appointment.date === todayIso &&
    (appointment.status === 'Scheduled' || appointment.status === 'Overdue')
  );
}

/**
 * Identifies whether an appointment's scheduled date has passed in clinic date
 * conventions without automatically changing its status to Missed.
 */
export function hasAppointmentScheduledDatePassed(
  appointment: Appointment,
  todayIso: string
): boolean {
  return appointment.status === 'Scheduled' && appointment.date < todayIso;
}

export function isAppointmentOverdue(
  appointment: Appointment,
  todayIso: string
): boolean {
  if (
    appointment.status === 'Completed' ||
    appointment.status === 'Cancelled' ||
    appointment.status === 'Missed' ||
    appointment.status === 'Rescheduled'
  ) {
    return false;
  }
  return appointment.status === 'Overdue' || appointment.date < todayIso;
}

export function isAppointmentMissed(appointment: Appointment): boolean {
  return appointment.status === 'Missed';
}

export function isAppointmentUpcoming(
  appointment: Appointment,
  todayIso: string
): boolean {
  return appointment.status === 'Scheduled' && appointment.date > todayIso;
}

/**
 * Identifies whether a patient's nextFollowUp date has passed in clinic date
 * conventions (distinct from appointment-level Overdue or Missed markings).
 */
export function hasPatientFollowUpDatePassed(
  patient: Patient,
  todayIso: string
): boolean {
  return Boolean(
    patient.nextFollowUp &&
      patient.nextFollowUp < todayIso &&
      patient.status !== 'Completed' &&
      patient.status !== 'Contact Requested' &&
      patient.status !== 'Awaiting Clinic Review'
  );
}

export function isPatientDueToday(
  patient: Patient,
  patientAppointments: Appointment[],
  todayIso: string
): boolean {
  if (patientAppointments.some((a) => isAppointmentDueToday(a, todayIso))) {
    return true;
  }
  return Boolean(
    patient.nextFollowUp === todayIso &&
      patient.status !== 'Completed' &&
      patient.status !== 'Overdue'
  );
}

export function isPatientOverdue(
  patient: Patient,
  patientAppointments: Appointment[],
  todayIso: string
): boolean {
  if (patientAppointments.some((a) => isAppointmentOverdue(a, todayIso))) {
    return true;
  }
  if (patient.status === 'Overdue') {
    return true;
  }
  return hasPatientFollowUpDatePassed(patient, todayIso);
}

export function isPatientMissed(
  _patient: Patient,
  patientAppointments: Appointment[]
): boolean {
  return patientAppointments.some((a) => isAppointmentMissed(a));
}

export function isPatientUpcoming(
  patient: Patient,
  patientAppointments: Appointment[],
  todayIso: string
): boolean {
  if (patientAppointments.some((a) => isAppointmentUpcoming(a, todayIso))) {
    return true;
  }
  if (isPatientDueToday(patient, patientAppointments, todayIso)) {
    return false;
  }
  if (isPatientOverdue(patient, patientAppointments, todayIso)) {
    return false;
  }
  if (patient.nextFollowUp) {
    return patient.status === 'Upcoming' && patient.nextFollowUp > todayIso;
  }
  return patientAppointments.length === 0 && patient.status === 'Upcoming';
}

export function getRecentlyCompletedAppointments(
  appointments: Appointment[],
  maxItems = 5
): Appointment[] {
  return appointments
    .filter((a) => a.status === 'Completed')
    .sort((a, b) => {
      const aKey = a.completedAt ? a.completedAt.slice(0, 10) : a.date;
      const bKey = b.completedAt ? b.completedAt.slice(0, 10) : b.date;
      return bKey.localeCompare(aKey);
    })
    .slice(0, maxItems);
}

export function matchesTrackingCategory(
  category: TrackingCategory,
  patient: Patient,
  appointments: Appointment[],
  todayIso: string
): boolean {
  const patientApts = appointments.filter((a) => a.patientId === patient.id);

  switch (category) {
    case 'All':
      return true;
    case 'Due Today':
      return isPatientDueToday(patient, patientApts, todayIso);
    case 'Upcoming':
      return isPatientUpcoming(patient, patientApts, todayIso);
    case 'Overdue':
      return isPatientOverdue(patient, patientApts, todayIso);
    case 'Missed':
      return isPatientMissed(patient, patientApts);
    case 'Contact Requested':
      return patient.status === 'Contact Requested';
    case 'Awaiting Clinic Review':
      return patient.status === 'Awaiting Clinic Review';
    case 'Completed':
      return patient.status === 'Completed';
    default:
      return true;
  }
}

export function computeTrackingCategoryCounts(
  patients: Patient[],
  appointments: Appointment[],
  todayIso: string
): TrackingCategoryCounts {
  let dueToday = 0;
  let upcoming = 0;
  let overdue = 0;
  let missed = 0;
  let contactRequested = 0;
  let awaitingReview = 0;
  let completed = 0;

  for (const patient of patients) {
    const patientApts = appointments.filter((a) => a.patientId === patient.id);
    if (isPatientDueToday(patient, patientApts, todayIso)) dueToday += 1;
    if (isPatientUpcoming(patient, patientApts, todayIso)) upcoming += 1;
    if (isPatientOverdue(patient, patientApts, todayIso)) overdue += 1;
    if (isPatientMissed(patient, patientApts)) missed += 1;
    if (patient.status === 'Contact Requested') contactRequested += 1;
    if (patient.status === 'Awaiting Clinic Review') awaitingReview += 1;
    if (patient.status === 'Completed') completed += 1;
  }

  return {
    all: patients.length,
    dueToday,
    upcoming,
    overdue,
    missed,
    contactRequested,
    awaitingReview,
    completed,
  };
}
