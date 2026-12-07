import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { DomSanitizer, SafeUrl } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, map, startWith } from 'rxjs';

import { AuthService, FEATURE } from '../../services/auth';
import { CertificateTemplateService } from '../../services/certificate-template.service';
import {
  CERTIFICATE_ACCENTS,
  CERTIFICATE_BACKGROUNDS,
  CERTIFICATE_FONTS,
  CERTIFICATE_LOGO_POSITIONS,
  CERTIFICATE_TAGS,
  CERTIFICATE_VALIDITY_UNITS,
  CertificateBorder,
  CertificateFont,
  CertificateLogoPosition,
  CertificateTagDef,
  CertificateTagKey,
  CertificateTemplate,
  CertificateValidityUnit,
  DEFAULT_CERTIFICATE_TEMPLATE,
  MAX_VALIDITY_VALUE,
  expiryDate,
  tokenize,
} from '../certificate.model';

/** The form controls that hold text and can receive a tag. */
type TextControl =
  | 'title'
  | 'subtitle'
  | 'body'
  | 'footerNote'
  | 'dateText'
  | 'dateLabel'
  | 'signatoryName'
  | 'signatoryTitle';

type ImageKind = 'logo' | 'signature' | 'background';
type ViewMode = 'design' | 'preview';

const FIELD_LABELS: Record<TextControl, string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  body: 'Main text',
  footerNote: 'Footer note',
  dateText: 'Date',
  dateLabel: 'Date caption',
  signatoryName: 'Signatory name',
  signatoryTitle: 'Signatory designation',
};

const LOGO_JUSTIFY: Record<CertificateLogoPosition, string> = {
  left: 'justify-start',
  center: 'justify-center',
  right: 'justify-end',
};

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Pictures wider than this (in px) are shrunk after upload, so the saved template and the page stay light. */
const MAX_IMAGE_WIDTH: Record<ImageKind, number> = {
  logo: 600,
  signature: 600,
  background: 1600,
};

@Component({
  selector: 'app-certificate-designer',
  imports: [ReactiveFormsModule, NgTemplateOutlet],
  templateUrl: './certificate-designer.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CertificateDesigner {
  private readonly fb = inject(FormBuilder);
  private readonly store = inject(CertificateTemplateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);

  /**
   * Course mode: opened from Organize page -> Add Activity -> Certificate (route courses/:courseId/certificate).
   * The same screen then designs ONE course's certificate (design + validity); without a course id it designs the
   * organization's default design that every course without its own setup uses.
   */
  readonly courseId: number | null = Number(this.route.snapshot.paramMap.get('courseId')) || null;
  readonly courseMode = this.courseId !== null;
  readonly courseName = signal('');
  /** Course mode: true when the course has its own saved setup (false = it still uses the organization design). */
  readonly custom = signal(false);
  readonly confirmingRemove = signal(false);
  readonly removing = signal(false);

  /** The organization design needs no feature of its own here (its route is guarded); a course needs Course Certificate. */
  readonly canSave = computed(() => !this.courseMode || this.auth.can(FEATURE.COURSE_CERTIFICATE, 'update'));
  readonly canRemove = computed(
    () => this.courseMode && this.custom() && this.auth.can(FEATURE.COURSE_CERTIFICATE, 'delete'),
  );

  readonly validityUnits = CERTIFICATE_VALIDITY_UNITS;
  readonly maxValidity = MAX_VALIDITY_VALUE;

  readonly tags = CERTIFICATE_TAGS;
  readonly fonts = CERTIFICATE_FONTS;
  readonly accents = CERTIFICATE_ACCENTS;
  readonly backgrounds = CERTIFICATE_BACKGROUNDS;
  readonly logoPositions = CERTIFICATE_LOGO_POSITIONS;
  /** Shown in the help text (kept in code so Angular does not read the braces as an interpolation). */
  readonly exampleTag = '{{learner_name}}';

  /** The form starts with the default design; the saved design is loaded from the server right away (see loadTemplate). */
  private readonly initial: CertificateTemplate = DEFAULT_CERTIFICATE_TEMPLATE;

  readonly form = this.fb.nonNullable.group({
    title: [this.initial.title],
    subtitle: [this.initial.subtitle],
    body: [this.initial.body],
    footerNote: [this.initial.footerNote],
    dateText: [this.initial.dateText],
    dateLabel: [this.initial.dateLabel],
    signatoryName: [this.initial.signatoryName],
    signatoryTitle: [this.initial.signatoryTitle],
    accent: [this.initial.accent],
    background: [this.initial.background],
    font: [this.initial.font as CertificateFont],
    border: [this.initial.border as CertificateBorder],
    // Older saved templates have no logoPosition, so fall back to centre.
    logoPosition: [(this.initial.logoPosition ?? 'center') as CertificateLogoPosition],
    // Validity: when "expires" is off the certificate never expires (value / unit are then not saved).
    validityEnabled: [this.initial.validityValue !== null],
    validityValue: [this.initial.validityValue ?? 1],
    validityUnit: [(this.initial.validityUnit ?? 'YEARS') as CertificateValidityUnit],
    // Only used by the preview - never saved.
    sampleName: [''],
    sampleCourse: [''],
    sampleDate: [''],
  });

  readonly logo = signal<string | null>(this.initial.logo);
  readonly signature = signal<string | null>(this.initial.signature);
  readonly backgroundImage = signal<string | null>(this.initial.backgroundImage);

  /**
   * Safe versions of the logo / signature for <img [src]>. Angular's URL sanitizer rewrites
   * "data:image/svg+xml..." to "unsafe:...", so SVG pictures would not show. Only data:image/ values
   * (what the file picker and the server give us) are trusted, and an <img> never runs SVG scripts.
   * Computed signals keep the same SafeUrl object between change detections (no flicker / reload).
   */
  readonly logoSrc = computed(() => this.trustImage(this.logo()));
  readonly signatureSrc = computed(() => this.trustImage(this.signature()));

  readonly mode = signal<ViewMode>('design');
  readonly previewing = computed(() => this.mode() === 'preview');

  readonly activeControl = signal<TextControl>('body');
  readonly activeLabel = computed(() => FIELD_LABELS[this.activeControl()]);

  /** Loading the saved design from the server. */
  readonly loading = signal(true);
  /** Set when the saved design could not be loaded: saving is blocked so the default design can't overwrite it. */
  readonly loadError = signal<string | null>(null);
  readonly saving = signal(false);

  readonly toast = signal<{ kind: 'success' | 'error'; message: string } | null>(null);
  readonly uploadError = signal<string | null>(null);

  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private activeElement: HTMLInputElement | HTMLTextAreaElement | null = null;
  private caret: { start: number; end: number } | null = null;

  private readonly value = toSignal(
    this.form.valueChanges.pipe(
      map(() => this.form.getRawValue()),
      startWith(this.form.getRawValue()),
    ),
    { requireSync: true },
  );

  /** The template exactly as it will be saved. */
  readonly template = computed<CertificateTemplate>(() => {
    const v = this.value();
    return {
      title: v.title,
      subtitle: v.subtitle,
      body: v.body,
      footerNote: v.footerNote,
      dateText: v.dateText,
      dateLabel: v.dateLabel,
      signatoryName: v.signatoryName,
      signatoryTitle: v.signatoryTitle,
      accent: v.accent,
      background: v.background,
      backgroundImage: this.backgroundImage(),
      font: v.font,
      border: v.border,
      logo: this.logo(),
      logoPosition: v.logoPosition,
      signature: this.signature(),
      validityValue: v.validityEnabled ? this.validityNumber(v.validityValue) : null,
      validityUnit: v.validityEnabled ? v.validityUnit : null,
    };
  });

  /** The validity as the admin typed it, or null when it is not a whole number the server would accept. */
  private validityNumber(raw: unknown): number | null {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= MAX_VALIDITY_VALUE ? n : null;
  }

  /** The "Certificate expires" switch. */
  readonly validityOn = computed(() => this.value().validityEnabled);

  /** True when "expires" is on but the number is missing / not a whole number between 1 and the maximum. */
  readonly validityInvalid = computed(() => {
    const v = this.value();
    return v.validityEnabled && this.validityNumber(v.validityValue) === null;
  });

  /** Plain-words example under the validity fields, e.g. "A certificate issued today is valid until 7 Jun 2027." */
  readonly validityExample = computed(() => {
    const t = this.template();
    if (t.validityValue === null) return 'Certificates never expire.';
    const until = expiryDate(new Date(), t.validityValue, t.validityUnit);
    if (!until) return '';
    const text = until.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    return `A certificate issued today is valid until ${text}.`;
  });

  /** Each text split into plain / tag segments, ready for the preview. */
  readonly view = computed(() => {
    const t = this.template();
    return {
      title: tokenize(t.title),
      subtitle: tokenize(t.subtitle),
      bodyLines: t.body.split('\n').map((line) => tokenize(line)),
      footerNote: tokenize(t.footerNote),
      dateText: tokenize(t.dateText),
      dateLabel: tokenize(t.dateLabel),
      signatoryName: tokenize(t.signatoryName),
      signatoryTitle: tokenize(t.signatoryTitle),
    };
  });

  /** CSS value for the background picture ('none' when there is no picture). */
  readonly backgroundImageCss = computed(() => {
    const image = this.backgroundImage();
    return image ? `url("${image}")` : 'none';
  });

  readonly fontFamily = computed(
    () => this.fonts.find((f) => f.id === this.value().font)?.family ?? this.fonts[0].family,
  );

  readonly borderCss = computed(() => {
    const { border, accent } = this.value();
    if (border === 'double') return `1.1cqw double ${accent}`;
    if (border === 'single') return `0.35cqw solid ${accent}`;
    return 'none';
  });

  /** Tailwind justify class that puts the logo on the left, centre or right. */
  readonly logoJustify = computed(() => LOGO_JUSTIFY[this.value().logoPosition] ?? LOGO_JUSTIFY.center);

  private readonly sampleValues = computed<Record<CertificateTagKey, string>>(() => {
    const v = this.value();
    // Nothing is pre-filled: what the admin types is shown, an empty field shows the tag's name.
    const label = (key: CertificateTagKey) => CERTIFICATE_TAGS.find((t) => t.key === key)!.label;
    const sample = (key: CertificateTagKey) => CERTIFICATE_TAGS.find((t) => t.key === key)!.sample;
    return {
      learner_name: v.sampleName.trim() || label('learner_name'),
      course_name: v.sampleCourse.trim() || label('course_name'),
      completion_date: v.sampleDate.trim() || label('completion_date'),
      organization_name: sample('organization_name'),
      certificate_id: sample('certificate_id'),
    };
  });

  // ---------- fit the designer to the screen (large screens only) ----------

  private readonly root = viewChild<ElementRef<HTMLElement>>('root');

  /** Height in px that fills the screen from where the designer starts. null = natural height (small screens). */
  readonly fitHeight = signal<number | null>(null);

  private previousOverflow: { html: string; body: string } | null = null;

  constructor() {
    this.loadTemplate();
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.toastTimer);
      this.unlockPageScroll();
    });

    afterNextRender(() => {
      this.fitToScreen();
      const onResize = () => this.fitToScreen();
      window.addEventListener('resize', onResize);
      this.destroyRef.onDestroy(() => window.removeEventListener('resize', onResize));
    });
  }

  /**
   * On large screens the designer is exactly as tall as the space under the app header, and the browser's
   * own page scrollbar is switched off while this page is open (it is restored when the page is left).
   * Measuring is more reliable than a fixed rem value, because the layout above can change.
   */
  private fitToScreen(): void {
    const element = this.root()?.nativeElement;
    if (!element || !window.matchMedia('(min-width: 1280px)').matches) {
      this.fitHeight.set(null);
      this.unlockPageScroll();
      return;
    }
    this.lockPageScroll();
    window.scrollTo(0, 0);
    const top = element.getBoundingClientRect().top;
    this.fitHeight.set(Math.max(480, Math.floor(window.innerHeight - top)));
  }

  private lockPageScroll(): void {
    if (this.previousOverflow) return;
    const html = document.documentElement;
    const body = document.body;
    this.previousOverflow = { html: html.style.overflow, body: body.style.overflow };
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
  }

  private unlockPageScroll(): void {
    if (!this.previousOverflow) return;
    document.documentElement.style.overflow = this.previousOverflow.html;
    document.body.style.overflow = this.previousOverflow.body;
    this.previousOverflow = null;
  }

  // ---------- preview helpers ----------

  sampleValue(key: CertificateTagKey): string {
    return this.sampleValues()[key];
  }

  /**
   * Learner name and course name stand out on the certificate; the other tags look like normal text.
   * The learner name takes the accent colour only in Preview (in Design the chip colour is used).
   */
  emphasis(key: CertificateTagKey): string {
    switch (key) {
      case 'learner_name':
        return (
          'block text-[4.2cqw] font-bold leading-tight [overflow-wrap:anywhere]' +
          (this.previewing() ? ' text-[color:var(--accent)]' : '')
        );
      case 'course_name':
        return 'block text-[2.5cqw] font-bold leading-snug [overflow-wrap:anywhere]';
      default:
        return '';
    }
  }

  setMode(mode: ViewMode): void {
    this.mode.set(mode);
  }

  // ---------- tag insertion ----------

  /** Remembers which field the admin is in and where the cursor is, so a tag can be inserted there. */
  rememberField(name: TextControl, event: Event): void {
    const element = event.target as HTMLInputElement | HTMLTextAreaElement;
    this.activeControl.set(name);
    this.activeElement = element;
    this.caret = {
      start: element.selectionStart ?? element.value.length,
      end: element.selectionEnd ?? element.value.length,
    };
  }

  insertTag(tag: CertificateTagDef): void {
    const name = this.activeControl();
    if (name === 'title') return;
    const control = this.form.controls[name];
    const text = control.value;
    const marker = `{{${tag.key}}}`;
    const start = Math.min(this.caret?.start ?? text.length, text.length);
    const end = Math.min(this.caret?.end ?? text.length, text.length);

    control.setValue(text.slice(0, start) + marker + text.slice(end));
    control.markAsDirty();

    const position = start + marker.length;
    this.caret = { start: position, end: position };
    const element = this.activeElement;
    if (element) {
      element.focus();
      element.setSelectionRange(position, position);
    }
  }

  // ---------- input restrictions (English letters and spaces only) ----------

  /** Title: English letters and spaces only (no tags are allowed in the title). */
  restrictTitle(event: Event): void {
    this.restrictEnglish('title', event, false);
  }

  /** Subtitle: English letters and spaces only, but {{tags}} are kept. */
  restrictSubtitle(event: Event): void {
    this.restrictEnglish('subtitle', event, true);
  }

  private restrictEnglish(name: 'title' | 'subtitle', event: Event, keepTags: boolean): void {
    const input = event.target as HTMLInputElement;
    const value = input.value;
    const cursor = input.selectionStart ?? value.length;

    const filtered = this.filterEnglish(value, keepTags);
    if (filtered === value) return;

    const filteredCursor = Math.min(this.filterEnglish(value.slice(0, cursor), keepTags).length, filtered.length);

    input.value = filtered;
    this.form.controls[name].setValue(filtered);
    this.form.controls[name].markAsDirty();
    input.setSelectionRange(filteredCursor, filteredCursor);
  }

  private filterEnglish(value: string, keepTags: boolean): string {
    const clean = (text: string) => text.replace(/[^a-zA-Z ]/g, '');
    if (!keepTags) {
      return clean(value).replace(/ {2,}/g, ' ');
    }
    // split() with a capture group puts the tags at the odd indexes: keep them, clean the rest.
    return value
      .split(/(\{\{[a-z_]+\}\})/g)
      .map((part, index) => (index % 2 === 1 ? part : clean(part)))
      .join('')
      .replace(/ {2,}/g, ' ');
  }

  /** Main text: the first line (the learner name line) may only have English letters, spaces and the learner_name tag. */
  restrictLearnerName(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    const value = textarea.value;
    const firstLineEnd = value.indexOf('\n');
    const lineEnd = firstLineEnd === -1 ? value.length : firstLineEnd;
    const firstLine = value.slice(0, lineEnd);
    const filteredFirstLine = this.filterLearnerName(firstLine);
    if (filteredFirstLine === firstLine) return;

    const selectionStart = textarea.selectionStart ?? value.length;
    const filteredPrefix =
      selectionStart <= lineEnd
        ? this.filterLearnerName(firstLine.slice(0, selectionStart))
        : filteredFirstLine + value.slice(lineEnd, selectionStart);
    const filteredValue = filteredFirstLine + value.slice(lineEnd);

    textarea.value = filteredValue;
    this.form.controls.body.setValue(filteredValue);
    this.form.controls.body.markAsDirty();
    textarea.setSelectionRange(filteredPrefix.length, filteredPrefix.length);
  }

  private filterLearnerName(value: string): string {
    return value
      .replace(/\{\{learner_name\}\}/gi, '\u0000')
      .replace(/[^a-z ]/gi, '')
      .replace(/\u0000/g, '{{learner_name}}');
  }

  // ---------- images ----------

  onImagePicked(kind: ImageKind, event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // lets the same file be picked again later
    if (!file) return;

    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      this.uploadError.set('Please choose a PNG, JPG, WebP or SVG image.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      this.uploadError.set('That image is larger than 2 MB. Please choose a smaller one.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      if (!result) return;
      this.downscale(result, file.type, MAX_IMAGE_WIDTH[kind]).then((finalImage) => {
        this.imageSignal(kind).set(finalImage);
        this.uploadError.set(null);
      });
    };
    reader.onerror = () => this.uploadError.set('The image could not be read. Please try another file.');
    reader.readAsDataURL(file);
  }

  removeImage(kind: ImageKind): void {
    this.imageSignal(kind).set(null);
    this.uploadError.set(null);
  }

  private imageSignal(kind: ImageKind) {
    switch (kind) {
      case 'logo':
        return this.logo;
      case 'signature':
        return this.signature;
      case 'background':
        return this.backgroundImage;
    }
  }

  /**
   * Shrinks a big picture so the page and the saved template stay light. SVG is left as it is (it is vector),
   * and so is any picture that is already small enough or that cannot be redrawn. Never rejects.
   */
  private downscale(dataUrl: string, type: string, maxWidth: number): Promise<string> {
    if (type === 'image/svg+xml') return Promise.resolve(dataUrl);

    return new Promise<string>((resolve) => {
      const img = new Image();
      img.onload = () => {
        if (!img.width || img.width <= maxWidth) {
          resolve(dataUrl);
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = maxWidth;
        canvas.height = Math.max(1, Math.round((img.height * maxWidth) / img.width));
        const context = canvas.getContext('2d');
        if (!context) {
          resolve(dataUrl);
          return;
        }
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        // PNG stays PNG (keeps the transparent signature), JPEG and WebP keep their type.
        const outType = type === 'image/jpeg' || type === 'image/webp' ? type : 'image/png';
        try {
          const smaller = canvas.toDataURL(outType, 0.9);
          resolve(smaller.length < dataUrl.length ? smaller : dataUrl);
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  /** Marks a data:image/ picture as safe for <img [src]>; anything else is not shown. */
  private trustImage(value: string | null): SafeUrl | null {
    if (!value || !value.startsWith('data:image/')) return null;
    return this.sanitizer.bypassSecurityTrustUrl(value);
  }

  // ---------- load from the server ----------

  /** Fetches the saved design of this organization (the default design when none was saved yet). */
  loadTemplate(): void {
    this.loading.set(true);
    this.loadError.set(null);
    if (this.courseId !== null) {
      this.store
        .loadForCourse(this.courseId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (setup) => {
            this.courseName.set(setup.courseName);
            this.custom.set(setup.custom);
            this.applyTemplate(setup.template);
            this.form.markAsPristine();
            this.loading.set(false);
          },
          error: (error) => {
            this.loading.set(false);
            this.loadError.set(this.messageOf(error, 'The course certificate could not be loaded.'));
          },
        });
      return;
    }
    this.store
      .load()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (template) => {
          this.applyTemplate(template);
          this.form.markAsPristine();
          this.loading.set(false);
        },
        error: (error) => {
          this.loading.set(false);
          this.loadError.set(this.messageOf(error, 'The saved certificate template could not be loaded.'));
        },
      });
  }

  /** Puts a design on screen: the form fields and the three pictures. */
  private applyTemplate(d: CertificateTemplate): void {
    this.form.patchValue({
      title: d.title,
      subtitle: d.subtitle,
      body: d.body,
      footerNote: d.footerNote,
      dateText: d.dateText,
      dateLabel: d.dateLabel,
      signatoryName: d.signatoryName,
      signatoryTitle: d.signatoryTitle,
      accent: d.accent,
      background: d.background,
      font: d.font,
      border: d.border,
      logoPosition: d.logoPosition,
      validityEnabled: d.validityValue !== null,
      validityValue: d.validityValue ?? 1,
      validityUnit: d.validityUnit ?? 'YEARS',
    });
    this.logo.set(d.logo);
    this.signature.set(d.signature);
    this.backgroundImage.set(d.backgroundImage);
    this.uploadError.set(null);
  }

  // ---------- reset ----------

  /** Back to the blank default design. Nothing is saved until the admin clicks Save. */
  reset(): void {
    this.applyTemplate(DEFAULT_CERTIFICATE_TEMPLATE);
    this.form.markAsDirty();
    this.flash('success', 'Design reset. Click Save template to keep it.');
  }

  // ---------- save ----------

  save(): void {
    if (this.saving() || this.loading() || this.loadError() || !this.canSave()) return;

    // The title may only have English letters and spaces.
    const title = this.form.controls.title.value.trim();
    if (!/^[A-Za-z ]+$/.test(title)) {
      this.flash('error', 'Title must contain English letters only.');
      return;
    }

    if (this.validityInvalid()) {
      this.flash('error', `Enter a whole number from 1 to ${MAX_VALIDITY_VALUE} for the validity.`);
      return;
    }

    this.saving.set(true);

    // the course and the organization endpoints answer with different shapes; only success / failure matters here
    const request$: Observable<unknown> =
      this.courseId !== null
        ? this.store.saveForCourse(this.courseId, this.template())
        : this.store.save(this.template());

    request$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.form.markAsPristine();
          if (this.courseMode) this.custom.set(true);
          this.flash(
            'success',
            this.courseMode ? 'Course certificate saved successfully!' : 'Certificate Template Saved Successfully!',
          );
        },
        error: (error) => {
          this.saving.set(false);
          this.flash(
            'error',
            error?.status === 413
              ? 'The template is too large. Try smaller logo / signature images.'
              : this.messageOf(error, 'The template could not be saved. Please try again.'),
          );
        },
      });
  }

  // ---------- course mode: remove the course's own setup / go back ----------

  /** Removes this course's own certificate: it uses the organization design and validity again. */
  removeCourseCertificate(): void {
    if (this.courseId === null || this.removing() || !this.canRemove()) return;
    this.removing.set(true);
    this.store
      .resetForCourse(this.courseId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (setup) => {
          this.removing.set(false);
          this.confirmingRemove.set(false);
          this.custom.set(setup.custom);
          this.applyTemplate(setup.template);
          this.form.markAsPristine();
          this.flash('success', 'Course certificate removed. The organization design is used again.');
        },
        error: (error) => {
          this.removing.set(false);
          this.confirmingRemove.set(false);
          this.flash('error', this.messageOf(error, 'The course certificate could not be removed. Please try again.'));
        },
      });
  }

  /** Back to the Organize page of this course. */
  goBack(): void {
    if (this.courseId !== null) {
      void this.router.navigate(['/admin-dashboard/courses', this.courseId, 'organize']);
    }
  }

  /** The message the server sent (it explains what is wrong), or a fallback. */
  private messageOf(error: { error?: { message?: string } } | undefined, fallback: string): string {
    return error?.error?.message || fallback;
  }

  private flash(kind: 'success' | 'error', message: string): void {
    clearTimeout(this.toastTimer);
    this.toast.set({ kind, message });
    this.toastTimer = setTimeout(() => this.toast.set(null), 4000);
  }
}