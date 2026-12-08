// [Layer: Shared]
// radarPointerCategories.ts -- Deterministic 17-category tactical radar pointer registry (10 non-medic + 7 medic-allowed),
// high-contrast vector SVG beacon/vehicle icon helpers, medic vs non-medic role permission filters,
// localStorage settings sync, and 5-minute verification countdown helpers.
// Universal lambda expressions (=>). 100% pure vector SVG / Lucide icons (zero emojis, zero 'any').

import {
  Truck,
  Bike,
  CarFront,
  Flame,
  KeyRound,
  ShieldCheck,
  ShieldAlert,
  AlertOctagon,
  Crosshair,
  Biohazard,
  HeartHandshake,
  BriefcaseMedical,
  Ambulance,
  HeartPulse,
  Stethoscope,
  Skull,
  ShieldPlus,
  User,
  LucideIcon
} from 'lucide-react';
import iconVehicle4wPlus from '@/images assets/VEHICLE_4W_PLUS.png';
import iconMotorAccident from '@/images assets/MOTOR_ACCIDENT.png';
import iconMultiVehicleAccident from '@/images assets/MULTI_VEHICLE_ACCIDENT.png';
import iconRoadRage from '@/images assets/ROAD_RAGE.png';
import iconCarnappingMotornapping from '@/images assets/CARNAPPING_MOTORNAPPING.png';
import iconRoadCheckpoints from '@/images assets/ROAD_CHECKPOINTS.png';
import iconSuicide from '@/images assets/SUICIDE.png';
import iconHomicide from '@/images assets/HOMICIDE.png';
import iconGenocide from '@/images assets/GENOCIDE.png';
import iconMinorInjuries from '@/images assets/MINOR_INJURIES.png';
import iconFirstAiding from '@/images assets/FIRST_AIDING.png';
import iconHospitalEmergency from '@/images assets/HOSPITAL_EMERGENCY.png';
import iconCriticalConditions from '@/images assets/CRITICAL_CONDITIONS.png';
import iconUnderMedicalCare from '@/images assets/UNDER_MEDICAL_CARE.png';
import iconDeadBody from '@/images assets/DEAD_BODY.png';
import iconOnSafeHealing from '@/images assets/ON_SAFE_HEALING.png';
import iconStructuralFire from '@/images assets/STRUCTURAL_FIRE.png';

export type RadarPointerIconKey = 'car-crash' | 'fire' | 'medical' | 'crime' | 'non-incident';

export type ResponderAgencyToken = 'RHU' | 'FIRE' | 'PNP';

export type CanonicalSeverity = 'Critical' | 'High' | 'Medium' | 'Low';

export const AGENCY_BRAND_COLORS: Record<'RHU' | 'FIRE' | 'PNP' | 'LDRRMO', string> = {
  RHU: '#0284C7',
  FIRE: '#EA580C',
  PNP: '#1D4ED8',
  LDRRMO: '#670626'
};

export const WORKING_PROGRESS_COLOR = '#D97706';

export const normalizeIncidentSeverity = (raw?: string | null): CanonicalSeverity => {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'critical' || s === 'crit') return 'Critical';
  if (s === 'high' || s === 'severe') return 'High';
  if (s === 'medium' || s === 'moderate' || s === 'med') return 'Medium';
  if (s === 'low' || s === 'routine') return 'Low';
  return 'Medium';
};

export const resolveSeverityColorHex = (severity?: string | null): string => {
  const canonical = normalizeIncidentSeverity(severity);
  if (canonical === 'Critical') return '#DC2626';
  if (canonical === 'High') return '#EA580C';
  if (canonical === 'Medium') return '#F59E0B';
  return '#10B981';
};

export const resolveSeverityBadgeClasses = (severity?: string | null): string => {
  const canonical = normalizeIncidentSeverity(severity);
  if (canonical === 'Critical') {
    return 'bg-rose-100 text-[#670626] border border-[#670626]/35';
  }
  if (canonical === 'High') {
    return 'bg-orange-100 text-orange-900 border border-orange-700/35';
  }
  if (canonical === 'Medium') {
    return 'bg-amber-100 text-amber-900 border border-amber-700/35';
  }
  return 'bg-emerald-100 text-emerald-900 border border-emerald-700/35';
};

export type RadarPointerCategoryCode =
  | 'VEHICLE_4W_PLUS'
  | 'MOTOR_ACCIDENT'
  | 'MULTI_VEHICLE_ACCIDENT'
  | 'ROAD_RAGE'
  | 'STRUCTURAL_FIRE'
  | 'CARNAPPING_MOTORNAPPING'
  | 'ROAD_CHECKPOINTS'
  | 'SUICIDE'
  | 'HOMICIDE'
  | 'GENOCIDE'
  | 'MINOR_INJURIES'
  | 'FIRST_AIDING'
  | 'HOSPITAL_EMERGENCY'
  | 'CRITICAL_CONDITIONS'
  | 'UNDER_MEDICAL_CARE'
  | 'DEAD_BODY'
  | 'ON_SAFE_HEALING'
  | 'NON_INCIDENT';

export interface RadarPointerCategoryMeta {
  index: number;
  code: RadarPointerCategoryCode;
  label: string;
  shortLabel: string;
  isMedicAllowed: boolean;
  icon: LucideIcon;
  iconName: string;
  color: string;
  respondedColor: string;
  severityLevel: CanonicalSeverity;
  agency: string;
  description: string;
  svgPathMarkup: string;
  iconImageUrl?: string;
}

export interface MedicPointerSettings {
  paleNonMedicEnabled: boolean;
  hideNonMedicOnSort: boolean;
}

export interface TacticalBeaconVisual {
  bgColor: string;
  ringColor: string;
  svgMarkup: string;
  ariaLabel: string;
  kindLabel: string;
  iconImageUrl?: string;
}

export interface ResponderBadgeVisual {
  bgColor: string;
  accentColor: string;
  svgMarkup: string;
  ariaLabel: string;
  agencyLabel: string;
  isAvailable: boolean;
}

export const MEDIC_POINTER_SETTINGS_STORAGE_KEY = 'resqtrack_medic_pointer_settings';
export const RESPONDED_GREEN_COLOR = '#10B981';
export const TWO_MINUTE_CLOSE_SECONDS = 120; // 2 minutes (02:00 -> 00:00)
export const DEFAULT_VERIFICATION_CLOSE_SECONDS = 300; // 5 minutes (05:00 -> 00:00)

// Crisp high-contrast vector SVG silhouettes (24x24 viewBox)
export const SVG_CAR_CRASH =
  '<path d="M2 16v-3l2-3h4l2 2"/><path d="M22 16v-3l-2-3h-4l-2 2"/><circle cx="5.5" cy="17.5" r="1.5"/><circle cx="18.5" cy="17.5" r="1.5"/><path d="M12 3v4"/><path d="m9 5 3 3 3-3"/><path d="M3 16h6"/><path d="M15 16h6"/>';

export const SVG_BURNING_HOUSE =
  '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 10v10h14V10"/><path d="M12 19a3 3 0 0 0 3-3c0-1.5-1.2-2.6-2-3.7-.6 1-1.3 1.4-1.6 1.7-.4-.8-.6-1.5-.4-2.5C9.7 12.7 9 14.3 9 16a3 3 0 0 0 3 3z" fill="currentColor" stroke="none"/>';

export const SVG_WEAPON_DANGER =
  '<circle cx="12" cy="12" r="8"/><path d="M12 2v4"/><path d="M12 18v4"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="m8.5 15.5 7-7"/><path d="m13 8 3 3"/>';

export const SVG_MEDICAL_TRAUMA =
  '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M12 8v5"/><path d="M9.5 10.5h5"/>';

export const SVG_FIRETRUCK =
  '<path d="M2 16V9a2 2 0 0 1 2-2h9v9"/><path d="M13 10h5l3 3.5V16h-2"/><path d="M4 7h7"/><path d="M4 4h7"/><path d="M5.5 4v3"/><path d="M9.5 4v3"/><circle cx="6.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/><path d="M8.5 16h7"/>';

export const SVG_AMBULANCE =
  '<path d="M10 10H6"/><path d="M8 8v4"/><path d="M19 17h2c.6 0 1-.4 1-1v-4a2 2 0 0 0-2-2h-3l-2.4-3.6A2 2 0 0 0 13 6H5a2 2 0 0 0-2 2v8c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>';

export const SVG_POLICE_CRUISER =
  '<path d="M10 5h4"/><path d="M3 13l2-4.5A2 2 0 0 1 6.8 7h10.4a2 2 0 0 1 1.8 1.5L21 13"/><rect x="2" y="13" width="20" height="4" rx="1"/><circle cx="6.5" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/><path d="M10 13v2h4v-2"/>';

export const SVG_COMMAND_UNIT =
  '<path d="M12 2 4 5v6c0 5 3.5 9.2 8 10.8 4.5-1.6 8-5.8 8-10.8V5l-8-3z"/><circle cx="12" cy="11" r="2.5"/><path d="M12 6.5v2"/><path d="M12 13.5v2"/><path d="M7.5 11h2"/><path d="M14.5 11h2"/>';

export const SVG_NON_INCIDENT =
  '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/>';

export const NON_INCIDENT_POINTER_META: RadarPointerCategoryMeta = {
  index: 0,
  code: 'NON_INCIDENT',
  label: 'Non-Incident / Normal Scene',
  shortLabel: 'Non-Incident',
  isMedicAllowed: false,
  icon: User,
  iconName: 'User',
  color: '#64748B',
  respondedColor: RESPONDED_GREEN_COLOR,
  severityLevel: 'Low',
  agency: 'LDRRMO',
  description: 'Normal human face, selfie, or non-emergency scene flagged as non-incident.',
  svgPathMarkup: SVG_NON_INCIDENT,
  iconImageUrl: undefined
};

export const NON_INCIDENT_META: RadarPointerCategoryMeta = NON_INCIDENT_POINTER_META;

export const RADAR_POINTER_CATEGORIES: RadarPointerCategoryMeta[] = [
  // ============================================================================
  // 1-9 & 17: VIEW-ONLY NON-MEDIC CATEGORIES (10 total, isMedicAllowed: false)
  // ============================================================================
  {
    index: 1,
    code: 'VEHICLE_4W_PLUS',
    label: 'Vehicle 4 Wheel or More Wheels Accident',
    shortLabel: '4W+ Vehicle Accident',
    isMedicAllowed: false,
    icon: Truck,
    iconName: 'Truck',
    color: '#D97706',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'High',
    agency: 'PNP / BFP',
    description: 'Heavy sedan, SUV, truck, or multi-axle commercial vehicle collision.',
    svgPathMarkup: SVG_CAR_CRASH,
    iconImageUrl: iconVehicle4wPlus
  },
  {
    index: 2,
    code: 'MOTOR_ACCIDENT',
    label: 'Motor Accident',
    shortLabel: 'Motor Accident',
    isMedicAllowed: false,
    icon: Bike,
    iconName: 'Bike',
    color: '#D97706',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Medium',
    agency: 'PNP / Traffic',
    description: 'Two-wheel motorcycle or scooter road collision or slide.',
    svgPathMarkup: '<circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/>',
    iconImageUrl: iconMotorAccident
  },
  {
    index: 3,
    code: 'MULTI_VEHICLE_ACCIDENT',
    label: 'Vehicular Accidents Involve Many Vehicle Like Motor and 4 Wheels',
    shortLabel: 'Multi-Vehicle Pileup',
    isMedicAllowed: false,
    icon: CarFront,
    iconName: 'CarFront',
    color: '#DC2626',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'LDRRMO / PNP / BFP',
    description: 'Multi-vehicle collision involving motorcycles and 4-wheel vehicles.',
    svgPathMarkup: SVG_CAR_CRASH,
    iconImageUrl: iconMultiVehicleAccident
  },
  {
    index: 4,
    code: 'ROAD_RAGE',
    label: 'Road Rage',
    shortLabel: 'Road Rage',
    isMedicAllowed: false,
    icon: ShieldAlert,
    iconName: 'ShieldAlert',
    color: '#991B1B',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'High',
    agency: 'PNP Patrol',
    description: 'Hostile altercation between motorists requiring police intervention.',
    svgPathMarkup: SVG_WEAPON_DANGER,
    iconImageUrl: iconRoadRage
  },
  {
    index: 5,
    code: 'CARNAPPING_MOTORNAPPING',
    label: 'Carnapping and Motornapping',
    shortLabel: 'Carnapping / Motornapping',
    isMedicAllowed: false,
    icon: KeyRound,
    iconName: 'KeyRound',
    color: '#7C3AED',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'High',
    agency: 'PNP HPG',
    description: 'Unlawful taking of a motor vehicle or motorcycle reported on radar.',
    svgPathMarkup: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
    iconImageUrl: iconCarnappingMotornapping
  },
  {
    index: 6,
    code: 'ROAD_CHECKPOINTS',
    label: 'Road Checkpoints',
    shortLabel: 'Road Checkpoint',
    isMedicAllowed: false,
    icon: ShieldCheck,
    iconName: 'ShieldCheck',
    color: '#1D4ED8',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Low',
    agency: 'PNP / AFP',
    description: 'Authorized tactical security checkpoint and highway inspection post.',
    svgPathMarkup: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    iconImageUrl: iconRoadCheckpoints
  },
  {
    index: 7,
    code: 'SUICIDE',
    label: 'Suicide',
    shortLabel: 'Suicide Alert',
    isMedicAllowed: false,
    icon: AlertOctagon,
    iconName: 'AlertOctagon',
    color: '#991B1B',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'PNP / Crisis Unit',
    description: 'High-priority self-harm crisis incident requiring immediate containment.',
    svgPathMarkup: '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    iconImageUrl: iconSuicide
  },
  {
    index: 8,
    code: 'HOMICIDE',
    label: 'Homicide',
    shortLabel: 'Homicide / Armed Threat',
    isMedicAllowed: false,
    icon: Crosshair,
    iconName: 'Crosshair',
    color: '#991B1B',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'PNP SOCO',
    description: 'Armed threat or violent crime scene under police forensic perimeter lock.',
    svgPathMarkup: SVG_WEAPON_DANGER,
    iconImageUrl: iconHomicide
  },
  {
    index: 9,
    code: 'GENOCIDE',
    label: 'Genocide',
    shortLabel: 'Mass Casualty / Armed Threat',
    isMedicAllowed: false,
    icon: Biohazard,
    iconName: 'Biohazard',
    color: '#991B1B',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'PNP / AFP / LDRRMO',
    description: 'Extreme mass-atrocity security threat requiring armed command lockdown.',
    svgPathMarkup: SVG_WEAPON_DANGER,
    iconImageUrl: iconGenocide
  },

  // ============================================================================
  // 10-16: MEDIC-ALLOWED CATEGORIES (7 total, isMedicAllowed: true)
  // ============================================================================
  {
    index: 10,
    code: 'MINOR_INJURIES',
    label: 'Minor Injuries',
    shortLabel: 'Minor Injuries',
    isMedicAllowed: true,
    icon: HeartHandshake,
    iconName: 'HeartHandshake',
    color: '#0284C7',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Low',
    agency: 'RHU MEDIC',
    description: 'Superficial abrasions, mild sprains, or non-life-threatening trauma.',
    svgPathMarkup: SVG_MEDICAL_TRAUMA,
    iconImageUrl: iconMinorInjuries
  },
  {
    index: 11,
    code: 'FIRST_AIDING',
    label: 'First Aiding',
    shortLabel: 'First Aiding',
    isMedicAllowed: true,
    icon: BriefcaseMedical,
    iconName: 'BriefcaseMedical',
    color: '#0891B2',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Medium',
    agency: 'RHU MEDIC',
    description: 'Active field wound dressing, splinting, and primary trauma stabilization.',
    svgPathMarkup: '<path d="M12 11v4"/><path d="M14 13h-4"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M18 6v14"/><path d="M6 6v14"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
    iconImageUrl: iconFirstAiding
  },
  {
    index: 12,
    code: 'HOSPITAL_EMERGENCY',
    label: 'Hospital Emergency',
    shortLabel: 'Hospital Emergency',
    isMedicAllowed: true,
    icon: Ambulance,
    iconName: 'Ambulance',
    color: '#EA580C',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'High',
    agency: 'RHU MEDIC',
    description: 'Urgent ambulance extraction and rapid hospital emergency room transport.',
    svgPathMarkup: SVG_AMBULANCE,
    iconImageUrl: iconHospitalEmergency
  },
  {
    index: 13,
    code: 'CRITICAL_CONDITIONS',
    label: 'Critical Conditions',
    shortLabel: 'Critical Conditions',
    isMedicAllowed: true,
    icon: HeartPulse,
    iconName: 'HeartPulse',
    color: '#DC2626',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'RHU MEDIC',
    description: 'Life-threatening cardiac, respiratory, or severe hemorrhagic trauma.',
    svgPathMarkup: SVG_MEDICAL_TRAUMA,
    iconImageUrl: iconCriticalConditions
  },
  {
    index: 14,
    code: 'UNDER_MEDICAL_CARE',
    label: 'Under Medical Care',
    shortLabel: 'Under Medical Care',
    isMedicAllowed: true,
    icon: Stethoscope,
    iconName: 'Stethoscope',
    color: '#0284C7',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Medium',
    agency: 'RHU MEDIC',
    description: 'Patient actively receiving paramedic monitoring and IV stabilization.',
    svgPathMarkup: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>',
    iconImageUrl: iconUnderMedicalCare
  },
  {
    index: 15,
    code: 'DEAD_BODY',
    label: 'Dead Body',
    shortLabel: 'Dead Body / Pronouncement',
    isMedicAllowed: true,
    icon: Skull,
    iconName: 'Skull',
    color: '#670626',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'RHU MEDIC / PNP',
    description: 'Deceased casualty requiring clinical pronouncement and forensic turnover.',
    svgPathMarkup: '<circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><path d="M8 20v2h8v-2"/><path d="m12.5 17-.5-1-.5 1h1z"/><path d="M16 20a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20"/>',
    iconImageUrl: iconDeadBody
  },
  {
    index: 16,
    code: 'ON_SAFE_HEALING',
    label: 'On Safe Healing',
    shortLabel: 'On Safe Healing',
    isMedicAllowed: true,
    icon: ShieldPlus,
    iconName: 'ShieldPlus',
    color: '#10B981',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Low',
    agency: 'RHU MEDIC',
    description: 'Patient stabilized and cleared in safe recovery condition.',
    svgPathMarkup: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M9 12h6"/><path d="M12 9v6"/>',
    iconImageUrl: iconOnSafeHealing
  },
  // ============================================================================
  // 17: NON-MEDIC FIRE CATEGORY (10th non-medic category, isMedicAllowed: false)
  // ============================================================================
  {
    index: 17,
    code: 'STRUCTURAL_FIRE',
    label: 'Structural Fire / Blaze',
    shortLabel: 'Structural Fire',
    isMedicAllowed: false,
    icon: Flame,
    iconName: 'Flame',
    color: '#EA580C',
    respondedColor: RESPONDED_GREEN_COLOR,
    severityLevel: 'Critical',
    agency: 'BFP Fire',
    description: 'Active structural blaze, residential fire, or hazardous combustion incident.',
    svgPathMarkup: SVG_BURNING_HOUSE,
    iconImageUrl: iconStructuralFire
  }
];

export const NON_MEDIC_POINTER_CATEGORIES: RadarPointerCategoryMeta[] = RADAR_POINTER_CATEGORIES.filter(
  (c) => !c.isMedicAllowed
);

export const MEDIC_ALLOWED_POINTER_CATEGORIES: RadarPointerCategoryMeta[] = RADAR_POINTER_CATEGORIES.filter(
  (c) => c.isMedicAllowed
);

const findPointerCategory = (code: RadarPointerCategoryCode): RadarPointerCategoryMeta =>
  RADAR_POINTER_CATEGORIES.find((c) => c.code === code) || RADAR_POINTER_CATEGORIES[12];

const hasNonIncidentCue = (rawText: string): boolean => {
  const lower = rawText.toLowerCase();
  return (
    lower.includes('nonincident') ||
    lower.includes('non-incident') ||
    lower.includes('non incident') ||
    lower.includes('non_incident') ||
    lower.includes('non-accident') ||
    lower.includes('non accident') ||
    lower.includes('normal human face') ||
    lower.includes('human face') ||
    lower.includes('selfie') ||
    lower.includes('portrait') ||
    lower.includes('ai_non_incident_flagged')
  );
};

const isNonIncidentInput = (input: {
  category?: string | null;
  detectedCategory?: string | null;
  pointerCategory?: string | null;
  type?: string | null;
  title?: string | null;
  description?: string | null;
  pointerIconType?: string | null;
  aiVerificationStatus?: string | null;
}): boolean => {
  const iconHint = (input.pointerIconType || '').trim().toLowerCase();
  if (iconHint === 'non-incident' || iconHint === 'nonincident') return true;
  const aiStatus = (input.aiVerificationStatus || '').trim().toLowerCase();
  if (aiStatus === 'ai_non_incident_flagged' || hasNonIncidentCue(aiStatus)) return true;
  const combined = `${input.detectedCategory || ''} ${input.pointerCategory || ''} ${input.category || ''} ${
    input.type || ''
  } ${input.title || ''} ${input.description || ''}`;
  return hasNonIncidentCue(combined);
};

const hasRoadRageKeyword = (lowerText: string): boolean =>
  lowerText.includes('road rage') ||
  lowerText.includes('road_rage') ||
  lowerText.includes('altercation') ||
  lowerText.includes('confrontation');

const hasFireKeyword = (lowerText: string): boolean =>
  !/\bnon[-\s]?fire\b/.test(lowerText) &&
  !/\bno\s+fire\b/.test(lowerText) &&
  (/\bfire\b/.test(lowerText) ||
    /\bburn(?:ing|t|s)?\b/.test(lowerText) ||
    /\bflame(?:s)?\b/.test(lowerText) ||
    /\barson\b/.test(lowerText) ||
    /\bsmoke\b/.test(lowerText) ||
    /\bexplosion\b/.test(lowerText) ||
    lowerText.includes('structuralfire') ||
    lowerText.includes('structural fire'));

const hasCrimeKeyword = (lowerText: string): boolean =>
  hasRoadRageKeyword(lowerText) ||
  lowerText.includes('homicide') ||
  lowerText.includes('genocide') ||
  lowerText.includes('murder') ||
  lowerText.includes('armed') ||
  lowerText.includes('knife') ||
  lowerText.includes('pistol') ||
  /\bgun\b/.test(lowerText) ||
  lowerText.includes('weapon') ||
  lowerText.includes('violence') ||
  lowerText.includes('assault') ||
  lowerText.includes('shooting') ||
  lowerText.includes('firearm') ||
  /\bcrime\b/.test(lowerText) ||
  lowerText.includes('crimeorsecurity') ||
  lowerText.includes('security') ||
  lowerText.includes('carnap') ||
  lowerText.includes('motornap') ||
  lowerText.includes('checkpoint') ||
  lowerText.includes('suicide') ||
  lowerText.includes('robbery') ||
  lowerText.includes('theft') ||
  lowerText.includes('blotter') ||
  lowerText.includes('disturbance') ||
  /\bpolice\b/.test(lowerText) ||
  /\bpnp\b/.test(lowerText);

const hasVehicularKeyword = (lowerText: string): boolean => {
  if (hasNonIncidentCue(lowerText)) return false;
  return (
    lowerText.includes('vehicle') ||
    lowerText.includes('vehicular') ||
    /\bcar\b/.test(lowerText) ||
    /\bcars\b/.test(lowerText) ||
    /\bcrash(?:es|ed|ing)?\b/.test(lowerText) ||
    lowerText.includes('collision') ||
    lowerText.includes('pileup') ||
    /\btraffic\b/.test(lowerText) ||
    /\bmotor(?:cycle|bike)?\b/.test(lowerText) ||
    /\bscooter\b/.test(lowerText) ||
    /\b4w\b/.test(lowerText) ||
    lowerText.includes('4 wheel') ||
    /\btruck\b/.test(lowerText) ||
    /\bbus\b/.test(lowerText) ||
    (!lowerText.includes('non-accident') &&
      !lowerText.includes('no accident') &&
      /\baccident\b/.test(lowerText))
  );
};

const hasMedicalKeyword = (lowerText: string): boolean =>
  lowerText.includes('medicalemergency') ||
  lowerText.includes('medical emergency') ||
  lowerText.includes('minor injur') ||
  lowerText.includes('abrasion') ||
  lowerText.includes('sprain') ||
  lowerText.includes('first aid') ||
  lowerText.includes('bandag') ||
  lowerText.includes('splint') ||
  lowerText.includes('hospital emergency') ||
  lowerText.includes('ambulance') ||
  lowerText.includes('under medical care') ||
  lowerText.includes('under_medical_care') ||
  lowerText.includes('triage') ||
  lowerText.includes('dead body') ||
  lowerText.includes('dead_body') ||
  lowerText.includes('deceased') ||
  lowerText.includes('fatality') ||
  lowerText.includes('cadaver') ||
  lowerText.includes('safe healing') ||
  lowerText.includes('on_safe_healing') ||
  lowerText.includes('critical condition') ||
  lowerText.includes('critical_conditions') ||
  lowerText.includes('cardiac') ||
  lowerText.includes('trauma') ||
  lowerText.includes('medical');

const isCrimePointerMeta = (meta: RadarPointerCategoryMeta): boolean =>
  meta.code === 'ROAD_RAGE' ||
  meta.code === 'CARNAPPING_MOTORNAPPING' ||
  meta.code === 'ROAD_CHECKPOINTS' ||
  meta.code === 'SUICIDE' ||
  meta.code === 'HOMICIDE' ||
  meta.code === 'GENOCIDE';

const isVehicularPointerMeta = (meta: RadarPointerCategoryMeta): boolean =>
  meta.code === 'VEHICLE_4W_PLUS' ||
  meta.code === 'MOTOR_ACCIDENT' ||
  meta.code === 'MULTI_VEHICLE_ACCIDENT';

export const getPointerCategoryByCode = (code?: string | null): RadarPointerCategoryMeta | undefined => {
  if (!code) return undefined;
  const normalized = code.trim().toUpperCase();
  const compact = normalized.replace(/[\s_-]+/g, '');
  if (compact === 'NONINCIDENT' || compact === 'NORMALHUMANFACE') {
    return NON_INCIDENT_POINTER_META;
  }
  return RADAR_POINTER_CATEGORIES.find(
    (c) =>
      c.code === normalized ||
      c.label.toUpperCase() === normalized ||
      c.shortLabel.toUpperCase() === normalized ||
      c.code.replace(/_/g, '') === compact
  );
};

const matchMedicCategoryText = (text: string): RadarPointerCategoryMeta => {
  if (text.includes('minor injur') || text.includes('abrasion') || text.includes('sprain')) {
    return findPointerCategory('MINOR_INJURIES');
  }
  if (text.includes('first aid') || text.includes('bandag') || text.includes('splint')) {
    return findPointerCategory('FIRST_AIDING');
  }
  if (text.includes('hospital emergency') || text.includes('ambulance') || text.includes('transport')) {
    return findPointerCategory('HOSPITAL_EMERGENCY');
  }
  if (
    text.includes('under medical care') ||
    text.includes('under_medical_care') ||
    text.includes('monitoring') ||
    text.includes('triage')
  ) {
    return findPointerCategory('UNDER_MEDICAL_CARE');
  }
  if (
    text.includes('dead body') ||
    text.includes('dead_body') ||
    text.includes('deceased') ||
    text.includes('fatality') ||
    text.includes('cadaver')
  ) {
    return findPointerCategory('DEAD_BODY');
  }
  if (
    text.includes('safe healing') ||
    text.includes('on_safe_healing') ||
    text.includes('recovered') ||
    text.includes('cleared')
  ) {
    return findPointerCategory('ON_SAFE_HEALING');
  }
  return findPointerCategory('CRITICAL_CONDITIONS');
};

export const resolvePointerCategory = (
  input?:
    | {
        category?: string;
        detectedCategory?: string | null;
        pointerCategory?: string;
        type?: string;
        title?: string;
        description?: string;
        severity?: string;
        pointerIconType?: string | null;
        aiVerificationStatus?: string | null;
        id?: string;
      }
    | string
    | null
): RadarPointerCategoryMeta => {
  if (!input) {
    return NON_INCIDENT_POINTER_META;
  }

  if (typeof input === 'string') {
    if (hasNonIncidentCue(input)) {
      return NON_INCIDENT_POINTER_META;
    }
    const direct = getPointerCategoryByCode(input);
    if (direct) return direct;
    return matchCategoryText(input);
  }

  // Non-incident / normal human face / selfie / non-accident checks ALWAYS run first
  if (isNonIncidentInput(input)) {
    return NON_INCIDENT_POINTER_META;
  }

  const iconHint = (input.pointerIconType || '').trim().toLowerCase();
  const combinedText = `${input.detectedCategory || ''} ${input.pointerCategory || ''} ${
    input.category || ''
  } ${input.type || ''} ${input.title || ''} ${input.description || ''} ${input.severity || ''}`.trim();
  const lowerCombined = combinedText.toLowerCase();

  // Explicit road rage / altercation always resolves to ROAD_RAGE (ShieldAlert / PNP Patrol) and NEVER Flame or car-crash
  if (hasRoadRageKeyword(lowerCombined)) {
    return findPointerCategory('ROAD_RAGE');
  }

  const explicitCategoryMeta =
    getPointerCategoryByCode(input.pointerCategory) ||
    getPointerCategoryByCode(input.detectedCategory) ||
    getPointerCategoryByCode(input.category) ||
    getPointerCategoryByCode(input.type);
  const directCode = explicitCategoryMeta || getPointerCategoryByCode(input.title);

  const explicitCategoryCompact = `${input.pointerCategory || ''} ${input.detectedCategory || ''} ${
    input.category || ''
  } ${input.type || ''}`
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  const isExplicitFireCategory =
    explicitCategoryMeta?.code === 'STRUCTURAL_FIRE' ||
    explicitCategoryCompact.includes('structuralfire') ||
    hasFireKeyword(lowerCombined) ||
    /\bbfp\b/.test(lowerCombined);
  const isExplicitCrimeCategory =
    Boolean(explicitCategoryMeta && isCrimePointerMeta(explicitCategoryMeta)) ||
    explicitCategoryCompact.includes('crimeorsecurity') ||
    hasCrimeKeyword(lowerCombined);
  const isExplicitMedicalCategory =
    explicitCategoryCompact.includes('medicalemergency') ||
    Boolean(explicitCategoryMeta && explicitCategoryMeta.isMedicAllowed);
  const isExplicitVehicularCategory =
    Boolean(explicitCategoryMeta && isVehicularPointerMeta(explicitCategoryMeta)) ||
    explicitCategoryCompact.includes('vehicularaccident');

  // Explicit category or title cues take precedence over stale pointerIconType (e.g. 'car-crash')
  if (isExplicitFireCategory) {
    return findPointerCategory('STRUCTURAL_FIRE');
  }

  if (isExplicitCrimeCategory) {
    if (directCode && isCrimePointerMeta(directCode)) {
      return directCode;
    }
    const matched = combinedText ? matchCategoryText(combinedText) : undefined;
    if (matched && isCrimePointerMeta(matched)) {
      return matched;
    }
    return findPointerCategory('ROAD_RAGE');
  }

  if (isExplicitMedicalCategory) {
    if (explicitCategoryMeta && explicitCategoryMeta.isMedicAllowed) {
      return explicitCategoryMeta;
    }
    if (directCode && directCode.isMedicAllowed) {
      return directCode;
    }
    if (lowerCombined) {
      return matchMedicCategoryText(lowerCombined);
    }
    return findPointerCategory('CRITICAL_CONDITIONS');
  }

  if (isExplicitVehicularCategory) {
    if (directCode && isVehicularPointerMeta(directCode)) {
      return directCode;
    }
    const matched = combinedText ? matchCategoryText(combinedText) : undefined;
    if (matched && isVehicularPointerMeta(matched)) {
      return matched;
    }
    const isMulti =
      (input.severity || '').toLowerCase() === 'critical' || /\bmulti\b/.test(lowerCombined);
    return isMulti
      ? findPointerCategory('MULTI_VEHICLE_ACCIDENT')
      : findPointerCategory('VEHICLE_4W_PLUS');
  }

  if (iconHint === 'fire') {
    return findPointerCategory('STRUCTURAL_FIRE');
  }

  if (iconHint === 'crime') {
    if (directCode && isCrimePointerMeta(directCode)) {
      return directCode;
    }
    const matched = combinedText ? matchCategoryText(combinedText) : undefined;
    if (matched && isCrimePointerMeta(matched)) {
      return matched;
    }
    return findPointerCategory('ROAD_RAGE');
  }

  if (iconHint === 'medical') {
    if (directCode && directCode.isMedicAllowed) {
      return directCode;
    }
    if (lowerCombined) {
      return matchMedicCategoryText(lowerCombined);
    }
    return findPointerCategory('CRITICAL_CONDITIONS');
  }

  if (iconHint === 'car-crash') {
    if (directCode && isVehicularPointerMeta(directCode)) {
      return directCode;
    }
    const matched = combinedText ? matchCategoryText(combinedText) : undefined;
    if (matched && isVehicularPointerMeta(matched)) {
      return matched;
    }
    const isMulti =
      (input.severity || '').toLowerCase() === 'critical' || /\bmulti\b/.test(lowerCombined);
    return isMulti
      ? findPointerCategory('MULTI_VEHICLE_ACCIDENT')
      : findPointerCategory('VEHICLE_4W_PLUS');
  }

  if (directCode) return directCode;

  if (combinedText) {
    return matchCategoryText(combinedText);
  }

  return NON_INCIDENT_POINTER_META;
};

const matchCategoryText = (rawText: string): RadarPointerCategoryMeta => {
  if (hasNonIncidentCue(rawText)) {
    return NON_INCIDENT_POINTER_META;
  }

  const text = rawText.toLowerCase();

  if (hasRoadRageKeyword(text)) {
    return findPointerCategory('ROAD_RAGE');
  }
  if (hasFireKeyword(text)) {
    return findPointerCategory('STRUCTURAL_FIRE');
  }
  if (text.includes('carnap') || text.includes('motornap') || text.includes('stolen')) {
    return findPointerCategory('CARNAPPING_MOTORNAPPING');
  }
  if (text.includes('checkpoint') || text.includes('blockade')) {
    return findPointerCategory('ROAD_CHECKPOINTS');
  }
  if (text.includes('suicide') || text.includes('self-harm')) {
    return findPointerCategory('SUICIDE');
  }
  if (text.includes('genocide') || text.includes('massacre')) {
    return findPointerCategory('GENOCIDE');
  }
  if (
    text.includes('homicide') ||
    text.includes('murder') ||
    text.includes('shooting') ||
    text.includes('armed') ||
    text.includes('knife') ||
    text.includes('pistol') ||
    /\bgun\b/.test(text) ||
    text.includes('weapon') ||
    text.includes('violence') ||
    text.includes('assault') ||
    text.includes('firearm')
  ) {
    return findPointerCategory('HOMICIDE');
  }

  // Check explicit MedicalEmergency category BEFORE generic 'car' / 'motor' text
  if (text.includes('medicalemergency') || text.includes('medical emergency')) {
    return matchMedicCategoryText(text);
  }

  // Specific vehicle subtypes BEFORE generic VEHICLE_4W_PLUS / 'vehicular'
  if (
    text.includes('many vehicle') ||
    text.includes('multi-vehicle') ||
    text.includes('multi vehicle') ||
    /\bmulti\b/.test(text) ||
    text.includes('pileup')
  ) {
    return findPointerCategory('MULTI_VEHICLE_ACCIDENT');
  }
  if (
    text.includes('motor accident') ||
    text.includes('motorcycle') ||
    text.includes('motorbike') ||
    /\bscooter\b/.test(text) ||
    /\bbike\b/.test(text) ||
    /\bmotor\b/.test(text)
  ) {
    return findPointerCategory('MOTOR_ACCIDENT');
  }
  if (
    text.includes('4 wheel') ||
    /\btruck\b/.test(text) ||
    /\b4w\b/.test(text) ||
    /\bbus\b/.test(text) ||
    text.includes('vehicular') ||
    text.includes('car accident') ||
    text.includes('car crash') ||
    text.includes('collision') ||
    text.includes('road accident') ||
    /\bcar\b/.test(text) ||
    (!text.includes('non-accident') && !text.includes('no accident') && /\baccident\b/.test(text))
  ) {
    return findPointerCategory('VEHICLE_4W_PLUS');
  }
  if (
    /\bcrime\b/.test(text) ||
    text.includes('crimeorsecurity') ||
    text.includes('security') ||
    text.includes('robbery') ||
    text.includes('theft') ||
    /\bpolice\b/.test(text) ||
    text.includes('blotter') ||
    text.includes('disturbance') ||
    /\bpnp\b/.test(text)
  ) {
    return findPointerCategory('ROAD_RAGE');
  }
  if (hasMedicalKeyword(text)) {
    return matchMedicCategoryText(text);
  }

  return NON_INCIDENT_POINTER_META;
};

export const resolveAccuratePointerIconKey = (input?: {
  category?: string | null;
  detectedCategory?: string | null;
  pointerCategory?: string | null;
  type?: string | null;
  title?: string | null;
  description?: string | null;
  pointerIconType?: string | null;
  aiVerificationStatus?: string | null;
} | null): RadarPointerIconKey => {
  if (!input || isNonIncidentInput(input)) {
    return 'non-incident';
  }

  const iconHint = (input.pointerIconType || '').trim().toLowerCase();
  const norm = `${input.detectedCategory || ''} ${input.category || ''} ${input.pointerCategory || ''} ${
    input.type || ''
  } ${input.title || ''} ${input.description || ''}`.toLowerCase();
  const catCompact = `${input.category || ''} ${input.detectedCategory || ''} ${input.pointerCategory || ''}`
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  const explicitCatMeta =
    getPointerCategoryByCode(input.pointerCategory) ||
    getPointerCategoryByCode(input.detectedCategory) ||
    getPointerCategoryByCode(input.category) ||
    getPointerCategoryByCode(input.type);

  // 1. Road rage / altercation -> always Crime (PNP), never Fire or Vehicular
  if (hasRoadRageKeyword(norm)) {
    return 'crime';
  }

  // 2. Structural Fire (explicit category/title overrides stale pointerIconType)
  if (
    explicitCatMeta?.code === 'STRUCTURAL_FIRE' ||
    catCompact.includes('structuralfire') ||
    hasFireKeyword(norm) ||
    /\bbfp\b/.test(norm)
  ) {
    return 'fire';
  }

  // 3. Crime / Security (explicit category/title overrides stale pointerIconType)
  if (
    (explicitCatMeta && isCrimePointerMeta(explicitCatMeta)) ||
    catCompact.includes('crimeorsecurity') ||
    hasCrimeKeyword(norm)
  ) {
    return 'crime';
  }

  // 4. Explicit Medical Category before generic vehicular text check
  if (
    catCompact.includes('medicalemergency') ||
    (explicitCatMeta && explicitCatMeta.isMedicAllowed)
  ) {
    return 'medical';
  }

  // 5. Vehicular / Car Crash (word-boundary safe and immune to 'non-accident'/'no accident')
  if (
    (explicitCatMeta && isVehicularPointerMeta(explicitCatMeta)) ||
    catCompact.includes('vehicularaccident') ||
    hasVehicularKeyword(norm)
  ) {
    return 'car-crash';
  }

  // 6. Explicit pointerIconType hint when not contradicted by explicit category/title
  if (
    iconHint === 'car-crash' ||
    iconHint === 'fire' ||
    iconHint === 'medical' ||
    iconHint === 'crime'
  ) {
    return iconHint;
  }

  // 7. Medical / Trauma keywords
  if (hasMedicalKeyword(norm)) {
    return 'medical';
  }

  return 'non-incident';
};

const RING_COLOR_BY_CATEGORY_CODE: Record<RadarPointerCategoryCode, string> = {
  VEHICLE_4W_PLUS: '#FCD34D',
  MOTOR_ACCIDENT: '#FCD34D',
  MULTI_VEHICLE_ACCIDENT: '#FCA5A5',
  ROAD_RAGE: '#FCA5A5',
  CARNAPPING_MOTORNAPPING: '#C4B5FD',
  ROAD_CHECKPOINTS: '#93C5FD',
  SUICIDE: '#FCA5A5',
  HOMICIDE: '#FCA5A5',
  GENOCIDE: '#FCA5A5',
  MINOR_INJURIES: '#7DD3FC',
  FIRST_AIDING: '#67E8F9',
  HOSPITAL_EMERGENCY: '#FDBA74',
  CRITICAL_CONDITIONS: '#FCA5A5',
  UNDER_MEDICAL_CARE: '#7DD3FC',
  DEAD_BODY: '#FDA4AF',
  ON_SAFE_HEALING: '#6EE7B7',
  STRUCTURAL_FIRE: '#FDBA74',
  NON_INCIDENT: '#CBD5E1'
};

// Resolves crisp vector icon, category-matched authentic color, and accessible aria-label aligned 1-to-1 with each category's PNG pin asset
export const resolveIncidentBeaconVisual = (
  input: {
    category?: string;
    detectedCategory?: string | null;
    pointerCategory?: string;
    type?: string;
    title?: string;
    description?: string;
    severity?: string;
    pointerIconType?: string | null;
    aiVerificationStatus?: string | null;
  },
  meta: RadarPointerCategoryMeta,
  isResponded: boolean
): TacticalBeaconVisual => {
  const resolveEffectiveMeta = (): RadarPointerCategoryMeta => {
    if (isNonIncidentInput(input) || meta.code === 'NON_INCIDENT') {
      return NON_INCIDENT_POINTER_META;
    }

    const hasInputSignal = Boolean(
      input.category ||
        input.detectedCategory ||
        input.pointerCategory ||
        input.type ||
        input.title ||
        input.description ||
        input.pointerIconType ||
        input.aiVerificationStatus
    );
    if (!hasInputSignal) {
      return meta;
    }

    const resolved = resolvePointerCategory(input);
    return resolved.code === 'NON_INCIDENT' ? meta : resolved;
  };

  const effectiveMeta = resolveEffectiveMeta();
  const isNonIncident = effectiveMeta.code === 'NON_INCIDENT';
  const bgColor = isNonIncident ? '#64748B' : effectiveMeta.color || '#DC2626';
  const ringColor = isNonIncident
    ? '#CBD5E1'
    : RING_COLOR_BY_CATEGORY_CODE[effectiveMeta.code] || '#FCA5A5';
  const svgMarkup = isNonIncident
    ? SVG_NON_INCIDENT
    : effectiveMeta.svgPathMarkup || SVG_MEDICAL_TRAUMA;
  const ariaLabel = isNonIncident
    ? 'Non-Incident Scene Beacon'
    : effectiveMeta.isMedicAllowed
    ? `Medical Emergency Beacon: ${effectiveMeta.label}`
    : effectiveMeta.code === 'STRUCTURAL_FIRE'
    ? 'Structure Fire Beacon'
    : `${effectiveMeta.label} Beacon`;
  const kindLabel = isNonIncident ? 'Non-Incident' : effectiveMeta.shortLabel || effectiveMeta.label;
  const iconImageUrl = isNonIncident ? undefined : effectiveMeta.iconImageUrl;

  if (isResponded) {
    return {
      bgColor: RESPONDED_GREEN_COLOR,
      ringColor: '#34D399',
      svgMarkup,
      ariaLabel: `Done incident: ${effectiveMeta.label}`,
      kindLabel: 'Mark as Done',
      iconImageUrl
    };
  }

  return {
    bgColor,
    ringColor,
    svgMarkup,
    ariaLabel,
    kindLabel,
    iconImageUrl
  };
};

const CANONICAL_AGENCY_ORDER: readonly ResponderAgencyToken[] = ['RHU', 'FIRE', 'PNP'];

const normalizeAgencyToken = (raw?: string | null): ResponderAgencyToken | null => {
  const upper = (raw || '').trim().toUpperCase();
  if (!upper) return null;
  if (upper === 'RHU' || upper === 'MEDIC' || upper === 'MEDICAL' || upper === 'EMS') return 'RHU';
  if (upper === 'FIRE' || upper === 'BFP') return 'FIRE';
  if (upper === 'PNP' || upper === 'POLICE' || upper === 'SECURITY') return 'PNP';
  return null;
};

const sortAgencyTokens = (tokens: ReadonlySet<ResponderAgencyToken>): ResponderAgencyToken[] =>
  CANONICAL_AGENCY_ORDER.filter((token) => tokens.has(token));

const addAgencyTokensFromText = (
  rawText: string,
  target: Set<ResponderAgencyToken>,
  includeCategoryCues: boolean
): void => {
  const text = rawText.trim();
  if (!text) return;
  const lower = text.toLowerCase();

  if (/\brhu\b|\bmedic(?:s|al)?\b|\bambulance\b|\bparamedic\b|\bems\b/i.test(text)) {
    target.add('RHU');
  }
  if (
    !/\bnon[-\s]?fire\b/i.test(text) &&
    !/\bno\s+fire\b/i.test(text) &&
    (/\bfire\b|\bbfp\b/i.test(text) || (includeCategoryCues && hasFireKeyword(lower)))
  ) {
    target.add('FIRE');
  }
  if (/\bpnp\b|\bpolice\b|\bpatrol\b|\bhpg\b|\bsoco\b/i.test(text)) {
    target.add('PNP');
  }

  if (includeCategoryCues) {
    if (
      /\binjur(?:y|ies|ed)\b|\bfirst\s*aid\b|\bhospital\b|\bcardiac\b|\btrauma\b|\btriage\b/i.test(
        text
      )
    ) {
      target.add('RHU');
    }
    if (hasRoadRageKeyword(lower) || hasCrimeKeyword(lower)) {
      target.add('PNP');
    }
  }
};

const TERMINAL_VISIBILITY_DISPATCH_STATUSES = new Set([
  'CANCELLED',
  'CANCELED',
  'DECLINED',
  'CLOSED'
]);

const isTerminalVisibilityDispatchStatus = (status?: string | null): boolean =>
  TERMINAL_VISIBILITY_DISPATCH_STATUSES.has((status || '').trim().toUpperCase());

const resolveAgencyTokenFromUnit = (
  agency?: string | null,
  unitCode?: string | null
): ResponderAgencyToken | null => {
  const fromAgency = normalizeAgencyToken(agency);
  if (fromAgency) return fromAgency;
  const codeUpper = (unitCode || '').trim().toUpperCase();
  if (!codeUpper || codeUpper.startsWith('LDRRMO')) return null;
  if (
    codeUpper.startsWith('RHU') ||
    codeUpper.startsWith('MED') ||
    codeUpper.startsWith('EMS') ||
    codeUpper.startsWith('AMB')
  ) {
    return 'RHU';
  }
  if (codeUpper.startsWith('FIRE') || codeUpper.startsWith('BFP')) {
    return 'FIRE';
  }
  if (
    codeUpper.startsWith('PNP') ||
    codeUpper.startsWith('POL') ||
    codeUpper.startsWith('SEC')
  ) {
    return 'PNP';
  }
  return null;
};

export interface IncidentVisibilityDispatchedUnit {
  agency?: string | null;
  unitCode?: string | null;
  dispatchStatus?: string | null;
}

export interface IncidentVisibilityInput {
  visibilityScope?: string | null;
  involvedAgencies?: readonly string[] | null;
  recommendedAgency?: string | null;
  recommendedAgencyUnit?: string | null;
  category?: string | null;
  title?: string | null;
  description?: string | null;
  severity?: string | null;
  allocatedUnitCode?: string | null;
  dispatchedUnits?: readonly IncidentVisibilityDispatchedUnit[] | null;
}

export const resolveIncidentInvolvedAgencies = (
  input: IncidentVisibilityInput
): ResponderAgencyToken[] => {
  const dispatchedTokens = new Set<ResponderAgencyToken>();
  if (input.dispatchedUnits && input.dispatchedUnits.length > 0) {
    input.dispatchedUnits.forEach((unit) => {
      if (isTerminalVisibilityDispatchStatus(unit.dispatchStatus)) return;
      const directToken = resolveAgencyTokenFromUnit(unit.agency, unit.unitCode);
      if (directToken) {
        dispatchedTokens.add(directToken);
      } else {
        addAgencyTokensFromText(
          `${unit.agency || ''} ${unit.unitCode || ''}`,
          dispatchedTokens,
          false
        );
      }
    });
  }

  const allocatedTokens = new Set<ResponderAgencyToken>();
  if (input.allocatedUnitCode) {
    const directAllocated = resolveAgencyTokenFromUnit(undefined, input.allocatedUnitCode);
    if (directAllocated) {
      allocatedTokens.add(directAllocated);
    } else {
      addAgencyTokensFromText(input.allocatedUnitCode, allocatedTokens, false);
    }
  }

  const explicitInvolvedTokens = new Set<ResponderAgencyToken>();
  if (input.involvedAgencies && input.involvedAgencies.length > 0) {
    input.involvedAgencies.forEach((raw) => {
      const normalized = normalizeAgencyToken(raw);
      if (normalized) {
        explicitInvolvedTokens.add(normalized);
      } else {
        addAgencyTokensFromText(raw, explicitInvolvedTokens, false);
      }
    });
  }

  const scopeCompact = (input.visibilityScope || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const scopeTokens = new Set<ResponderAgencyToken>();
  let hasExplicitScope = true;

  if (scopeCompact === 'unassignedoradminonly') {
    // Admin-only baseline, still merged with active dispatchedUnits / allocatedUnitCode / involvedAgencies below
  } else if (scopeCompact === 'mediconly') {
    scopeTokens.add('RHU');
  } else if (scopeCompact === 'fireonly') {
    scopeTokens.add('FIRE');
  } else if (scopeCompact === 'fireandmedic') {
    scopeTokens.add('RHU');
    scopeTokens.add('FIRE');
  } else if (scopeCompact === 'pnponly') {
    scopeTokens.add('PNP');
  } else if (scopeCompact === 'pnpandmedic') {
    scopeTokens.add('RHU');
    scopeTokens.add('PNP');
  } else if (scopeCompact === 'fireandpnp') {
    scopeTokens.add('FIRE');
    scopeTokens.add('PNP');
  } else if (scopeCompact === 'allresponders') {
    scopeTokens.add('RHU');
    scopeTokens.add('FIRE');
    scopeTokens.add('PNP');
  } else {
    hasExplicitScope = false;
  }

  if (hasExplicitScope) {
    const merged = new Set<ResponderAgencyToken>([
      ...scopeTokens,
      ...dispatchedTokens,
      ...explicitInvolvedTokens,
      ...allocatedTokens
    ]);
    return sortAgencyTokens(merged);
  }

  if (explicitInvolvedTokens.size > 0) {
    const merged = new Set<ResponderAgencyToken>([
      ...explicitInvolvedTokens,
      ...dispatchedTokens,
      ...allocatedTokens
    ]);
    return sortAgencyTokens(merged);
  }

  const tokens = new Set<ResponderAgencyToken>([
    ...dispatchedTokens,
    ...allocatedTokens
  ]);
  const agencyHint = input.recommendedAgency || input.recommendedAgencyUnit || '';
  addAgencyTokensFromText(agencyHint, tokens, false);

  if (!isNonIncidentInput({ category: input.category, title: input.title, description: input.description })) {
    addAgencyTokensFromText(
      `${input.title || ''} ${input.description || ''} ${input.category || ''}`,
      tokens,
      true
    );
  }

  if (tokens.size === 0) {
    const meta = resolvePointerCategory({
      category: input.category || undefined,
      title: input.title || undefined,
      description: input.description || undefined,
      severity: input.severity || undefined
    });
    if (meta.code !== 'NON_INCIDENT') {
      addAgencyTokensFromText(meta.agency, tokens, false);
    }
  }

  return sortAgencyTokens(tokens);
};

export const isIncidentVisibleToViewer = (
  incident: IncidentVisibilityInput & {
    id?: string;
    isOwnReport?: boolean;
    isFixture?: boolean;
  },
  roleFilter?: string | null
): boolean => {
  if (incident.isFixture) {
    return true;
  }

  const normalizedRole = (roleFilter || '').trim().toUpperCase();
  if (!normalizedRole || normalizedRole.includes('LDRRMO') || normalizedRole.includes('ADMIN')) {
    return true;
  }

  const agencies = resolveIncidentInvolvedAgencies(incident);

  if (normalizedRole.includes('CIVILIAN')) {
    return (
      Boolean(incident.isOwnReport) ||
      Boolean(incident.id && incident.id.startsWith('my-report-')) ||
      agencies.length === 3
    );
  }

  let viewerToken: ResponderAgencyToken | null = null;
  if (
    normalizedRole.includes('RHU') ||
    normalizedRole.includes('MEDIC') ||
    normalizedRole.includes('EMS')
  ) {
    viewerToken = 'RHU';
  } else if (normalizedRole.includes('FIRE') || normalizedRole.includes('BFP')) {
    viewerToken = 'FIRE';
  } else if (
    normalizedRole.includes('PNP') ||
    normalizedRole.includes('POLICE') ||
    normalizedRole.includes('SECURITY')
  ) {
    viewerToken = 'PNP';
  }

  if (!viewerToken) {
    return false;
  }

  return agencies.includes(viewerToken);
};

// Resolves agency vehicle badge for responder units (FIRE, RHU, PNP, LDRRMO)
export const resolveResponderBadgeVisual = (
  agency?: string,
  name?: string,
  status?: string
): ResponderBadgeVisual => {
  const norm = `${agency || ''} ${name || ''}`.toLowerCase();
  const normStatus = (status || '').toLowerCase();
  const isAvailable =
    normStatus === 'onduty' ||
    normStatus === 'available' ||
    normStatus === 'standby' ||
    normStatus === '';

  if (norm.includes('fire') || norm.includes('bfp')) {
    return {
      bgColor: AGENCY_BRAND_COLORS.FIRE,
      accentColor: '#FED7AA',
      svgMarkup: SVG_FIRETRUCK,
      ariaLabel: `Fire Rescue Unit ${name || ''}`.trim(),
      agencyLabel: 'FIRE',
      isAvailable
    };
  }

  if (norm.includes('pnp') || norm.includes('police') || norm.includes('patrol')) {
    return {
      bgColor: AGENCY_BRAND_COLORS.PNP,
      accentColor: '#BFDBFE',
      svgMarkup: SVG_POLICE_CRUISER,
      ariaLabel: `Police Cruiser Unit ${name || ''}`.trim(),
      agencyLabel: 'PNP',
      isAvailable
    };
  }

  if (norm.includes('ldrrmo') || norm.includes('command') || norm.includes('c2')) {
    return {
      bgColor: AGENCY_BRAND_COLORS.LDRRMO,
      accentColor: '#F7F1EA',
      svgMarkup: SVG_COMMAND_UNIT,
      ariaLabel: `LDRRMO Command Unit ${name || ''}`.trim(),
      agencyLabel: 'LDRRMO',
      isAvailable
    };
  }

  return {
    bgColor: AGENCY_BRAND_COLORS.RHU,
    accentColor: '#BAE6FD',
    svgMarkup: SVG_AMBULANCE,
    ariaLabel: `RHU Medical Unit ${name || ''}`.trim(),
    agencyLabel: 'RHU',
    isAvailable
  };
};

export const isMedicAllowedCategory = (
  categoryOrInput?:
    | {
        category?: string;
        pointerCategory?: string;
        type?: string;
        title?: string;
        description?: string;
        severity?: string;
        pointerIconType?: string | null;
        id?: string;
      }
    | string
    | null
): boolean => resolvePointerCategory(categoryOrInput).isMedicAllowed;

export const getMedicPointerSettings = (): MedicPointerSettings => {
  const fallback: MedicPointerSettings = {
    paleNonMedicEnabled: true,
    hideNonMedicOnSort: false
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(MEDIC_POINTER_SETTINGS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<MedicPointerSettings>;
    return {
      paleNonMedicEnabled:
        typeof parsed.paleNonMedicEnabled === 'boolean' ? parsed.paleNonMedicEnabled : fallback.paleNonMedicEnabled,
      hideNonMedicOnSort:
        typeof parsed.hideNonMedicOnSort === 'boolean' ? parsed.hideNonMedicOnSort : fallback.hideNonMedicOnSort
    };
  } catch {
    return fallback;
  }
};

export const saveMedicPointerSettings = (
  patch: Partial<MedicPointerSettings>
): MedicPointerSettings => {
  const current = getMedicPointerSettings();
  const next: MedicPointerSettings = {
    ...current,
    ...patch
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MEDIC_POINTER_SETTINGS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent('resqtrack:medic-pointer-settings', { detail: next }));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
};

export const getRemainingCloseSeconds = (
  verifiedAt?: string | number | null,
  totalDurationSeconds: number = DEFAULT_VERIFICATION_CLOSE_SECONDS
): number => {
  if (!verifiedAt) return totalDurationSeconds;
  const parsedMs = typeof verifiedAt === 'number' ? verifiedAt : Date.parse(verifiedAt);
  if (Number.isNaN(parsedMs)) return totalDurationSeconds;
  const elapsedSeconds = Math.floor((Date.now() - parsedMs) / 1000);
  return Math.max(0, Math.min(totalDurationSeconds, totalDurationSeconds - elapsedSeconds));
};

export const formatCountdownMmSs = (seconds: number): string => {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export const formatTwoMinCountdown = (secondsRemaining: number): string =>
  formatCountdownMmSs(Math.min(TWO_MINUTE_CLOSE_SECONDS, Math.max(0, secondsRemaining)));

export const formatDateTimeWithSecondsAmPm = (dateInput?: string | number | Date | null): string => {
  const d = dateInput ? new Date(dateInput) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;

  const year = validDate.getFullYear();
  const month = String(validDate.getMonth() + 1).padStart(2, '0');
  const day = String(validDate.getDate()).padStart(2, '0');

  let hours = validDate.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const hh = String(hours).padStart(2, '0');
  const mm = String(validDate.getMinutes()).padStart(2, '0');
  const ss = String(validDate.getSeconds()).padStart(2, '0');

  return `${year}-${month}-${day} ${hh}:${mm}:${ss} ${ampm}`;
};

export const NEW_INCIDENT_PULSE_WINDOW_MINUTES = 10;

export const parseIncidentTimestampMs = (
  dateInput?: string | number | Date | null
): number | null => {
  if (dateInput === null || dateInput === undefined || dateInput === '') {
    return null;
  }
  if (typeof dateInput === 'number') {
    return Number.isFinite(dateInput) ? dateInput : null;
  }
  if (dateInput instanceof Date) {
    const ms = dateInput.getTime();
    return Number.isNaN(ms) ? null : ms;
  }

  const trimmed = dateInput.trim();
  if (!trimmed) return null;

  const directMs = Date.parse(trimmed);
  if (!Number.isNaN(directMs)) {
    return directMs;
  }

  // Fallback for "YYYY-MM-DD HH:MM:SS AM/PM" local format
  const ampmMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i
  );
  if (ampmMatch) {
    const year = Number(ampmMatch[1]);
    const month = Number(ampmMatch[2]) - 1;
    const day = Number(ampmMatch[3]);
    let hour = Number(ampmMatch[4]);
    const minute = Number(ampmMatch[5]);
    const second = Number(ampmMatch[6] || '0');
    const meridiem = ampmMatch[7].toUpperCase();
    if (meridiem === 'PM' && hour < 12) hour += 12;
    if (meridiem === 'AM' && hour === 12) hour = 0;
    const parsed = new Date(year, month, day, hour, minute, second).getTime();
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
};

export const isRecentlyReportedIncident = (
  reportedAt?: string | number | Date | null,
  windowMinutes: number = NEW_INCIDENT_PULSE_WINDOW_MINUTES,
  nowMs: number = Date.now()
): boolean => {
  const parsedMs = parseIncidentTimestampMs(reportedAt);
  if (parsedMs === null) return false;
  const ageMs = nowMs - parsedMs;
  // Allow up to 2 minutes of client/server clock skew on freshly uploaded reports
  return ageMs >= -120000 && ageMs <= windowMinutes * 60 * 1000;
};

export interface IncidentPulseState {
  shouldPulse: boolean;
  isNewUpload: boolean;
  isRecentTimestamp: boolean;
}

export const shouldPulseIncidentBeacon = (
  params: {
    status?: string | null;
    verifiedAt?: string | number | null;
    reportedAt?: string | number | Date | null;
    isResponded?: boolean;
    isFixture?: boolean;
  },
  nowMs: number = Date.now()
): IncidentPulseState => {
  if (params.isFixture) {
    return {
      shouldPulse: false,
      isNewUpload: false,
      isRecentTimestamp: false
    };
  }

  const statusLower = (params.status || '').trim().toLowerCase();
  const isAlreadyHandled =
    Boolean(params.isResponded) ||
    statusLower === 'responded' ||
    statusLower === 'resolved' ||
    statusLower === 'closed' ||
    statusLower === 'rejected';

  if (isAlreadyHandled) {
    return {
      shouldPulse: false,
      isNewUpload: false,
      isRecentTimestamp: false
    };
  }

  const isRecentTimestamp = isRecentlyReportedIncident(
    params.reportedAt,
    NEW_INCIDENT_PULSE_WINDOW_MINUTES,
    nowMs
  );

  const isInitialOrUrgentStatus =
    !params.verifiedAt ||
    statusLower === 'reported' ||
    statusLower === 'submitted' ||
    statusLower === 'active' ||
    statusLower === 'critical';

  return {
    shouldPulse: true,
    isNewUpload: isRecentTimestamp || isInitialOrUrgentStatus,
    isRecentTimestamp
  };
};
