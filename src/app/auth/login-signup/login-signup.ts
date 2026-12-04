import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterNextRender,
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
import { ActivatedRoute, Router } from '@angular/router';
import { TimeoutError, finalize, timeout } from 'rxjs';
import { AuthService, TwoFactorChallenge } from '../../services/auth';
import { CheckoutService } from '../../services/checkout.service';
import { PackageRecord, PackageService } from '../../services/package.service';
import { PendingSignupService } from '../../services/pending-signup.service';
import { homeRouteFor } from '../../guards/role.guard';
import { InviteService, getInviteErrorMessage } from '../../services/invite.service';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';

/* -------------------------------------------------------------------------- */
/*  Constants (single source of truth - used by both TS and template)         */
/* -------------------------------------------------------------------------- */

const LIMITS = {
  name: 50,
  signupEmail: 100,
  loginEmail: 254,
  passwordMin: 8,
  passwordMax: 16,
  phoneInput: 14,
} as const;

const NAME_PATTERN = /^[A-Za-z]+$/;
const STRONG_PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/;
// Defensive client-side check only - the server is the real authority on token validity.
const INVITE_TOKEN_PATTERN = /^\S{8,512}$/;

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

const COUNTRY_CODES = Object.keys(PHONE_LENGTHS_BY_COUNTRY_CODE);

// Forgot-password settings (moved here from the old standalone page)
const RESEND_COOLDOWN_SECONDS = 30;
const OTP_LENGTH = 6;
const REQUEST_TIMEOUT_MS = 15000;

type SignupField =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'countryCode'
  | 'phoneNumber'
  | 'password'
  | 'confirmPassword'
  | 'acceptTerms';

type SectionId = 'signup' | 'login' | 'forgot';

/** Logged-in company admin (inside the dashboard). */
const PAYMENT_PATH = '/admin-dashboard/subscription/payment';
/** New visitor: standalone page, no dashboard, account not created yet. */
const SIGNUP_PAYMENT_PATH = '/signup/payment';

const REQUIRED_MESSAGES: Readonly<Record<SignupField, string>> = {
  firstName: 'First Name is required.',
  lastName: 'Last Name is required.',
  email: 'Email ID is required.',
  countryCode: 'Country Code is required.',
  phoneNumber: 'Phone Number is required.',
  password: 'Password is required.',
  confirmPassword: 'Confirm Password is required.',
  acceptTerms: 'Please accept the Terms & Conditions.',
};

const INVALID_INVITE_MESSAGE =
  'This invite link is invalid or has expired. Please ask your admin to resend it.';

// NEW - allow-listed backend messages for a 403 on login (package-based access).
// Must match LoginService.NO_PACKAGE_MESSAGE / LOGIN_ACCESS_DENIED_MESSAGE exactly.
// Any other backend text is NOT echoed (OWASP: avoid information disclosure).
const NO_PACKAGE_MESSAGE =
  'No package is assigned to your account. Please contact your administrator.';
const LOGIN_ACCESS_DENIED_MESSAGE =
  'Login access is not available for your package. Please contact your administrator.';
const PACKAGE_LOGIN_MESSAGES: ReadonlySet<string> = new Set([
  NO_PACKAGE_MESSAGE,
  LOGIN_ACCESS_DENIED_MESSAGE,
]);

/* -------------------------------------------------------------------------- */
/*  Pure helpers / validators (no `this` binding issues, easy to unit test)   */
/* -------------------------------------------------------------------------- */

const passwordsMatchValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const password = group.get('password')?.value;
  const confirmation = group.get('confirmPassword')?.value;
  return password && confirmation && password !== confirmation ? { passwordsMismatch: true } : null;
};

const passwordDiffersFromEmailValidator: ValidatorFn = (
  group: AbstractControl,
): ValidationErrors | null => {
  const email = String(group.get('email')?.value ?? '').toLowerCase();
  const password = String(group.get('password')?.value ?? '').toLowerCase();
  return email && password && email === password ? { passwordMatchesEmail: true } : null;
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

const isNetworkOrServerError = (error: HttpErrorResponse): boolean =>
  error.status === 0 || error.status >= 500;

/**
 * Only surfaces a backend message when it is a short plain string.
 * Rendered via Angular interpolation, so it is always HTML-escaped (XSS-safe).
 */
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
  selector: 'app-login-signup',
  imports: [ReactiveFormsModule, NgTemplateOutlet],
  templateUrl: './login-signup.html',
  styleUrl: './login-signup.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginSignup {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly inviteService = inject(InviteService);
  private readonly packagesApi = inject(PackageService);
  private readonly checkout = inject(CheckoutService);
  private readonly pendingSignup = inject(PendingSignupService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private cooldownTimer: ReturnType<typeof setInterval> | undefined;

  /* ---- Template-facing constants ---- */
  protected readonly limits = LIMITS;
  protected readonly countryCodes = COUNTRY_CODES;

  /* ---- UI state (signals => OnPush-safe, async updates re-render automatically) ---- */
  protected readonly showSignupPassword = signal(false);
  protected readonly showSignupConfirmPassword = signal(false);
  protected readonly showLoginPassword = signal(false);

  protected readonly submitting = signal(false);
  protected readonly signupCompleted = signal(false);
  protected readonly signupError = signal('');
  protected readonly emailTaken = signal(false);

  protected readonly loggingIn = signal(false);
  protected readonly loginError = signal('');

  /* ---- 2FA (e-mail OTP) step of login ---- */
  /** Set after a correct password on an account with 2FA on; the OTP form replaces the password form. */
  protected readonly twoFactor = signal<TwoFactorChallenge | null>(null);
  protected readonly otpVerifying = signal(false);
  protected readonly otpResending = signal(false);
  protected readonly otpError = signal('');
  protected readonly otpResendCooldown = signal(0);
  protected readonly otpLength = OTP_LENGTH;
  private otpCooldownTimer: ReturnType<typeof setInterval> | undefined;

  /* ---- Forgot-password state ---- */
  protected readonly forgotSubmitting = signal(false);
  protected readonly forgotCompleted = signal(false);
  protected readonly forgotError = signal('');
  protected readonly forgotSubmitted = signal(false);
  protected readonly resendCooldown = signal(0);

  /* ---- Website "Buy Plan" (?plan=ID): after signup / login the user goes to Payment ---- */
  private readonly planId = signal<number | null>(null);
  protected readonly chosenPlan = signal<PackageRecord | null>(null);
  protected readonly planError = signal('');

  /* ---- Invite-signup state ---- */
  protected readonly inviteToken = signal<string | null>(null);
  protected readonly inviteRoleName = signal('');
  protected readonly inviteLoading = signal(false);
  protected readonly inviteError = signal('');

  protected readonly loginForm = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, strictEmailValidator, Validators.maxLength(LIMITS.loginEmail)],
    }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.minLength(LIMITS.passwordMin),
        Validators.maxLength(LIMITS.passwordMax),
      ],
    }),
    rememberMe: new FormControl(false, { nonNullable: true }),
  });

  protected readonly otpForm = new FormGroup({
    otp: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^\d{6}$/)],
    }),
  });

  protected readonly forgotForm = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, strictEmailValidator, Validators.maxLength(254)],
    }),
  });

  protected readonly signupForm = new FormGroup(
    {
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
        validators: [
          Validators.required,
          strictEmailValidator,
          Validators.maxLength(LIMITS.signupEmail),
        ],
      }),
      countryCode: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required],
      }),
      phoneNumber: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, phoneNumberValidator],
      }),
      password: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.minLength(LIMITS.passwordMin),
          Validators.maxLength(LIMITS.passwordMax),
          Validators.pattern(STRONG_PASSWORD_PATTERN),
        ],
      }),
      confirmPassword: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required],
      }),
      acceptTerms: new FormControl(false, {
        nonNullable: true,
        validators: [Validators.requiredTrue],
      }),
    },
    { validators: [passwordsMatchValidator, passwordDiffersFromEmailValidator] },
  );

  protected get signupControls() {
    return this.signupForm.controls;
  }

  constructor() {
    // Phone length rules depend on the selected country code.
    this.signupForm.controls.countryCode.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.signupForm.controls.phoneNumber.updateValueAndValidity());

    // Any edit to the email clears the stale "already exists" server error.
    this.signupForm.controls.email.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.emailTaken.set(false));

    // Editing the forgot-password email clears stale server state.
    this.forgotForm.controls.email.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      const emailControl = this.forgotForm.controls.email;
      if (emailControl.hasError('emailNotRegistered')) {
        const { emailNotRegistered: _, ...remainingErrors } = emailControl.errors ?? {};
        emailControl.setErrors(Object.keys(remainingErrors).length ? remainingErrors : null);
      }
      this.forgotError.set('');
      this.forgotCompleted.set(false);
    });

    this.destroyRef.onDestroy(() => {
      clearInterval(this.cooldownTimer);
      clearInterval(this.otpCooldownTimer);
    });

    afterNextRender(() => this.initialiseFromRoute());
  }

  /* ------------------------------------------------------------------------ */
  /*  Template helpers                                                        */
  /* ------------------------------------------------------------------------ */

  protected toggleSignupPassword(): void {
    this.showSignupPassword.update((visible) => !visible);
  }

  protected toggleSignupConfirmPassword(): void {
    this.showSignupConfirmPassword.update((visible) => !visible);
  }

  protected toggleLoginPassword(): void {
    this.showLoginPassword.update((visible) => !visible);
  }

  protected scrollTo(sectionId: SectionId, behavior: ScrollBehavior = 'smooth'): void {
    this.document.getElementById(sectionId)?.scrollIntoView({ behavior, block: 'start' });
  }

  protected fieldError(field: SignupField): string {
    if (field === 'email' && this.emailTaken()) return 'Email ID already exists.';

    const control = this.signupForm.controls[field];
    const errors = control.errors;
    if (!control.touched || !errors) return '';

    if (errors['required']) return REQUIRED_MESSAGES[field];

    switch (field) {
      case 'firstName':
      case 'lastName': {
        const label = field === 'firstName' ? 'First Name' : 'Last Name';
        if (errors['minlength']) return `${label} must be between 2 and ${LIMITS.name} characters.`;
        if (errors['maxlength']) return `${label} must not exceed ${LIMITS.name} characters.`;
        if (errors['pattern']) return `${label} must contain only letters.`;
        return '';
      }
      case 'email':
        if (errors['maxlength']) return `Email ID must not exceed ${LIMITS.signupEmail} characters.`;
        return 'Enter a valid email address (e.g. name@example.com).';
      case 'phoneNumber':
        if (errors['phoneFormat']) return 'Enter a valid phone number.';
        if (errors['phoneLength']) {
          return 'Enter a phone number with a valid length for the selected country code.';
        }
        return '';
      case 'password':
        if (errors['minlength'] || errors['maxlength']) {
          return `Password must be between ${LIMITS.passwordMin} and ${LIMITS.passwordMax} characters.`;
        }
        if (errors['pattern']) {
          return 'Passwords Must include uppercase, lowercase, number, and special character.';
        }
        return '';
      default:
        return '';
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Signup                                                                  */
  /* ------------------------------------------------------------------------ */

  protected submitSignup(): void {
    this.signupForm.markAllAsTouched();
    if (this.signupForm.invalid || this.submitting()) return;

    this.submitting.set(true);
    this.signupCompleted.set(false);
    this.signupError.set('');

    // getRawValue() so the disabled (invite-locked) email is included.
    const value = this.signupForm.getRawValue();
    const payload = {
      firstName: value.firstName.trim(),
      lastName: value.lastName.trim(),
      countryCode: value.countryCode,
      phoneNumber: value.phoneNumber.trim(),
      password: value.password, // never trim / log passwords
      confirmPassword: value.confirmPassword,
      acceptTerms: value.acceptTerms,
    };

    const token = this.inviteToken();
    if (token) {
      this.inviteService
        .accept(token, payload)
        .pipe(
          finalize(() => this.submitting.set(false)),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe({
          next: () => this.onSignupSuccess(),
          error: (error: HttpErrorResponse) =>
            this.signupError.set(
              getInviteErrorMessage(error, 'Unable to complete signup. Please try again.'),
            ),
        });
      return;
    }

    const account = { ...payload, email: value.email.trim().toLowerCase() };
    const planId = this.planId();
    // With a plan: only check the details now. The account is created on the Payment page.
    const request =
      planId === null ? this.auth.register(account) : this.auth.validateSignup(account);
    request
      .pipe(
        finalize(() => this.submitting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          if (planId === null) {
            this.onSignupSuccess();
            return;
          }
          this.pendingSignup.pending.set({ account, planId });
          this.checkout.start(planId);
          void this.router.navigate([SIGNUP_PAYMENT_PATH]);
        },
        error: (error: HttpErrorResponse) => this.onRegisterError(error),
      });
  }

  private onRegisterError(error: HttpErrorResponse): void {
    if (isNetworkOrServerError(error)) {
      this.signupError.set('Unable to create an account. Please try again later.');
      return;
    }

    const rawMessage = String(error?.error?.message ?? '');
    if (error.status === 409 || /email(?: id)?.*(?:already exists|registered|taken)/i.test(rawMessage)) {
      this.signupForm.controls.email.markAsTouched();
      this.emailTaken.set(true);
      return;
    }

    this.signupError.set(safeServerMessage(error, 'Account creation failed. Please try again.'));
  }

  private goAfterLogin(user: Parameters<typeof homeRouteFor>[0] & { companyAdmin?: boolean }): void {
    const planId = this.planId();
    if (planId !== null && user?.companyAdmin) {
      this.checkout.start(planId);
      void this.router.navigate([PAYMENT_PATH]);
      return;
    }
    void this.router.navigate([homeRouteFor(user)]);
  }

  private onSignupSuccess(): void {
    this.signupCompleted.set(true);
    this.clearInviteState();
    this.signupForm.reset();

    void this.router
      .navigate(['/auth'], { queryParams: { view: 'login' }, replaceUrl: true })
      .then(() => this.scrollTo('login'));
  }

  /* ------------------------------------------------------------------------ */
  /*  Invite flow                                                             */
  /* ------------------------------------------------------------------------ */

  private initialiseFromRoute(): void {
    const params = this.route.snapshot.queryParamMap;
    const token = params.get('invite');

    if (token) {
      this.loadInvite(token);
      requestAnimationFrame(() => this.scrollTo('signup', 'auto'));
      return;
    }

    const planId = Number(params.get('plan'));
    this.loadChosenPlan(planId);
    // Came back from Payment: keep what was typed.
    const pending = this.pendingSignup.pending();
    if (pending && pending.planId === planId) this.signupForm.patchValue(pending.account);
    if (params.get('registered')) this.signupCompleted.set(true);

    const view = params.get('view');
    if (view === 'login' || view === 'forgot') {
      requestAnimationFrame(() => this.scrollTo(view, 'auto'));
    }
  }

  /** Reads the plan picked on the website. Only a published plan is kept. */
  private loadChosenPlan(id: number): void {
    if (!Number.isInteger(id) || id <= 0) return;
    this.planId.set(id);

    this.packagesApi
      .listPublicPlans()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (plans) => {
          const plan = plans.find((item) => item.id === id) ?? null;
          this.chosenPlan.set(plan);
          if (!plan) {
            this.planId.set(null);
            this.planError.set('The selected plan is no longer available.');
          }
        },
        // Keep the id: the Payment page loads and checks the plan again.
        error: () => this.chosenPlan.set(null),
      });
  }

  /** Fetches invite details, locks the email field and shows the role banner. */
  private loadInvite(token: string): void {
    if (!INVITE_TOKEN_PATTERN.test(token)) {
      this.inviteError.set(INVALID_INVITE_MESSAGE);
      return;
    }

    this.inviteLoading.set(true);
    this.inviteError.set('');

    this.inviteService
      .getDetails(token)
      .pipe(
        finalize(() => this.inviteLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (details) => {
          this.inviteToken.set(token);
          this.inviteRoleName.set(details.roleName);
          this.signupForm.controls.email.setValue(details.email);
          this.signupForm.controls.email.disable();
        },
        error: (error: HttpErrorResponse) => {
          this.inviteToken.set(null);
          this.inviteError.set(getInviteErrorMessage(error, INVALID_INVITE_MESSAGE));
        },
      });
  }

  /** Leaves invite mode so the form is a normal signup form again. */
  private clearInviteState(): void {
    this.inviteToken.set(null);
    this.inviteRoleName.set('');
    this.signupForm.controls.email.enable();
  }

  /* ------------------------------------------------------------------------ */
  /*  Login                                                                   */
  /* ------------------------------------------------------------------------ */

  protected submitLogin(): void {
    this.loginForm.markAllAsTouched();
    if (this.loginForm.invalid || this.loggingIn()) return;

    this.loggingIn.set(true);
    this.loginError.set('');

    const value = this.loginForm.getRawValue();

    this.auth
      .login({
        email: value.email.trim().toLowerCase(),
        password: value.password,
        rememberMe: value.rememberMe,
      })
      .pipe(
        finalize(() => this.loggingIn.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (outcome) => {
          if (outcome.twoFactorRequired) {
            // Password was right, but 2FA is on: no session yet - ask for the e-mailed code.
            this.otpForm.reset();
            this.otpError.set('');
            this.twoFactor.set(outcome.challenge);
            // Authenticator codes come from the app - there is nothing to resend.
            if (outcome.challenge.method === 'EMAIL') this.startOtpCooldown();
            return;
          }
          this.goAfterLogin(outcome.user);
        },
        error: (error: HttpErrorResponse) => this.loginError.set(this.toLoginMessage(error)),
      });
  }

  /* ------------------------------------------------------------------------ */
  /*  Login step 2 - e-mail OTP (only for accounts with 2FA on)               */
  /* ------------------------------------------------------------------------ */

  /** Keeps the OTP box numeric-only and clears the previous error while typing. */
  protected onOtpInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const digits = input.value.replace(/\D/g, '').slice(0, OTP_LENGTH);
    input.value = digits;
    this.otpForm.controls.otp.setValue(digits);
    this.otpError.set('');
  }

  protected submitOtp(): void {
    const challenge = this.twoFactor();
    this.otpForm.markAllAsTouched();
    if (!challenge || this.otpForm.invalid || this.otpVerifying()) return;

    this.otpVerifying.set(true);
    this.otpError.set('');

    this.auth
      .verifyLoginOtp(
        challenge.challengeToken,
        this.otpForm.controls.otp.value,
        this.loginForm.controls.rememberMe.value,
      )
      .pipe(
        finalize(() => this.otpVerifying.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ user }) => {
          this.leaveTwoFactor();
          this.goAfterLogin(user);
        },
        error: (error: HttpErrorResponse) => this.handleOtpError(error),
      });
  }

  protected resendOtp(): void {
    const challenge = this.twoFactor();
    if (!challenge || this.otpResendCooldown() > 0 || this.otpResending()) return;

    this.otpResending.set(true);
    this.otpError.set('');

    this.auth
      .resendLoginOtp(challenge.challengeToken)
      .pipe(
        finalize(() => this.otpResending.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.otpForm.reset();
          this.startOtpCooldown();
        },
        error: (error: HttpErrorResponse) => this.handleOtpError(error),
      });
  }

  /** "Back to login" - drops the pending challenge; the user has to enter the password again. */
  protected cancelTwoFactor(): void {
    this.leaveTwoFactor();
    this.loginForm.controls.password.reset('');
  }

  private leaveTwoFactor(): void {
    clearInterval(this.otpCooldownTimer);
    this.otpResendCooldown.set(0);
    this.otpForm.reset();
    this.otpError.set('');
    this.twoFactor.set(null);
  }

  private handleOtpError(error: HttpErrorResponse): void {
    if (isNetworkOrServerError(error)) {
      this.otpError.set('Unable to verify the code. Please try again later.');
      return;
    }
    // 410: login session / code expired -> the challenge is gone, start again from the password.
    if (error.status === 410) {
      this.leaveTwoFactor();
      this.loginForm.controls.password.reset('');
      this.loginError.set('Your verification code has expired. Please log in again.');
      return;
    }
    // 400 (wrong code) / 429 (cooldown, too many attempts) carry a short, safe backend message.
    this.otpError.set(safeServerMessage(error, 'Invalid verification code.'));
  }

  private startOtpCooldown(): void {
    clearInterval(this.otpCooldownTimer);
    this.otpResendCooldown.set(RESEND_COOLDOWN_SECONDS);
    this.otpCooldownTimer = setInterval(() => {
      const next = this.otpResendCooldown() - 1;
      this.otpResendCooldown.set(Math.max(next, 0));
      if (next <= 0) clearInterval(this.otpCooldownTimer);
    }, 1000);
  }

  /**
   * Fixed messages only - never echo arbitrary backend text on login (OWASP:
   * avoid information disclosure / account enumeration). The only backend
   * messages passed through are the two allow-listed package-access ones.
   */
  private toLoginMessage(error: HttpErrorResponse): string {
    if (isNetworkOrServerError(error)) return 'Unable to log in. Please try again later.';
    switch (error.status) {
      case 401:
        return 'Invalid Email ID or Password.';
      case 403: {
        const message: unknown = error.error?.message;
        return typeof message === 'string' && PACKAGE_LOGIN_MESSAGES.has(message)
          ? message
          : 'Your account is inactive. Please contact support.';
      }
      case 429:
        return 'Too many attempts. Please wait a moment and try again.';
      default:
        return 'Unable to log in. Please try again later.';
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Forgot password (same logic as the old standalone page)                 */
  /* ------------------------------------------------------------------------ */

  protected submitForgot(): void {
    this.forgotSubmitted.set(true);
    this.forgotForm.markAllAsTouched();
    if (this.forgotForm.invalid) return;
    this.sendForgot();
  }

  protected resendForgot(): void {
    if (this.resendCooldown() > 0) return;
    this.sendForgot();
  }

  private sendForgot(): void {
    if (this.forgotSubmitting()) return;

    this.forgotSubmitting.set(true);
    this.forgotCompleted.set(false);
    this.forgotError.set('');

    this.auth
      .sendForgotPassword(this.forgotForm.controls.email.value.trim().toLowerCase())
      .pipe(
        timeout(REQUEST_TIMEOUT_MS),
        finalize(() => this.forgotSubmitting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.forgotCompleted.set(true);
          this.startCooldown();
        },
        error: (error: unknown) => this.handleForgotError(error),
      });
  }

  private startCooldown(): void {
    clearInterval(this.cooldownTimer);
    this.resendCooldown.set(RESEND_COOLDOWN_SECONDS);
    this.cooldownTimer = setInterval(() => {
      const next = this.resendCooldown() - 1;
      this.resendCooldown.set(Math.max(next, 0));
      if (next <= 0) clearInterval(this.cooldownTimer);
    }, 1000);
  }

  private handleForgotError(error: unknown): void {
    if (error instanceof TimeoutError) {
      this.forgotError.set(
        'This is taking longer than expected. Please check your inbox or try again.',
      );
      return;
    }

    const httpError = error as HttpErrorResponse;
    const responseMessage = String(httpError.error?.message ?? '');
    const emailNotRegistered =
      httpError.status === 404 ||
      responseMessage.toLowerCase().includes('email id is not registered');

    if (emailNotRegistered) {
      const emailControl = this.forgotForm.controls.email;
      emailControl.setErrors({
        ...(emailControl.errors ?? {}),
        emailNotRegistered: true,
      });
      return;
    }

    if (httpError.status === 0 || httpError.status >= 500) {
      this.forgotError.set('Unable to process the request. Please try again later.');
      return;
    }

    this.forgotError.set(
      responseMessage || 'The request could not be completed. Please try again.',
    );
  }
}