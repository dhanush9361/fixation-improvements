import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, computed, signal } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';


/** Package type: 'Price' = paid package, 'Free' = free package (replaces the old Available Package dropdown). */
export const AVAILABLE_PACKAGE_OPTIONS = ['Price', 'Free'] as const;
export type AvailablePackage = (typeof AVAILABLE_PACKAGE_OPTIONS)[number];
export const AVAILABLE_PACKAGE_PATTERN = new RegExp(`^(?:${AVAILABLE_PACKAGE_OPTIONS.join('|')})$`);

/** Free-only rules. */
export const FREE_PACKAGE: AvailablePackage = 'Free';
/** @deprecated Kept only so other files that still import TRIAL_PACKAGE keep compiling. Use FREE_PACKAGE. */
export const TRIAL_PACKAGE = FREE_PACKAGE;
export const CUSTOM_BILLING_CYCLE = 'Custom';
export const MAX_TRIAL_DAYS = 365;

export type BillingCycle = 'Monthly' | 'Yearly' | 'Custom';
export type PackageStatus = 'Active' | 'Inactive';

/** Monthly = 30 days, Yearly = 365 days. Custom (Free) -> user enters days. */
export const BILLING_CYCLE_DAYS: Record<'Monthly' | 'Yearly', number> = {
  Monthly: 30,
  Yearly: 365,
};

export function resolveDurationDays(billingCycle: string, entered: number | null): number {
  if (billingCycle === 'Monthly') return BILLING_CYCLE_DAYS.Monthly;
  if (billingCycle === 'Yearly') return BILLING_CYCLE_DAYS.Yearly;
  return entered ?? 0;
}

export type PermissionAction = 'create' | 'read' | 'update' | 'delete';

export const SINGLE_TOGGLE_FEATURE_IDS: ReadonlySet<string> = new Set();

export function isSingleToggleFeature(featureId: string): boolean {
  return SINGLE_TOGGLE_FEATURE_IDS.has(featureId);
}

/**
 * Categories that have no Create/Read/Update/Delete meaning (Authentication = just login access).
 * Their category switch also sets every flag of the (hidden) feature.
 * For every other category the switch ONLY decides whether the left menu is shown.
 */
export const TOGGLE_ONLY_CATEGORY_IDS: ReadonlySet<string> = new Set(['AUTHENTICATION']);

export interface PackagePermissionFeature {
  id: string;
  name: string;
  permissions: Record<PermissionAction, boolean>;
}

export interface PackagePermissionCategory {
  id: string;
  name: string;
  enabled: boolean;
  features: PackagePermissionFeature[];
}

export interface PackageRecord {
  id: number;
  name: string;
  availablePackage: AvailablePackage;
  description: string | null;
  price: number;
  billingCycle: BillingCycle;
  /** Days the package is valid: 30 (Monthly), 365 (Yearly) or custom (Free). */
  durationDays: number;
  userLimit: number;
  storageLimit: number | null;
  /** Free only checkbox: "Auto-assign on signup". */
  autoAssignOnSignup: boolean;
  /** Price (paid) checkbox: "Show on website". */
  showOnWebsite: boolean;
  status: PackageStatus;
  createdAt: string;
  permissions: PackagePermissionCategory[];
}

export type PackagePayload = Omit<PackageRecord, 'id' | 'createdAt'>;



export interface PackagePage {
  content: PackageRecord[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
}

export interface PackageQuery {
  search?: string;
  status?: 'All' | 'Active' | 'Inactive';
  page?: number;
  size?: number;
}


export interface FeatureCatalogEntry {
  categoryId: string;
  categoryName: string;
  features: {
    id: string;
    name: string;
    permissions: Record<PermissionAction, boolean>;
  }[];
}

/** One admin on a package: when it was assigned and when it ends. */
export interface PackageAdminAssignment {
  userId: number;
  assignedAt: string | null;
  expiresAt: string | null;
}

/** Logged-in admin's own package countdown (header pill). expiresAt null = no package. */
export interface MySubscription {
  packageId: number | null;
  packageName: string | null;
  assignedAt: string | null;
  expiresAt: string | null;
  /** Server clock when the response was built (same timezone as expiresAt). */
  serverTime: string;
}

/** Billing form values sent together with the purchase (saved for Manage Details -> Billing Details). */
export interface BillingInfoPayload {
  firstName: string;
  lastName: string;
  companyName: string;
  email: string;
  address: string;
  city: string;
  postalCode: string;
  state: string;
  country: string;
  vatNumber?: string;
}

/** GET /api/packages/my-billing. Every field null = nothing saved yet. */
export interface MyBilling {
  billingName: string | null;
  companyName: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  vatNumber: string | null;
}

/** Body of PUT /api/packages/my-billing (Manage Details -> Billing Details -> Edit). */
export interface UpdateMyBillingPayload {
  billingName: string;
  companyName: string;
  email: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  vatNumber: string;
}

/** Body of POST /api/packages/purchase. Card data is only validated by the server, never stored. */
export interface PackagePurchasePayload {
  packageId: number;
  cardNumber: string;
  expiry: string;
  cvc: string;
  otp: string;
  billing: BillingInfoPayload;
}

export interface UserPackageAssignment {
  emailId: string;
  packageId: number;
}

/**
 * One day of permanent revenue (GET /api/packages/revenue).
 * Comes from the package_purchases ledger, so it survives expiry / unassign / delete.
 */
export interface RevenuePoint {
  /** yyyy-MM-dd */
  date: string;
  /** Total price of every package assigned on that date. */
  amount: number;
  /** How many packages were assigned on that date. */
  count: number;
}

// ---------------------------------------------------------------------
// PackageService — all HTTP communication with /api/packages/**.
// Stateless: every method is a request/response, nothing is cached or
// held in memory here. Used by the package list, create modal, update
// modal, and the permission step.
// ---------------------------------------------------------------------
@Injectable({ providedIn: 'root' })
export class PackageService {
  private readonly baseUrl = `${environment.apiBaseUrl}/api/packages`;

  constructor(private readonly http: HttpClient) {}

  /** Website Plans page (no login needed): published paid plans only. */
  listPublicPlans(): Observable<PackageRecord[]> {
    return this.http.get<PackageRecord[]>(`${environment.apiBaseUrl}/api/public/plans`);
  }

  list(query: PackageQuery = {}): Observable<PackagePage> {
    let params = new HttpParams();
    if (query.search) params = params.set('search', query.search);
    if (query.status && query.status !== 'All') params = params.set('status', query.status);
    if (query.page !== undefined) params = params.set('page', query.page);
    if (query.size !== undefined) params = params.set('size', query.size);
    return this.http.get<PackagePage>(this.baseUrl, { params });
  }

  getById(id: number): Observable<PackageRecord> {
    return this.http.get<PackageRecord>(`${this.baseUrl}/${id}`);
  }

  /**
   * Bulk lookup — used by the Admin List page to resolve each admin's
   * packageId (from AuthService.listAdmins) into full package details
   * (name/price/billingCycle) in one call.
   */
  getByIds(ids: number[]): Observable<PackageRecord[]> {
    if (!ids.length) return new Observable((sub) => { sub.next([]); sub.complete(); });
    const params = new HttpParams().set('ids', ids.join(','));
    return this.http.get<PackageRecord[]>(`${this.baseUrl}/by-ids`, { params });
  }

  create(payload: PackagePayload, idempotencyKey: string): Observable<PackageRecord> {
    const headers = new HttpHeaders({ 'Idempotency-Key': idempotencyKey });
    return this.http.post<PackageRecord>(this.baseUrl, payload, { headers });
  }

  update(id: number, payload: PackagePayload): Observable<PackageRecord> {
    return this.http.put<PackageRecord>(`${this.baseUrl}/${id}`, payload);
  }

  /** Active <-> Inactive switch. Only the status changes; every other field stays as saved. */
  updateStatus(id: number, status: PackageStatus): Observable<PackageRecord> {
    return this.http.patch<PackageRecord>(`${this.baseUrl}/${id}/status`, { status });
  }

  delete(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/${id}`);
  }

  getFeatureCatalog(): Observable<FeatureCatalogEntry[]> {
    return this.http.get<FeatureCatalogEntry[]>(`${this.baseUrl}/features`);
  }

  assignToUser(payload: UserPackageAssignment): Observable<void> {
    return this.http.post<void>(`${this.baseUrl}/assign`, payload);
  }

  /** Company admin buys a package for themselves. The server checks the package, price and payment. */
  purchase(payload: PackagePurchasePayload): Observable<MySubscription> {
    return this.http.post<MySubscription>(`${this.baseUrl}/purchase`, payload);
  }

  /** Assigned / expiry dates of the admins on a package (Super Admin only). */
  getAssignments(packageId: number): Observable<PackageAdminAssignment[]> {
    return this.http.get<PackageAdminAssignment[]>(`${this.baseUrl}/${packageId}/admins`);
  }

  /** The logged-in admin's own package expiry, for the header "days left" pill and Manage Details. */
  getMySubscription(): Observable<MySubscription> {
    return this.http.get<MySubscription>(`${this.baseUrl}/my-subscription`);
  }

  /** Billing details the logged-in admin entered when subscribing (Manage Details -> Billing Details). */
  getMyBilling(): Observable<MyBilling> {
    return this.http.get<MyBilling>(`${this.baseUrl}/my-billing`);
  }

  /** Saves the billing details the admin edited in Manage Details. Returns what the server stored. */
  updateMyBilling(payload: UpdateMyBillingPayload): Observable<MyBilling> {
    return this.http.put<MyBilling>(`${this.baseUrl}/my-billing`, payload);
  }

  /** Removes the package from one admin (Super Admin only). */
  unassignFromUser(packageId: number, userId: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/${packageId}/admins/${userId}`);
  }

  /** Permanent daily revenue for the Super Admin dashboard chart (Super Admin only). */
  getRevenue(): Observable<RevenuePoint[]> {
    return this.http.get<RevenuePoint[]>(`${this.baseUrl}/revenue`);
  }
}

// ---------------------------------------------------------------------
// PackageDraftService — in-memory state for the "Create Package" wizard
// only (package details + permission matrix), held across the route
// boundary between the details modal and the standalone Permission page.
//
// Deliberately a SEPARATE Injectable from PackageService even though it
// lives in the same file: PackageService is stateless HTTP, this is
// stateful UI state — merging them into one class would mean every
// consumer of HTTP calls also drags along wizard state it doesn't need.
//
// Not persisted anywhere (no localStorage/sessionStorage) — a hard
// refresh mid-wizard intentionally drops the draft, same as most
// multi-step admin wizards.
// ---------------------------------------------------------------------
@Injectable({ providedIn: 'root' })
export class PackageDraftService {
  private readonly _pendingPayload = signal<PackagePayload | null>(null);
  private readonly _editingPackageId = signal<number | null>(null);
  private readonly _categories = signal<PackagePermissionCategory[]>([]);

  readonly pendingPayload = this._pendingPayload.asReadonly();
  readonly editingPackageId = this._editingPackageId.asReadonly();
  readonly categories = this._categories.asReadonly();
  readonly hasDraft = computed(() => this._pendingPayload() !== null);

   
  setSeedCategories(categories: PackagePermissionCategory[]): void {
    const saved = new Map<string, Record<PermissionAction, boolean>>();
    const savedEnabled = new Map<string, boolean>();
    if (this._editingPackageId() !== null) {
      for (const category of this._categories()) {
        savedEnabled.set(category.id, category.enabled);
        for (const feature of category.features) {
          saved.set(`${category.id}:${feature.id}`, feature.permissions);
        }
      }
    }

    this._categories.set(
      categories.map((category) => {
        const features = category.features.map((feature) => {
          const existing = saved.get(`${category.id}:${feature.id}`);
          return {
            ...feature,
            permissions: existing
              ? { ...existing }
              : { create: false, read: false, update: false, delete: false },
          };
        });
        // The category switch (left menu) is its own value: it is NOT derived from the actions below it.
        return {
          ...category,
          features,
          enabled: savedEnabled.get(category.id) ?? false,
        };
      }),
    );
  }

  startDraft(payload: PackagePayload): void {
    this._editingPackageId.set(null);
    this._pendingPayload.set(payload);
    this._categories.set([]);
  }

  startEditDraft(packageId: number, payload: PackagePayload): void {
    this._editingPackageId.set(packageId);
    this._pendingPayload.set(payload);
    this._categories.set(
      payload.permissions.map((category) => ({
        ...category,
        features: category.features.map((feature) => ({
          ...feature,
          permissions: { ...feature.permissions },
        })),
      })),
    );
  }

  clearDraft(): void {
    this._editingPackageId.set(null);
    this._pendingPayload.set(null);
    this._categories.set([]);
  }

  /**
   * Flips a single permission cell. For a single-toggle feature (see
   * SINGLE_TOGGLE_FEATURE_IDS above), any of the four action buttons acts
   * as one switch: flipping it sets all four underlying flags to the same
   * value, so a feature like "User Authentication & Access" can never end
   * up half-on (e.g. create: true, read: false).
   */
  toggle(categoryId: string, featureId: string, action: PermissionAction): void {
    this._categories.update((categories) =>
      categories.map((category) => {
        if (category.id !== categoryId) return category;
        const features: PackagePermissionFeature[] = category.features.map((feature) => {
          if (feature.id !== featureId) return feature;
          if (isSingleToggleFeature(feature.id)) {
            const next = !feature.permissions[action];
            return { ...feature, permissions: { create: next, read: next, update: next, delete: next } };
          }
          return { ...feature, permissions: { ...feature.permissions, [action]: !feature.permissions[action] } };
        });
        // Toggle-only categories (Authentication) follow their flags; for every other category the
        // switch is independent: turning an action on/off never changes the left-menu switch.
        const enabled = TOGGLE_ONLY_CATEGORY_IDS.has(category.id)
          ? features.some((f) => Object.values(f.permissions).some(Boolean))
          : category.enabled;
        return { ...category, enabled, features };
      }),
    );
  }

  /**
   * Category header switch.
   * - Toggle-only category (Authentication): all flags follow the switch.
   * - Every other category (e.g. Course Management): flips ONLY the left-menu switch. The
   *   create / read / update / delete flags of its features are left untouched.
   */
  toggleCategory(categoryId: string): void {
    this._categories.update((categories) =>
      categories.map((category) => {
        if (category.id !== categoryId) return category;
        if (!TOGGLE_ONLY_CATEGORY_IDS.has(category.id)) {
          return { ...category, enabled: !category.enabled };
        }
        const next = !category.features.every((f) => Object.values(f.permissions).every(Boolean));
        const features = category.features.map((f) => ({
          ...f,
          permissions: { create: next, read: next, update: next, delete: next },
        }));
        return { ...category, enabled: next, features };
      }),
    );
  }

  hasAnyPermissionEnabled(): boolean {
    return this._categories().some((category) =>
      category.enabled ||
      category.features.some((feature) => Object.values(feature.permissions).some(Boolean)));
  }

  asPayloadPermissions(): PackagePermissionCategory[] {
    return this._categories();
  }
}