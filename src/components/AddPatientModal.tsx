import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { CareCategory, FollowUpStatus, Patient, StaffDoctor } from '../types';
import { TODAY_ISO } from '../data/mockData';
import {
  PATIENT_EMAIL_MAX_LEN,
  PATIENT_NAME_MAX_LEN,
  PATIENT_PHONE_MAX_LEN,
  resolveAssignedDoctorForForm,
  validatePatientFormInput,
} from '../utils/patientHelpers';

interface AddPatientModalProps {
  isOpen: boolean;
  editingPatient?: Patient | null;
  onClose: () => void;
  doctors: StaffDoctor[];
  onAddPatient: (patient: Omit<Patient, 'id' | 'clinicNotes'>) => void;
  onUpdatePatient?: (patient: Patient) => void;
}

export const AddPatientModal: React.FC<AddPatientModalProps> = ({
  isOpen,
  editingPatient,
  onClose,
  doctors,
  onAddPatient,
  onUpdatePatient,
}) => {
  const [name, setName] = useState('');
  const [age, setAge] = useState('45');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [careCategory, setCareCategory] = useState<CareCategory>('Type 2 Diabetes Care');
  const [doctorId, setDoctorId] = useState(doctors[0]?.id ?? '');
  const [lastAppointment, setLastAppointment] = useState(TODAY_ISO);
  const [nextFollowUp, setNextFollowUp] = useState('2026-12-29');
  const [statusOverride, setStatusOverride] = useState<FollowUpStatus>('Upcoming');
  const [preferredChannel, setPreferredChannel] = useState<'Phone' | 'Portal' | 'SMS Reminder'>(
    'Phone'
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;
    setErrors({});
    if (editingPatient) {
      setName(editingPatient.name);
      setAge(String(editingPatient.age));
      setPhone(editingPatient.phone);
      setEmail(editingPatient.email);
      setCareCategory(editingPatient.careCategory);
      setDoctorId(editingPatient.assignedDoctorId || doctors[0]?.id || '');
      setLastAppointment(editingPatient.lastAppointment);
      setNextFollowUp(editingPatient.nextFollowUp ?? '');
      setStatusOverride(editingPatient.status);
      setPreferredChannel(editingPatient.preferredChannel);
    } else {
      setName('');
      setAge('45');
      setPhone('');
      setEmail('');
      setCareCategory('Type 2 Diabetes Care');
      setDoctorId(doctors[0]?.id ?? '');
      setLastAppointment(TODAY_ISO);
      setNextFollowUp('2026-12-29');
      setStatusOverride('Upcoming');
      setPreferredChannel('Phone');
    }
  }, [isOpen, editingPatient, doctors]);

  if (!isOpen) return null;

  const doctorOptions: StaffDoctor[] =
    editingPatient &&
    editingPatient.assignedDoctorId &&
    editingPatient.assignedDoctorName &&
    !doctors.some((d) => d.id === editingPatient.assignedDoctorId)
      ? [
          {
            id: editingPatient.assignedDoctorId,
            name: editingPatient.assignedDoctorName,
            role: 'Assigned Clinician',
            specialty: '',
            email: '',
          },
          ...doctors,
        ]
      : doctors;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nextErrors = validatePatientFormInput({
      name,
      age,
      phone,
      email,
      doctorId,
      lastAppointment,
      nextFollowUp,
      doctors,
      editingPatient,
    });
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const assignedDoc = resolveAssignedDoctorForForm({
      doctorId,
      doctors,
      editingPatient,
    });
    if (!assignedDoc) {
      setErrors({
        doctorId:
          'No clinic doctors are configured. Add a clinician in Settings before saving a patient.',
      });
      return;
    }

    const trimmedName = name.trim();
    const parsedAge = parseInt(age, 10);
    const resolvedEmail = email.trim();

    if (editingPatient && onUpdatePatient) {
      onUpdatePatient({
        ...editingPatient,
        name: trimmedName,
        age: parsedAge,
        phone: phone.trim(),
        email: resolvedEmail,
        careCategory,
        assignedDoctorId: assignedDoc.id,
        assignedDoctorName: assignedDoc.name,
        lastAppointment: lastAppointment.trim(),
        nextFollowUp: nextFollowUp.trim() || null,
        status: statusOverride,
        preferredChannel,
      });
      onClose();
      return;
    }

    const cleanNextFollowUp = nextFollowUp.trim() || null;
    const status: FollowUpStatus = cleanNextFollowUp
      ? cleanNextFollowUp < TODAY_ISO
        ? 'Overdue'
        : 'Upcoming'
      : 'Completed';

    onAddPatient({
      name: trimmedName,
      age: parsedAge,
      phone: phone.trim(),
      email: resolvedEmail,
      careCategory,
      assignedDoctorId: assignedDoc.id,
      assignedDoctorName: assignedDoc.name,
      lastAppointment: lastAppointment.trim(),
      nextFollowUp: cleanNextFollowUp,
      status,
      preferredChannel,
    });

    onClose();
  };

  const isEditing = Boolean(editingPatient);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-patient-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 shrink-0">
          <div>
            <h2 id="add-patient-title" className="text-base font-semibold text-slate-900">
              {isEditing
                ? `Edit Sample Patient (${editingPatient?.id})`
                : 'Register Sample Patient'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Fictional prototype record only. Do not enter real patient health data.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-4 overflow-y-auto">
          {Object.keys(errors).length > 0 && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
              Please review the highlighted fields before saving.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Fictional Patient Name <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                maxLength={PATIENT_NAME_MAX_LEN}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errors.name) setErrors((prev) => ({ ...prev, name: '' }));
                }}
                placeholder="e.g., Jordan Avery"
                className={`w-full px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.name ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.name && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.name}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Age <span className="text-rose-600">*</span>
              </label>
              <input
                type="number"
                min={1}
                max={120}
                value={age}
                onChange={(e) => {
                  setAge(e.target.value);
                  if (errors.age) setErrors((prev) => ({ ...prev, age: '' }));
                }}
                className={`w-full px-3 py-2 text-sm border rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.age ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.age && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.age}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Contact Phone (Placeholder) <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                maxLength={PATIENT_PHONE_MAX_LEN}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (errors.phone) setErrors((prev) => ({ ...prev, phone: '' }));
                }}
                placeholder="(555) 014-9900"
                className={`w-full px-3 py-2 text-sm border rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.phone ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.phone && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.phone}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email (Optional)
              </label>
              <input
                type="email"
                maxLength={PATIENT_EMAIL_MAX_LEN}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: '' }));
                }}
                placeholder="Optional contact email"
                className={`w-full px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.email ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.email && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.email}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Diabetes Care Category
              </label>
              <select
                value={careCategory}
                onChange={(e) => setCareCategory(e.target.value as CareCategory)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Type 2 Diabetes Care">Type 2 Diabetes Care</option>
                <option value="Type 1 Diabetes Care">Type 1 Diabetes Care</option>
                <option value="Gestational Care">Gestational Care</option>
                <option value="Preventive Metabolic">Preventive Metabolic</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Assigned Doctor <span className="text-rose-600">*</span>
              </label>
              <select
                value={doctorId}
                onChange={(e) => {
                  setDoctorId(e.target.value);
                  if (errors.doctorId) setErrors((prev) => ({ ...prev, doctorId: '' }));
                }}
                disabled={doctorOptions.length === 0}
                className={`w-full px-3 py-2 text-sm border rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.doctorId ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              >
                {doctorOptions.length === 0 ? (
                  <option value="">No clinicians configured</option>
                ) : (
                  doctorOptions.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name}
                    </option>
                  ))
                )}
              </select>
              {errors.doctorId && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.doctorId}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Last Appointment <span className="text-rose-600">*</span>
              </label>
              <input
                type="date"
                value={lastAppointment}
                onChange={(e) => {
                  setLastAppointment(e.target.value);
                  if (errors.lastAppointment) {
                    setErrors((prev) => ({ ...prev, lastAppointment: '' }));
                  }
                }}
                className={`w-full px-3 py-2 text-sm border rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.lastAppointment ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.lastAppointment && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.lastAppointment}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Next Follow-Up
              </label>
              <input
                type="date"
                value={nextFollowUp}
                onChange={(e) => {
                  setNextFollowUp(e.target.value);
                  if (errors.nextFollowUp) {
                    setErrors((prev) => ({ ...prev, nextFollowUp: '' }));
                  }
                }}
                className={`w-full px-3 py-2 text-sm border rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 ${
                  errors.nextFollowUp ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                }`}
              />
              {errors.nextFollowUp && (
                <p className="text-[11px] text-rose-600 mt-1">{errors.nextFollowUp}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preferred Channel
              </label>
              <select
                value={preferredChannel}
                onChange={(e) =>
                  setPreferredChannel(e.target.value as 'Phone' | 'Portal' | 'SMS Reminder')
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Phone">Phone</option>
                <option value="Portal">Portal</option>
                <option value="SMS Reminder">SMS Reminder</option>
              </select>
            </div>
          </div>

          {isEditing && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Follow-Up Status
              </label>
              <select
                value={statusOverride}
                onChange={(e) => setStatusOverride(e.target.value as FollowUpStatus)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600"
              >
                <option value="Upcoming">Upcoming</option>
                <option value="Completed">Completed</option>
                <option value="Overdue">Overdue</option>
                <option value="Contact Requested">Contact Requested</option>
                <option value="Awaiting Clinic Review">Awaiting Clinic Review</option>
              </select>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-navy-900 rounded-lg hover:bg-navy-800 transition-colors whitespace-nowrap"
            >
              {isEditing ? 'Save Patient Changes' : 'Add Sample Patient'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
