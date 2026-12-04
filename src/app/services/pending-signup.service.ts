import { Injectable, signal } from '@angular/core';

export interface SignupAccount {
  firstName: string;
  lastName: string;
  email: string;
  countryCode: string;
  phoneNumber: string;
  password: string;
  confirmPassword: string;
  acceptTerms: boolean;
}

/**
 * Signup form values waiting for payment (website "Buy Plan"). The account does not exist yet.
 * Memory only: the password is never put in the URL or browser storage.
 */
@Injectable({ providedIn: 'root' })
export class PendingSignupService {
  readonly pending = signal<{ account: SignupAccount; planId: number } | null>(null);
}
