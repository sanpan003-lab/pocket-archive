// Vault document types: labels, scan sides, expiry-reminder defaults (days before expiry). Pure: no imports.
export const TYPES = [
  { id: 'passport', label: 'Passport', icon: '🛂', front: 'Photo page', back: null, days: [180, 30], hasExpiry: true },
  { id: 'drivers_license', label: 'Driver’s License', icon: '🪪', front: 'Front', back: 'Back', days: [60, 14], hasExpiry: true },
  { id: 'state_id', label: 'State ID', icon: '🆔', front: 'Front', back: 'Back', days: [60, 14], hasExpiry: true },
  { id: 'insurance_card', label: 'Insurance Card', icon: '🏥', front: 'Front', back: 'Back', days: [60, 14], hasExpiry: true, subtypes: ['Health', 'Dental', 'Vision', 'Auto'] },
  { id: 'ssn_card', label: 'SSN Card', icon: '🔢', front: 'Front', back: null, days: [60, 14], hasExpiry: false },
  { id: 'birth_certificate', label: 'Birth Certificate', icon: '📜', front: 'Document', back: null, days: [60, 14], hasExpiry: false },
  { id: 'vehicle_registration', label: 'Vehicle Registration', icon: '🚗', front: 'Front', back: 'Back', days: [60, 14], hasExpiry: true },
  { id: 'other', label: 'Other', icon: '📄', front: 'Front', back: 'Back', days: [60, 14], hasExpiry: true },
];
export const typeOf = id => TYPES.find(t => t.id === id) || TYPES[TYPES.length - 1];

/** •••• 1234 — never the whole number until "Show" */
export const maskNumber = n => {
  const s = String(n || '').replace(/\s+/g, '');
  return s ? `•••• ${s.slice(-4)}` : '';
};

export const defaultTitle = (type, personName, subtype) => `${subtype ? `${subtype} ` : ''}${typeOf(type).label}${personName ? ` — ${personName}` : ''}`;
