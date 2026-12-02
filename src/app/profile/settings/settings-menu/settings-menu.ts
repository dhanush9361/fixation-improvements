import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { AuthService } from '../../../services/auth';
import { Subscription } from '../../../subscription-billing/subscription/subscription';
import { InvoiceSetup } from '../invoice-setup/invoice-setup';
import { TwoFaVerification } from '../two-fa-verification/two-fa-verification';

interface SettingsTab {
  id: string;
  label: string;
  /** false = placeholder tab ("Coming Soon"), not selectable yet */
  enabled: boolean;
  /** true = only the company admin sees this tab. */
  companyAdminOnly?: boolean;
}

const UNSAVED_CHANGES_MESSAGE = 'You have unsaved changes. Do you want to leave without saving?';

@Component({
  selector: 'app-settings-menu',
  imports: [TwoFaVerification, Subscription, InvoiceSetup],
  templateUrl: './settings-menu.html',
  styleUrl: './settings-menu.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
})
export class SettingsMenu {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  /** Present only while the Invoice Setup tab is open. */
  private readonly invoiceSetup = viewChild(InvoiceSetup);

  private readonly allTabs: SettingsTab[] = [
    { id: 'general', label: 'General Settings', enabled: true },
    { id: 'subscription', label: 'Subscription & Billing', enabled: true, companyAdminOnly: true },
    { id: 'invoice', label: 'Invoice Setup', enabled: true, companyAdminOnly: true },
  ];

  /** Subscription & Billing and Invoice Setup are for the company admin only (the API is ADMIN-only too). */
  readonly tabs = computed(() =>
    this.allTabs.filter((tab) => !tab.companyAdminOnly || this.auth.isCompanyAdmin()),
  );

  /** The open tab is kept in the URL (?tab=...), so a page refresh stays on the same tab. */
  readonly activeTab = signal<string>(this.initialTab());

  /** Position of the active tab - drives the sliding pill. */
  readonly activeIndex = computed(() =>
    Math.max(0, this.tabs().findIndex((tab) => tab.id === this.activeTab())),
  );

  selectTab(tab: SettingsTab): void {
    if (!tab.enabled || tab.id === this.activeTab() || !this.canLeave()) return;
    this.activeTab.set(tab.id);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: tab.id },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** Asks before unsaved Invoice Setup changes are lost (Back, sidebar links, other settings tabs). */
  canLeave(): boolean {
    // never hold the user back after logout / session expiry
    if (!this.auth.token() || !this.invoiceSetup()?.hasUnsavedChanges()) return true;
    return window.confirm(UNSAVED_CHANGES_MESSAGE);
  }

  /** Browser's own warning for refresh / closing the tab while there are unsaved changes. */
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.auth.token() && this.invoiceSetup()?.hasUnsavedChanges()) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  /** Only a tab this user may see can be opened from the URL. */
  private initialTab(): string {
    const requested = this.route.snapshot.queryParamMap.get('tab');
    return this.tabs().some((tab) => tab.id === requested && tab.enabled) ? requested! : 'general';
  }
}