import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth';
import { CheckoutService } from '../../services/checkout.service';
import { PackageRecord, PackageService } from '../../services/package.service';

const PAYMENT_PATH = '/admin-dashboard/subscription/payment';

type Plan = {
  id: number;
  name: string;
  price: number;
  billingCycle: string;
  description: string;
  features: string[];
  highlighted: boolean;
};

@Component({
  selector: 'app-plans',
  imports: [CommonModule],
  templateUrl: './plans.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Plans implements OnInit {
  private readonly packageService = inject(PackageService);
  private readonly auth = inject(AuthService);
  private readonly checkout = inject(CheckoutService);
  private readonly router = inject(Router);

  readonly selectedBilling = signal<'monthly' | 'yearly'>('monthly');
  readonly loading = signal(true);
  readonly errorMessage = signal('');
  readonly buyMessage = signal('');

  private readonly packages = signal<PackageRecord[]>([]);

  /** Published plans of the selected billing cycle. */
  readonly plans = computed<Plan[]>(() => {
    const cycle = this.selectedBilling() === 'monthly' ? 'Monthly' : 'Yearly';
    return this.packages()
      .filter((item) => item.billingCycle === cycle)
      .map((item, index) => this.mapPackage(item, index));
  });

  ngOnInit(): void {
    this.loadPlans();
  }

  loadPlans(): void {
    this.loading.set(true);
    this.errorMessage.set('');

    this.packageService.listPublicPlans().subscribe({
      next: (packages) => {
        this.packages.set(packages);
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('Unable to load plans. Please try again later.');
        this.loading.set(false);
      },
    });
  }

  private mapPackage(item: PackageRecord, index: number): Plan {
    const features = (item.permissions ?? [])
      .filter((category) => category.enabled)
      .flatMap((category) =>
        category.features
          .filter((feature) => Object.values(feature.permissions).some(Boolean))
          .map((feature) => feature.name),
      );

    return {
      id: item.id,
      name: item.name,
      price: item.price,
      billingCycle: item.billingCycle,
      description: item.description ?? '',
      features: [
        ...features,
        `User Limit: ${item.userLimit}`,
        `Storage Limit: ${item.storageLimit ?? 'Unlimited'}`,
      ],
      highlighted: index === 2,
    };
  }

  selectBilling(type: 'monthly' | 'yearly'): void {
    this.selectedBilling.set(type);
    this.buyMessage.set('');
  }

  /**
   * Visitor -> Sign Up (the plan id travels in the URL) -> Payment.
   * Logged-in company admin -> straight to Payment. The package is assigned only after payment.
   */
  buyPlan(plan: Plan): void {
    this.buyMessage.set('');
    if (!this.auth.user()) {
      void this.router.navigate(['/auth'], { queryParams: { plan: plan.id } });
      return;
    }
    if (!this.auth.isCompanyAdmin()) {
      this.buyMessage.set('Only a company admin account can buy a plan.');
      return;
    }
    this.checkout.start(plan.id);
    void this.router.navigate([PAYMENT_PATH]);
  }
}
