import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { gsap } from 'gsap';
import { SplitText } from 'gsap/SplitText';
import { finalize } from 'rxjs';
import { ContactService } from '../../services/contact.service';

gsap.registerPlugin(SplitText);

@Component({
  selector: 'app-contact-us',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './contact-us.html',
  styleUrl: './contact-us.css'
})
export class ContactUs {

  private readonly contactService = inject(ContactService);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly destroyRef = inject(DestroyRef);

  /** name@domain.tld: no spaces, no double dots, no leading/trailing dot or hyphen, TLD of 2+ letters. Keep in sync with ContactDto. */
  readonly emailPattern = String.raw`\s*[A-Za-z0-9_%+\-]+(\.[A-Za-z0-9_%+\-]+)*@([A-Za-z0-9]([A-Za-z0-9\-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}\s*`;

  contact = {
    name: '',
    email: '',
    message: ''
  };

  // signals: the view must refresh when the HTTP response arrives
  readonly sending = signal(false);
  readonly submitted = signal(false);
  readonly errorMessage = signal('');

  constructor() {
    this.animatePage();
    this.animateResult();
  }

  /** Entry animation, floating illustration and mouse parallax. */
  private animatePage(): void {
    afterNextRender(() => {
      const mm = gsap.matchMedia(this.host);

      mm.add('(prefers-reduced-motion: no-preference)', () => {
        const title = new SplitText(this.host.querySelector('.c-title'), { type: 'words,chars' });

        gsap
          .timeline({ defaults: { ease: 'power3.out' } })
          .from('.c-visual', { x: -120, rotationY: 35, scale: 0.85, autoAlpha: 0, transformPerspective: 900, duration: 1.1 })
          .from(
            title.chars,
            { y: 50, rotationX: -90, autoAlpha: 0, transformPerspective: 600, stagger: 0.04, duration: 0.6, ease: 'back.out(2)' },
            0.2,
          )
          .from('.c-text', { y: 24, autoAlpha: 0, duration: 0.6 }, '-=0.4')
          .from('.c-field', { x: 80, autoAlpha: 0, stagger: 0.12, duration: 0.7 }, '-=0.3')
          .from('.c-buttons', { y: 30, scale: 0.9, autoAlpha: 0, duration: 0.6, ease: 'back.out(1.8)' }, '-=0.3');

        // Illustration keeps floating
        gsap.to('.c-image', { y: -16, duration: 2.2, ease: 'sine.inOut', repeat: -1, yoyo: true });
      });

      mm.add('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)', () => {
        const visual = this.host.querySelector<HTMLElement>('.c-visual')!;
        const layer = this.host.querySelector<HTMLElement>('.c-parallax')!;

        const tilt = (x: number, y: number) =>
          gsap.to(layer, {
            x: x * 24,
            y: y * 18,
            rotationY: x * 10,
            rotationX: y * -10,
            transformPerspective: 900,
            duration: 0.5,
            overwrite: 'auto',
          });

        const move = (event: PointerEvent) => {
          const box = visual.getBoundingClientRect();
          tilt((event.clientX - box.left) / box.width - 0.5, (event.clientY - box.top) / box.height - 0.5);
        };
        const leave = () => tilt(0, 0);

        visual.addEventListener('pointermove', move);
        visual.addEventListener('pointerleave', leave);

        return () => {
          visual.removeEventListener('pointermove', move);
          visual.removeEventListener('pointerleave', leave);
        };
      });

      this.destroyRef.onDestroy(() => mm.revert());
    });
  }

  /** Success message pops in; on failure the form shakes. */
  private animateResult(): void {
    afterRenderEffect(() => {
      const sent = this.submitted();
      const failed = this.errorMessage();

      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
      }
      if (sent) {
        gsap.from(this.host.querySelector('.c-success'), { scale: 0.4, y: 20, autoAlpha: 0, duration: 0.7, ease: 'back.out(2.5)' });
      }
      if (failed) {
        gsap.fromTo(
          this.host.querySelector('form'),
          { x: -12 },
          { x: 0, duration: 0.6, ease: 'elastic.out(1, 0.25)', clearProps: 'transform' },
        );
      }
    });
  }

  onSubmit(form: NgForm): void {
    if (this.sending()) {
      return;
    }
    if (form.invalid) {
      form.control.markAllAsTouched();
      return;
    }

    this.sending.set(true);
    this.submitted.set(false);
    this.errorMessage.set('');

    this.contactService
      .submit({ ...this.contact })
      .pipe(finalize(() => this.sending.set(false)))
      .subscribe({
        next: () => {
          this.submitted.set(true);
          form.resetForm();
        },
        error: (error: HttpErrorResponse) => {
          // keep what the visitor typed so they can retry
          this.errorMessage.set(
            error.error?.message ?? 'Unable to send your details. Please try again later.'
          );
        }
      });
  }
}