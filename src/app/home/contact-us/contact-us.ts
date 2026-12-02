import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ContactService } from '../../services/contact.service';


@Component({
  selector: 'app-contact-us',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './contact-us.html'
})
export class ContactUs {

  private readonly contactService = inject(ContactService);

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