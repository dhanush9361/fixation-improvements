import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { Observable, catchError, finalize, map, of, switchMap } from 'rxjs';
import { AuthService } from '../../services/auth';
import { TokenStorageService } from '../../services/token-storage.service';
import { ProfileData, ProfileService, ProfileTarget, ProfileUpdate } from '../../services/profile.service';

/* -------------------------------------------------------------------------- */
/*  Constants (same rules as signup - keep in sync with ProfileDto.java)      */
/* -------------------------------------------------------------------------- */

const LIMITS = {
  name: 100,
  email: 100,
  organization: 100,
  department: 100,
  address: 500,
  place: 100, // state / city
  postalCode: 20,
  phoneInput: 14,
} as const;

const NAME_PATTERN = /^[A-Za-z]+$/;
const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** Only JPG / JPEG and PNG are supported (GIF, BMP, WEBP, SVG, TIFF are rejected). */
const ALLOWED_PICTURE_TYPES = ['image/jpeg', 'image/png'];
const ALLOWED_PICTURE_EXTENSION = /\.(jpe?g|png)$/i;
const UNSUPPORTED_PICTURE_MESSAGE = 'The selected file format is not supported.';

/** Roles that own an organization (see ProfileService.canEditOrganization on the backend). */
const ORGANIZATION_ROLES: ReadonlySet<string> = new Set(['ADMIN', 'SUPER_ADMIN', 'INSTRUCTOR']);

/** Roles that can edit their own department on this screen (everyone else sees it read-only). */
const DEPARTMENT_ROLES: ReadonlySet<string> = new Set(['ADMIN', 'SUPER_ADMIN']);

const PHONE_LENGTHS_BY_COUNTRY_CODE: Readonly<Record<string, readonly [number, number]>> = {
  '+1': [10, 10],
  '+91': [10, 10],
  '+44': [10, 10],
  '+61': [9, 9],
  '+971': [9, 9],
  '+65': [8, 8],
  '+49': [10, 11],
  '+33': [9, 9],
  '+81': [10, 10],
  '+86': [11, 11],
};

const INDIA_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi',
  'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
];

const US_STATES = [
  'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'District of Columbia', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa',
  'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota',
  'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey',
  'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon',
  'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah',
  'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming',
];

const AUSTRALIA_STATES = [
  'New South Wales', 'Victoria', 'Queensland', 'Western Australia', 'South Australia', 'Tasmania',
  'Australian Capital Territory', 'Northern Territory',
];

const UAE_STATES = [
  'Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah',
];

const SINGAPORE_STATES = [
  'Central Region', 'East Region', 'North Region', 'North-East Region', 'West Region',
];

const GERMANY_STATES = [
  'Baden-Württemberg', 'Bavaria', 'Berlin', 'Brandenburg', 'Bremen', 'Hamburg', 'Hesse',
  'Lower Saxony', 'Mecklenburg-Vorpommern', 'North Rhine-Westphalia', 'Rhineland-Palatinate',
  'Saarland', 'Saxony', 'Saxony-Anhalt', 'Schleswig-Holstein', 'Thuringia',
];

const FRANCE_STATES = [
  'Auvergne-Rhône-Alpes', 'Bourgogne-Franche-Comté', 'Brittany', 'Centre-Val de Loire', 'Corsica',
  'Grand Est', 'Hauts-de-France', 'Île-de-France', 'Normandy', 'Nouvelle-Aquitaine', 'Occitanie',
  'Pays de la Loire', "Provence-Alpes-Côte d'Azur", 'Guadeloupe', 'Martinique', 'French Guiana',
  'Réunion', 'Mayotte',
];

const JAPAN_STATES = [
  'Hokkaido', 'Aomori', 'Iwate', 'Miyagi', 'Akita', 'Yamagata', 'Fukushima', 'Ibaraki', 'Tochigi',
  'Gunma', 'Saitama', 'Chiba', 'Tokyo', 'Kanagawa', 'Niigata', 'Toyama', 'Ishikawa', 'Fukui',
  'Yamanashi', 'Nagano', 'Gifu', 'Shizuoka', 'Aichi', 'Mie', 'Shiga', 'Kyoto', 'Osaka', 'Hyogo',
  'Nara', 'Wakayama', 'Tottori', 'Shimane', 'Okayama', 'Hiroshima', 'Yamaguchi', 'Tokushima',
  'Kagawa', 'Ehime', 'Kochi', 'Fukuoka', 'Saga', 'Nagasaki', 'Kumamoto', 'Oita', 'Miyazaki',
  'Kagoshima', 'Okinawa',
];

const CHINA_STATES = [
  'Anhui', 'Beijing', 'Chongqing', 'Fujian', 'Gansu', 'Guangdong', 'Guangxi', 'Guizhou', 'Hainan',
  'Hebei', 'Heilongjiang', 'Henan', 'Hubei', 'Hunan', 'Inner Mongolia', 'Jiangsu', 'Jiangxi',
  'Jilin', 'Liaoning', 'Ningxia', 'Qinghai', 'Shaanxi', 'Shandong', 'Shanghai', 'Shanxi', 'Sichuan',
  'Tianjin', 'Tibet', 'Xinjiang', 'Yunnan', 'Zhejiang', 'Hong Kong', 'Macau',
];

/** country -> dial code + states. Choosing a country shows only that country's states in the State dropdown. */
const COUNTRIES: Readonly<Record<string, { code: string; states: string[] }>> = {
  India: { code: '+91', states: INDIA_STATES },
  'United States': { code: '+1', states: US_STATES },
  'United Kingdom': { code: '+44', states: ['England', 'Scotland', 'Wales', 'Northern Ireland'] },
  Australia: { code: '+61', states: AUSTRALIA_STATES },
  'United Arab Emirates': { code: '+971', states: UAE_STATES },
  Singapore: { code: '+65', states: SINGAPORE_STATES },
  Germany: { code: '+49', states: GERMANY_STATES },
  France: { code: '+33', states: FRANCE_STATES },
  Japan: { code: '+81', states: JAPAN_STATES },
  China: { code: '+86', states: CHINA_STATES },
};

/** Postal code format per country. Countries without a rule here use GENERIC_POSTAL_PATTERN. */
const POSTAL_RULES: Readonly<Record<string, { pattern: RegExp; example: string }>> = {
  India: { pattern: /^[1-9][0-9]{5}$/, example: '600001' },
  'United States': { pattern: /^[0-9]{5}(-[0-9]{4})?$/, example: '10001' },
  'United Kingdom': { pattern: /^[A-Za-z]{1,2}[0-9][A-Za-z0-9]? ?[0-9][A-Za-z]{2}$/, example: 'SW1A 1AA' },
  Australia: { pattern: /^[0-9]{4}$/, example: '2000' },
  Singapore: { pattern: /^[0-9]{6}$/, example: '238823' },
  Germany: { pattern: /^[0-9]{5}$/, example: '10115' },
  France: { pattern: /^[0-9]{5}$/, example: '75001' },
  Japan: { pattern: /^[0-9]{3}-?[0-9]{4}$/, example: '100-0001' },
  China: { pattern: /^[0-9]{6}$/, example: '100000' },
};
const GENERIC_POSTAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 -]*$/;

/* ---- Time zones: shown as "(UTC+05:30) Chennai, Kolkata", stored as the IANA id (Asia/Kolkata) ---- */

interface TimeZoneOption {
  value: string;
  label: string;
  /** Lower-case text the search box looks through (label, IANA id, country / city words, UTC offset). */
  search: string;
}

/** Old IANA names that browsers may still return -> the current name we store. */
const TIME_ZONE_ALIASES: Readonly<Record<string, string>> = { 'Asia/Calcutta': 'Asia/Kolkata' };

/** Friendly place text where the plain city name is not enough. */
const TIME_ZONE_PLACE_OVERRIDES: Readonly<Record<string, string>> = {
  'Asia/Kolkata': 'Chennai, Kolkata',
};

/** Extra words the Time Zone search understands (country names etc.), e.g. typing "india" finds Chennai, Kolkata. */
const TIME_ZONE_KEYWORDS: Readonly<Record<string, string>> = {
  'Asia/Kolkata': 'india indian standard time ist calcutta mumbai new delhi delhi bangalore bengaluru hyderabad pune chennai',
  'Asia/Dubai': 'united arab emirates uae abu dhabi dubai sharjah',
  'Asia/Singapore': 'singapore',
  'Europe/London': 'united kingdom uk great britain england scotland wales gmt bst',
  'Europe/Berlin': 'germany deutschland',
  'Europe/Paris': 'france',
  'Asia/Tokyo': 'japan',
  'Asia/Shanghai': 'china beijing',
  'Asia/Hong_Kong': 'hong kong china',
  'Australia/Sydney': 'australia new south wales canberra',
  'Australia/Melbourne': 'australia victoria',
  'Australia/Brisbane': 'australia queensland',
  'Australia/Perth': 'australia western australia',
  'Australia/Adelaide': 'australia south australia',
  'Australia/Darwin': 'australia northern territory',
  'Australia/Hobart': 'australia tasmania',
  'America/New_York': 'united states usa us america eastern est edt',
  'America/Chicago': 'united states usa us america central cst cdt',
  'America/Denver': 'united states usa us america mountain mst mdt',
  'America/Phoenix': 'united states usa us america arizona mst',
  'America/Los_Angeles': 'united states usa us america pacific pst pdt california',
  'America/Anchorage': 'united states usa us america alaska',
  'Pacific/Honolulu': 'united states usa us america hawaii',
  'America/Toronto': 'canada ontario eastern',
  'America/Vancouver': 'canada british columbia pacific',
  'America/Edmonton': 'canada alberta mountain',
  'America/Winnipeg': 'canada manitoba central',
  'America/Halifax': 'canada nova scotia atlantic',
  'America/Sao_Paulo': 'brazil brasil',
  'America/Mexico_City': 'mexico',
  'America/Argentina/Buenos_Aires': 'argentina',
  'Pacific/Auckland': 'new zealand',
  'Asia/Karachi': 'pakistan',
  'Asia/Dhaka': 'bangladesh',
  'Asia/Colombo': 'sri lanka',
  'Asia/Kathmandu': 'nepal',
  'Asia/Thimphu': 'bhutan',
  'Asia/Seoul': 'south korea korea',
  'Asia/Bangkok': 'thailand',
  'Asia/Jakarta': 'indonesia',
  'Asia/Kuala_Lumpur': 'malaysia',
  'Asia/Manila': 'philippines',
  'Asia/Ho_Chi_Minh': 'vietnam',
  'Asia/Riyadh': 'saudi arabia',
  'Asia/Qatar': 'qatar',
  'Asia/Kuwait': 'kuwait',
  'Asia/Tehran': 'iran',
  'Asia/Jerusalem': 'israel',
  'Europe/Istanbul': 'turkey turkiye',
  'Europe/Moscow': 'russia',
  'Europe/Rome': 'italy',
  'Europe/Madrid': 'spain',
  'Europe/Amsterdam': 'netherlands holland',
  'Europe/Dublin': 'ireland',
  'Europe/Zurich': 'switzerland',
  'Europe/Stockholm': 'sweden',
  'Africa/Cairo': 'egypt',
  'Africa/Johannesburg': 'south africa',
  'Africa/Lagos': 'nigeria',
  'Africa/Nairobi': 'kenya',
};

function offsetOf(zone: string): { minutes: number; text: string } | null {
  try {
    const raw =
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(new Date())
        .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
    if (raw === 'GMT') return { minutes: 0, text: '+00:00' };
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(raw);
    if (!match) return null;
    const sign = match[1];
    const hours = match[2].padStart(2, '0');
    const mins = match[3] ?? '00';
    const total = Number(hours) * 60 + Number(mins);
    return { minutes: sign === '-' ? -total : total, text: `${sign}${hours}:${mins}` };
  } catch {
    return null;
  }
}

function buildTimeZoneOptions(): TimeZoneOption[] {
  const ids =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : ['Asia/Kolkata', 'UTC'];
  const unique = new Set(ids.map((id) => TIME_ZONE_ALIASES[id] ?? id));
  unique.add('Asia/Kolkata');

  return [...unique]
    .map((value) => {
      const offset = offsetOf(value);
      const place = TIME_ZONE_PLACE_OVERRIDES[value] ?? (value.split('/').pop() ?? value).replaceAll('_', ' ');
      const label = offset ? `(UTC${offset.text}) ${place}` : place;
      const offsetWords = offset
        ? `utc${offset.text} gmt${offset.text} ${offset.text} ${offset.text.replace(/^([+-])0/, '$1')}`
        : '';
      const search = `${label} ${value.replaceAll('_', ' ')} ${TIME_ZONE_KEYWORDS[value] ?? ''} ${offsetWords}`.toLowerCase();
      return { value, label, search, minutes: offset?.minutes ?? 0 };
    })
    .sort((a, b) => a.minutes - b.minutes || a.label.localeCompare(b.label))
    .map(({ value, label, search }) => ({ value, label, search }));
}

const TIME_ZONE_OPTIONS: TimeZoneOption[] = buildTimeZoneOptions();
const TIME_ZONE_LABELS: ReadonlyMap<string, string> = new Map(
  TIME_ZONE_OPTIONS.map((option) => [option.value, option.label]),
);

/** Search helper: names that start with the text come first, then names that only contain it. */
function filterAndRank(items: readonly string[], query: string): string[] {
  if (!query) return [...items];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const item of items) {
    const text = item.toLowerCase();
    if (text.startsWith(query)) starts.push(item);
    else if (text.includes(query)) contains.push(item);
  }
  return [...starts, ...contains];
}

type ProfileField =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'department'
  | 'organizationName'
  | 'timeZone'
  | 'organizationAddress'
  | 'personalAddress'
  | 'country'
  | 'state'
  | 'city'
  | 'postalCode'
  | 'countryCode'
  | 'phoneNumber';

/** Fields where the keyboard only accepts certain characters: names = letters, phone = digits. */
type RestrictedField = 'firstName' | 'lastName' | 'phoneNumber';

/** The four fields that use the custom (course-modal style) dropdown. */
type DropdownName = 'timeZone' | 'country' | 'state' | 'countryCode';

/** The dropdowns that have a search box. */
type SearchableDropdown = 'timeZone' | 'country' | 'state';

const FIELD_LABELS: Readonly<Record<ProfileField, string>> = {
  firstName: 'First Name',
  lastName: 'Last Name',
  email: 'Email ID',
  department: 'Department',
  organizationName: 'Organization Name',
  timeZone: 'Time Zone',
  organizationAddress: 'Organization Address',
  personalAddress: 'Personal Address',
  country: 'Country',
  state: 'State',
  city: 'City',
  postalCode: 'Postal Code',
  countryCode: 'Country Code',
  phoneNumber: 'Phone Number',
};

const MAX_LENGTHS: Readonly<Partial<Record<ProfileField, number>>> = {
  firstName: LIMITS.name,
  lastName: LIMITS.name,
  email: LIMITS.email,
  department: LIMITS.department,
  organizationName: LIMITS.organization,
  organizationAddress: LIMITS.address,
  personalAddress: LIMITS.address,
  country: 100,
  state: LIMITS.place,
  city: LIMITS.place,
  postalCode: LIMITS.postalCode,
};

/** local@domain.tld - domain needs a dot and the TLD needs 2+ letters (rejects "name@gmail.c" and "a@b"). */
const EMAIL_PATTERN =
  /^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

/** Replacement for Validators.email; same `{ email: true }` error key. */
const strictEmailValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = String(control.value ?? '').trim();
  if (!value) return null; // empty is handled by Validators.required
  return EMAIL_PATTERN.test(value) ? null : { email: true };
};

/** Identical to the signup phone validator: digits only + length range for the selected country code. */
const phoneNumberValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = String(control.value ?? '');
  if (!value) return null;
  if (!/^[0-9]+$/.test(value)) return { phoneFormat: true };

  const countryCode = String(control.parent?.get('countryCode')?.value ?? '');
  const range = PHONE_LENGTHS_BY_COUNTRY_CODE[countryCode];
  if (!range || value.length < range[0] || value.length > range[1]) {
    return { phoneLength: true };
  }
  return null;
};

/** Postal code is optional, but when filled it needs a country and must match that country's format. */
const postalCodeValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const value = String(control.value ?? '').trim();
  if (!value) return null;

  const country = String(control.parent?.get('country')?.value ?? '');
  if (!country) return { postalCountry: true };

  const pattern = POSTAL_RULES[country]?.pattern ?? GENERIC_POSTAL_PATTERN;
  return pattern.test(value) ? null : { postalFormat: true };
};

const isNetworkOrServerError = (error: HttpErrorResponse): boolean =>
  error.status === 0 || error.status >= 500;

const safeServerMessage = (error: HttpErrorResponse, fallback: string): string => {
  const message: unknown = error?.error?.message;
  return typeof message === 'string' && message.trim() && message.length <= 200
    ? message.trim()
    : fallback;
};

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

@Component({
  selector: 'app-edit-profile',
  imports: [ReactiveFormsModule],
  templateUrl: './edit-profile.html',
  styleUrl: './edit-profile.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EditProfile implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly tokenStorage = inject(TokenStorageService);
  private readonly profileService = inject(ProfileService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  /* ---- Template-facing constants ---- */
  protected readonly limits = LIMITS;
  protected readonly countryOptions = Object.keys(COUNTRIES);
  protected readonly timeZones: TimeZoneOption[] = TIME_ZONE_OPTIONS;
  protected readonly countryCodeOptions = signal(Object.keys(PHONE_LENGTHS_BY_COUNTRY_CODE));

  /* ---- UI state ---- */
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveError = signal('');
  protected readonly saveSuccess = signal('');
  protected readonly pictureError = signal('');
  protected readonly stateOptions = signal<string[]>([]);
  protected readonly profilePicturePreview = signal<string | null>(null);
  protected readonly backgroundPicturePreview = signal<string | null>(null);
  protected readonly initials = signal('?');
  /** Which custom dropdown (time zone / country / state / country code) is currently open. */
  protected readonly openDropdown = signal<DropdownName | null>(null);
  /** Text typed in the search box of the open dropdown. */
  protected readonly dropdownSearch = signal('');
  /** Row highlighted in the open dropdown's list (arrow keys move it, Enter picks it). */
  protected readonly activeIndex = signal(0);
  /** The pencil icon's "Edit Profile Picture / Edit Background Picture" popup. */
  protected readonly pictureMenuOpen = signal(false);
  /** Field -> message from the server (400 validation map / 409 email). Cleared when the field is edited. */
  private readonly serverErrors = signal<Partial<Record<ProfileField, string>>>({});

  private readonly searchQuery = computed(() => this.dropdownSearch().trim().toLowerCase());

  protected readonly filteredTimeZones = computed(() => {
    const query = this.searchQuery();
    if (!query) return this.timeZones;
    return this.timeZones.filter((zone) => zone.search.includes(query));
  });
  protected readonly filteredCountries = computed(() => filterAndRank(this.countryOptions, this.searchQuery()));
  protected readonly filteredStates = computed(() => filterAndRank(this.stateOptions(), this.searchQuery()));

  /** Pictures picked but not saved yet - they are uploaded only when Save is clicked, dropped on Cancel. */
  private pendingProfilePicture: File | null = null;
  private pendingBackgroundPicture: File | null = null;
  private profileObjectUrl: string | null = null;
  private backgroundObjectUrl: string | null = null;

  /**
   * Set when an admin opened this screen from All Users (route users/:userId/edit-profile).
   * null = the logged-in user edits their own profile.
   */
  private readonly managedUserId: number | null = (() => {
    const raw = this.route.snapshot.paramMap.get('userId');
    const id = raw === null ? NaN : Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  })();

  /** True when the super admin opened this screen from Admins (route admins/:userId/edit-profile). */
  private readonly fromSuperAdmin = this.route.snapshot.data['profileScope'] === 'super-admin';

  /** Whose profile the API calls read / write. */
  private readonly profileTarget: ProfileTarget =
    this.fromSuperAdmin && this.managedUserId !== null
      ? { adminId: this.managedUserId }
      : this.managedUserId;

  /** Role of the profile on screen (the clicked user's role when managing, otherwise your own). */
  private readonly profileRole = signal('');
  private readonly displayedRole = computed(
    () => this.profileRole() || (this.auth.user()?.role ?? ''),
  );

  /** Role as display text, e.g. SUPER_ADMIN -> "Super Admin". */
  protected readonly roleLabel = computed(() =>
    this.displayedRole()
      .toLowerCase()
      .split(/[_\s]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1))
      .join(' '),
  );

  protected readonly form = new FormGroup({
    firstName: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.minLength(2),
        Validators.maxLength(LIMITS.name),
        Validators.pattern(NAME_PATTERN),
      ],
    }),
    lastName: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(LIMITS.name),
        Validators.pattern(NAME_PATTERN),
      ],
    }),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, strictEmailValidator, Validators.maxLength(LIMITS.email)],
    }),
    department: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(LIMITS.department)],
    }),
    // Text, numbers and special characters allowed - only the length is limited.
    organizationName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(LIMITS.organization)],
    }),
    timeZone: new FormControl('', { nonNullable: true }),
    organizationAddress: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(LIMITS.address)],
    }),
    personalAddress: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(LIMITS.address)],
    }),
    country: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(100)] }),
    state: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(LIMITS.place)] }),
    city: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(LIMITS.place)] }),
    postalCode: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(LIMITS.postalCode), postalCodeValidator],
    }),
    countryCode: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    phoneNumber: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, phoneNumberValidator],
    }),
  });

  private lastLoaded: ProfileData | null = null;

  /**
   * Organization is changed by admin / super admin / instructor (and by an admin from All Users).
   * Department is changed by admin / super admin on their own screen, or by an admin from All Users;
   * everyone else sees it read-only. The server enforces the same.
   */
  private applyEditability(role: string): void {
    const upperRole = role.toUpperCase();
    const managing = this.managedUserId !== null;
    const orgEditable = managing || ORGANIZATION_ROLES.has(upperRole);
    const departmentEditable = managing || DEPARTMENT_ROLES.has(upperRole);
    const set = (control: AbstractControl, enabled: boolean): void =>
      enabled ? control.enable({ emitEvent: false }) : control.disable({ emitEvent: false });

    set(this.form.controls.department, departmentEditable);
    set(this.form.controls.organizationName, orgEditable);
    set(this.form.controls.organizationAddress, orgEditable);
  }

  constructor() {
    this.applyEditability(this.auth.user()?.role ?? '');
    this.destroyRef.onDestroy(() => {
      if (this.messageTimer) clearTimeout(this.messageTimer);
      this.clearPendingPictures();
    });

    // Phone length rules depend on the country code.
    this.form.controls.countryCode.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.form.controls.phoneNumber.updateValueAndValidity());

    // Postal code rules depend on the country: re-check the existing code whenever the country changes.
    this.form.controls.country.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      const postal = this.form.controls.postalCode;
      postal.updateValueAndValidity();
      if (postal.value) postal.markAsTouched();
    });

    // Keep the avatar initials in sync with the name inputs.
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateInitials());

    // Editing a field clears its stale server error.
    (Object.keys(this.form.controls) as ProfileField[]).forEach((field) => {
      this.form.controls[field].valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
        if (this.serverErrors()[field]) {
          this.serverErrors.update(({ [field]: _removed, ...rest }) => rest);
        }
      });
    });
  }

  ngOnInit(): void {
    this.loadProfile();
  }

  /* ------------------------------------------------------------------------ */
  /*  Typing rules: names = letters only, phone = digits only                 */
  /* ------------------------------------------------------------------------ */

  /** Removes characters that are not allowed in the field as soon as they are typed or pasted. */
  protected restrictInput(event: Event, field: RestrictedField): void {
    const input = event.target as HTMLInputElement;
    const notAllowed = field === 'phoneNumber' ? /[^0-9]/g : /[^A-Za-z]/g;
    const cleaned = input.value.replace(notAllowed, '');
    if (cleaned === input.value) return;

    const removed = input.value.length - cleaned.length;
    const caret = Math.max((input.selectionStart ?? input.value.length) - removed, 0);
    input.value = cleaned;
    input.setSelectionRange(caret, caret);
    this.form.controls[field].setValue(cleaned);
  }

  /* ------------------------------------------------------------------------ */
  /*  Custom dropdowns (same behaviour as the Create Course modal)            */
  /* ------------------------------------------------------------------------ */

  /** Clicks inside a dropdown / the picture popup stop propagation in the template, so any click that reaches here is "outside". */
  @HostListener('document:click')
  protected closeDropdowns(): void {
    this.closeAllDropdowns();
  }

  @HostListener('document:keydown.escape')
  protected closeDropdownsOnEscape(): void {
    this.closeAllDropdowns();
  }

  private closeAllDropdowns(): void {
    if (this.openDropdown()) this.openDropdown.set(null);
    this.resetSearch();
    this.pictureMenuOpen.set(false);
  }

  private resetSearch(): void {
    this.dropdownSearch.set('');
    this.activeIndex.set(0);
  }

  protected toggleDropdown(name: DropdownName): void {
    this.pictureMenuOpen.set(false);
    const opening = this.openDropdown() !== name;
    this.resetSearch();
    this.openDropdown.set(opening ? name : null);
    if (opening && name !== 'countryCode') this.focusSearch(name);
  }

  protected chooseOption(name: DropdownName, value: string): void {
    const control = this.form.controls[name];
    control.setValue(value);
    control.markAsDirty();
    control.markAsTouched();
    this.openDropdown.set(null);
    this.resetSearch();

    // Choosing a country refreshes the state list / suggested dial code (was the native select's (change) handler).
    if (name === 'country') this.onCountryChanged();
  }

  /** Time zone shown as "(UTC+05:30) Chennai, Kolkata"; the stored value stays the IANA id. */
  protected timeZoneLabel(value: string): string {
    return TIME_ZONE_LABELS.get(value) ?? value.replaceAll('_', ' ');
  }

  /** Typing a letter while a Time Zone / Country / State button is focused opens its list with that search. */
  protected onTriggerKeydown(event: KeyboardEvent, name: SearchableDropdown): void {
    if (event.ctrlKey || event.metaKey || event.altKey || this.openDropdown() === name) return;
    if (event.key.length !== 1 || event.key === ' ') return;

    event.preventDefault();
    this.pictureMenuOpen.set(false);
    this.openDropdown.set(name);
    this.dropdownSearch.set(event.key);
    this.activeIndex.set(0);
    this.focusSearch(name);
  }

  protected onSearchInput(event: Event): void {
    this.dropdownSearch.set((event.target as HTMLInputElement).value);
    this.activeIndex.set(0);
  }

  /** Arrow keys move through the matches, Enter picks the highlighted match (it never saves the form). */
  protected onSearchKeydown(event: KeyboardEvent, name: SearchableDropdown): void {
    const values = this.visibleValues(name);

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.moveActive(name, 1, values.length);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.moveActive(name, -1, values.length);
        break;
      case 'Enter': {
        event.preventDefault();
        event.stopPropagation();
        const picked = values[this.activeIndex()] ?? values[0];
        if (picked !== undefined) this.chooseOption(name, picked);
        break;
      }
    }
  }

  private visibleValues(name: SearchableDropdown): string[] {
    switch (name) {
      case 'timeZone':
        return this.filteredTimeZones().map((zone) => zone.value);
      case 'country':
        return this.filteredCountries();
      default:
        return this.filteredStates();
    }
  }

  private moveActive(name: SearchableDropdown, step: number, count: number): void {
    if (!count) return;
    const next = Math.min(Math.max(this.activeIndex() + step, 0), count - 1);
    this.activeIndex.set(next);
    afterNextRender(
      () => document.getElementById(`${name}-option-${next}`)?.scrollIntoView({ block: 'nearest' }),
      { injector: this.injector },
    );
  }

  /** Puts the cursor in the search box as soon as the list is on screen. */
  private focusSearch(name: SearchableDropdown): void {
    afterNextRender(
      () => {
        const input = document.getElementById(`${name}-search`) as HTMLInputElement | null;
        if (!input) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      },
      { injector: this.injector },
    );
  }

  /* ------------------------------------------------------------------------ */
  /*  Picture popup (pencil icon)                                             */
  /* ------------------------------------------------------------------------ */

  protected togglePictureMenu(): void {
    this.openDropdown.set(null);
    this.resetSearch();
    this.pictureMenuOpen.update((open) => !open);
  }

  /** Closes the popup and opens the file chooser of the picked option. */
  protected choosePicture(fileInput: HTMLInputElement): void {
    this.pictureMenuOpen.set(false);
    fileInput.click();
  }

  /* ------------------------------------------------------------------------ */
  /*  Enter key = Save                                                        */
  /* ------------------------------------------------------------------------ */

  /**
   * Pressing Enter in any field saves the profile (in the address boxes Shift+Enter still adds a new line).
   * Open dropdowns, the picture popup, the preview card and the Cancel / Save buttons keep their own Enter behaviour.
   */
  protected onFormEnter(event: Event): void {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.shiftKey || keyEvent.isComposing) return;
    if (this.openDropdown() || this.pictureMenuOpen()) return;

    const target = keyEvent.target as HTMLElement | null;
    if (!target || target.closest('aside, [data-no-enter-save]')) return;

    keyEvent.preventDefault();
    this.saveProfile();
  }

  /* ------------------------------------------------------------------------ */
  /*  Load                                                                    */
  /* ------------------------------------------------------------------------ */

  private loadProfile(): void {
    this.loading.set(true);
    this.profileService
      .getMyProfile(this.profileTarget)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (profile) => this.applyProfile(profile),
        error: (error: HttpErrorResponse) =>
          this.saveError.set(
            isNetworkOrServerError(error)
              ? 'Unable to load your profile. Please try again later.'
              : safeServerMessage(error, 'Unable to load your profile.'),
          ),
      });
  }

  private applyProfile(profile: ProfileData): void {
    this.clearPendingPictures();
    this.lastLoaded = profile;
    this.profileRole.set(profile.role ?? '');
    this.applyEditability(profile.role ?? '');

    const storedTimeZone = profile.timeZone ?? '';

    this.form.reset(
      {
        firstName: profile.firstName ?? '',
        lastName: profile.lastName ?? '',
        email: profile.email ?? '',
        department: profile.department ?? '',
        organizationName: profile.organizationName ?? '',
        timeZone: TIME_ZONE_ALIASES[storedTimeZone] ?? storedTimeZone,
        organizationAddress: profile.organizationAddress ?? '',
        personalAddress: profile.personalAddress ?? '',
        country: profile.country ?? '',
        state: profile.state ?? '',
        city: profile.city ?? '',
        postalCode: profile.postalCode ?? '',
        countryCode: profile.countryCode ?? '',
        phoneNumber: profile.phoneNumber ?? '',
      },
      { emitEvent: false },
    );
    this.form.controls.postalCode.updateValueAndValidity({ emitEvent: false });
    this.form.updateValueAndValidity();

    this.stateOptions.set(COUNTRIES[profile.country ?? '']?.states ?? []);
    this.profilePicturePreview.set(profile.profilePictureUrl);
    this.backgroundPicturePreview.set(profile.backgroundPictureUrl);
    this.updateInitials();
  }

  private updateInitials(): void {
    const { firstName, lastName } = this.form.getRawValue();
    this.initials.set(((firstName[0] ?? '') + (lastName[0] ?? '')).toUpperCase() || '?');
  }

  /* ------------------------------------------------------------------------ */
  /*  Template helpers                                                        */
  /* ------------------------------------------------------------------------ */

  protected onCountryChanged(): void {
    const country = this.form.controls.country.value;
    this.stateOptions.set(COUNTRIES[country]?.states ?? []);
    this.form.controls.state.setValue('');

    // Only suggest a dial code when none is chosen yet; never overwrite the user's own code.
    const dialCode = COUNTRIES[country]?.code;
    if (dialCode && !this.form.controls.countryCode.value) {
      this.form.controls.countryCode.setValue(dialCode);
    }
  }

  protected fieldError(field: ProfileField): string {
    const serverMessage = this.serverErrors()[field];
    if (serverMessage) return serverMessage;

    const control = this.form.controls[field];
    const errors = control.errors;
    if (!control.touched || !errors) return '';

    const label = FIELD_LABELS[field];
    if (errors['required']) return `${label} is required.`;
    if (errors['maxlength']) return `${label} must not exceed ${MAX_LENGTHS[field] ?? 500} characters.`;

    switch (field) {
      case 'firstName':
      case 'lastName':
        if (errors['minlength']) return `${label} must be between 2 and ${LIMITS.name} characters.`;
        if (errors['pattern']) return `${label} must contain only letters.`;
        return '';
      case 'email':
        return 'Enter a valid email address (e.g. name@example.com).';
      case 'phoneNumber':
        if (errors['phoneFormat']) return 'Enter a valid phone number.';
        if (errors['phoneLength']) {
          return 'Enter a phone number with a valid length for the selected country code.';
        }
        return '';
      case 'postalCode': {
        if (errors['postalCountry']) return 'Select a country before entering the postal code.';
        if (errors['postalFormat']) {
          const country = this.form.controls.country.value;
          const example = POSTAL_RULES[country]?.example;
          return example
            ? `Enter a valid postal code for ${country} (e.g. ${example}).`
            : `Enter a valid postal code for ${country}.`;
        }
        return '';
      }
      default:
        return '';
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Save                                                                    */
  /* ------------------------------------------------------------------------ */

  protected saveProfile(): void {
    this.saveError.set('');
    this.saveSuccess.set('');
    this.form.markAllAsTouched();
    if (this.form.invalid || this.saving()) return;

    const v = this.form.getRawValue();
    const payload: ProfileUpdate = {
      firstName: v.firstName.trim(),
      lastName: v.lastName.trim(),
      email: v.email.trim().toLowerCase(),
      department: v.department.trim(),
      organizationName: v.organizationName.trim(),
      organizationAddress: v.organizationAddress.trim(),
      personalAddress: v.personalAddress.trim(),
      timeZone: v.timeZone,
      country: v.country,
      state: v.state.trim(),
      city: v.city.trim(),
      postalCode: v.postalCode.trim(),
      countryCode: v.countryCode,
      phoneNumber: v.phoneNumber.trim(),
    };

    const target = this.profileTarget;
    const profilePicture = this.pendingProfilePicture;
    const backgroundPicture = this.pendingBackgroundPicture;
    let pictureFailed = false;

    // Pictures chosen on the screen are uploaded now (only on Save), after the profile fields are saved.
    const uploadStep = (
      profile: ProfileData,
      file: File | null,
      upload: (f: File) => Observable<ProfileData>,
    ): Observable<ProfileData> =>
      file
        ? upload(file).pipe(
            map((uploaded) => ({ ...profile, ...pickPictures(uploaded) })),
            catchError((error: HttpErrorResponse) => {
              pictureFailed = true;
              this.pictureError.set(this.pictureUploadMessage(error));
              return of(profile);
            }),
          )
        : of(profile);

    this.saving.set(true);
    this.profileService
      .updateMyProfile(payload, target)
      .pipe(
        switchMap((profile) =>
          uploadStep(profile, profilePicture, (f) => this.profileService.uploadProfilePicture(f, target)),
        ),
        switchMap((profile) =>
          uploadStep(profile, backgroundPicture, (f) => this.profileService.uploadBackgroundPicture(f, target)),
        ),
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (profile) => {
          this.applyProfile(profile);
          // Header / session only follow the logged-in user's own edits, never another user's.
          if (this.managedUserId === null) this.syncAuthUser(profile);
          if (!pictureFailed) this.saveSuccess.set('Profile updated successfully.');
          this.autoHideMessages();
        },
        error: (error: HttpErrorResponse) => this.onSaveError(error),
      });
  }

  protected cancel(): void {
    this.serverErrors.set({});
    this.saveError.set('');
    this.saveSuccess.set('');
    this.pictureError.set('');
    this.closeAllDropdowns();
    this.discardPendingPictures(); // a picture picked but not saved is thrown away
    void this.router.navigate(
      this.fromSuperAdmin
        ? ['/super-admin-dashboard', 'admins']
        : this.managedUserId === null
        ? ['/admin-dashboard', 'admin-dashboard-home']
        : ['/admin-dashboard', 'users'],
    );
  }

  /** The save success / error pop-up (top centre) disappears by itself after a few seconds. */
  private messageTimer: ReturnType<typeof setTimeout> | null = null;

  private autoHideMessages(): void {
    if (this.messageTimer) clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => {
      this.saveSuccess.set('');
      this.saveError.set('');
      this.messageTimer = null;
    }, 4000);
  }

  /** Keeps the header / session in sync with the new name + email without a re-login. */
  private syncAuthUser(profile: ProfileData): void {
    const current = this.auth.user();
    if (!current) return;
    const updated = {
      ...current,
      firstName: profile.firstName,
      lastName: profile.lastName,
      email: profile.email,
    };
    this.tokenStorage.updateUser(updated);
    this.auth.user.set(updated);
  }

  private onSaveError(error: HttpErrorResponse): void {
    this.autoHideMessages();
    if (isNetworkOrServerError(error)) {
      this.saveError.set('Unable to save your profile. Please try again later.');
      return;
    }

    // 400 from @Valid: { data: { fieldName: message } } - show each message under its field.
    const fieldMap: unknown = error.error?.data;
    if (error.status === 400 && fieldMap && typeof fieldMap === 'object') {
      const mapped: Partial<Record<ProfileField, string>> = {};
      for (const [key, message] of Object.entries(fieldMap as Record<string, unknown>)) {
        if (key in FIELD_LABELS && typeof message === 'string') {
          mapped[key as ProfileField] = message;
        }
      }
      if (Object.keys(mapped).length) {
        this.serverErrors.set(mapped);
        return;
      }
    }

    if (error.status === 409) {
      this.form.controls.email.markAsTouched();
      this.serverErrors.set({ email: 'Email ID already exists.' });
      return;
    }

    this.saveError.set(safeServerMessage(error, 'Unable to save your profile. Please try again.'));
  }

  /* ------------------------------------------------------------------------ */
  /*  Pictures (previewed when chosen, uploaded only when Save is clicked)    */
  /* ------------------------------------------------------------------------ */

  protected onProfilePictureSelected(event: Event): void {
    this.pickPicture(event, 'profile');
  }

  protected onBackgroundPictureSelected(event: Event): void {
    this.pickPicture(event, 'background');
  }

  private pickPicture(event: Event, kind: 'profile' | 'background'): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file later
    this.pictureError.set(''); // an earlier error disappears as soon as another file is chosen
    if (!file) return;

    if (!ALLOWED_PICTURE_TYPES.includes(file.type) || !ALLOWED_PICTURE_EXTENSION.test(file.name)) {
      this.pictureError.set(UNSUPPORTED_PICTURE_MESSAGE);
      return;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      this.pictureError.set('File size exceeds 5 MB.');
      return;
    }

    const url = URL.createObjectURL(file);
    if (kind === 'profile') {
      this.revokeUrl(this.profileObjectUrl);
      this.profileObjectUrl = url;
      this.pendingProfilePicture = file;
      this.profilePicturePreview.set(url);
    } else {
      this.revokeUrl(this.backgroundObjectUrl);
      this.backgroundObjectUrl = url;
      this.pendingBackgroundPicture = file;
      this.backgroundPicturePreview.set(url);
    }
  }

  /** Cancel: forget the picked pictures and show the saved ones again. */
  private discardPendingPictures(): void {
    this.clearPendingPictures();
    this.profilePicturePreview.set(this.lastLoaded?.profilePictureUrl ?? null);
    this.backgroundPicturePreview.set(this.lastLoaded?.backgroundPictureUrl ?? null);
  }

  private clearPendingPictures(): void {
    this.revokeUrl(this.profileObjectUrl);
    this.revokeUrl(this.backgroundObjectUrl);
    this.profileObjectUrl = null;
    this.backgroundObjectUrl = null;
    this.pendingProfilePicture = null;
    this.pendingBackgroundPicture = null;
  }

  private revokeUrl(url: string | null): void {
    if (url) URL.revokeObjectURL(url);
  }

  private pictureUploadMessage(error: HttpErrorResponse): string {
    return isNetworkOrServerError(error)
      ? 'Unable to upload the image. Please try again later.'
      : safeServerMessage(error, 'Unable to upload the image.');
  }
}

function pickPictures(p: ProfileData): Pick<ProfileData, 'profilePictureUrl' | 'backgroundPictureUrl'> {
  return { profilePictureUrl: p.profilePictureUrl, backgroundPictureUrl: p.backgroundPictureUrl };
}