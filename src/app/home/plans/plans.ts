import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { AuthService } from '../../services/auth';
import { CheckoutService } from '../../services/checkout.service';
import { PackageRecord, PackageService } from '../../services/package.service';

gsap.registerPlugin(ScrollTrigger);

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
  styleUrl: './plans.css',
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

  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.animatePage();
    this.animateToggle();
    this.animateCards();
  }

  /** Heading, toggle and payment / QR section. */
  private animatePage(): void {
    afterNextRender(() => {
      const mm = gsap.matchMedia(this.host);

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap
          .timeline({ defaults: { ease: 'power3.out' } })
          .from('.plan-title', { y: 40, rotationX: -70, autoAlpha: 0, transformPerspective: 700, duration: 0.8 })
          .from('.plan-toggle', { scale: 0.6, autoAlpha: 0, ease: 'back.out(2)', duration: 0.5 }, '-=0.4');

        // Payment heading + QR: replays each time the section scrolls into view
        gsap
          .timeline({
            scrollTrigger: { trigger: '.plan-qr', start: 'top 85%', toggleActions: 'play none none reset' },
          })
          .from('.qr-word', {
            y: 40,
            rotationX: -90,
            autoAlpha: 0,
            transformPerspective: 600,
            duration: 0.6,
            stagger: 0.08,
            ease: 'back.out(1.7)',
          })
          .from(
            '.qr-frame',
            {
              scale: 0.3,
              rotationY: 180,
              autoAlpha: 0,
              transformPerspective: 800,
              duration: 1,
              ease: 'back.out(1.5)',
            },
            '-=0.3',
          );

        // Always running: QR floats and a scan line moves up and down
        gsap.to('.qr-float', { y: -10, duration: 1.6, ease: 'sine.inOut', repeat: -1, yoyo: true });
        gsap.to('.qr-scan', { y: 151, duration: 1.8, ease: 'sine.inOut', repeat: -1, yoyo: true });
      });

      this.destroyRef.onDestroy(() => mm.revert());
    });
  }

  /** Elastic sliding pill for Monthly / Yearly. */
  private animateToggle(): void {
    let first = true;

    afterRenderEffect(() => {
      const xPercent = this.selectedBilling() === 'yearly' ? 100 : 0;
      const pill = this.host.querySelector('.toggle-pill');
      const still = first || matchMedia('(prefers-reduced-motion: reduce)').matches;
      first = false;

      gsap.to(pill, { xPercent, duration: still ? 0 : 0.8, ease: 'elastic.out(1, 0.6)', overwrite: 'auto' });
      if (!still) {
        gsap.fromTo(pill, { scaleY: 0.7 }, { scaleY: 1, duration: 0.6, ease: 'elastic.out(1, 0.4)' });
      }
    });
  }

  /** 3D entry, scroll fade and mouse tilt. Re-runs whenever the plan list changes. */
  private animateCards(): void {
    afterRenderEffect((onCleanup) => {
      this.plans();
      if (this.loading() || this.errorMessage()) {
        return;
      }

      const mm = gsap.matchMedia(this.host);

      mm.add(
        {
          motion: '(prefers-reduced-motion: no-preference)',
          mouse: '(hover: hover) and (pointer: fine)',
        },
        (context) => {
          const { motion, mouse } = context.conditions as { motion: boolean; mouse: boolean };
          if (!motion) {
            return;
          }

          const removers: (() => void)[] = [];

          gsap.utils.toArray<HTMLElement>('.plan-wrap', this.host).forEach((wrap, i) => {
            const card = wrap.querySelector<HTMLElement>('.plan-card')!;
            const entry = { trigger: wrap, start: 'top 92%', once: true };
            const delay = (i % 3) * 0.15;

            // 1. Flip in
            gsap.from(card, {
              y: 90,
              rotationY: -45,
              rotationX: 20,
              scale: 0.85,
              autoAlpha: 0,
              duration: 1,
              delay,
              ease: 'power3.out',
              scrollTrigger: entry,
            });

            gsap.from(card.querySelectorAll('.plan-feature'), {
              x: -16,
              autoAlpha: 0,
              duration: 0.35,
              stagger: 0.04,
              delay: delay + 0.4,
              scrollTrigger: entry,
            });

            // 2. Soft fade while scrolling past (no 3D tilt, so the card shape stays the same)
            gsap.to(wrap, {
              scale: 0.97,
              opacity: 0.75,
              ease: 'none',
              scrollTrigger: { trigger: wrap, start: 'top top', end: 'bottom top', scrub: 0.6 },
            });

            // 3. Card follows the mouse (desktop only)
            if (mouse) {
              const tilt = (rotationY: number, rotationX: number, y: number) =>
                gsap.to(card, { rotationY, rotationX, y, duration: 0.4, ease: 'power2.out', overwrite: 'auto' });

              const move = (event: PointerEvent) => {
                const box = wrap.getBoundingClientRect();
                const px = (event.clientX - box.left) / box.width - 0.5;
                const py = (event.clientY - box.top) / box.height - 0.5;
                tilt(px * 14, py * -14, -8);
              };
              const leave = () => tilt(0, 0, 0);

              wrap.addEventListener('pointermove', move);
              wrap.addEventListener('pointerleave', leave);
              removers.push(() => {
                wrap.removeEventListener('pointermove', move);
                wrap.removeEventListener('pointerleave', leave);
              });
            }
          });

          ScrollTrigger.refresh();
          return () => removers.forEach((remove) => remove());
        },
      );

      onCleanup(() => mm.revert());
    });
  }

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