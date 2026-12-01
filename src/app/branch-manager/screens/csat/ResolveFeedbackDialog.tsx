'use client';

import { useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LockKeyhole, Mail } from 'lucide-react';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '../../../components/ui/alert-dialog';
import {
  CUSTOMER_RESOLUTION_LABEL, INTERNAL_RESOLUTION_LABEL,
} from '../../../components/FeedbackResolutionDetails';
import { fetchJson } from '../../../lib/api';
import { Button } from '../../components/Button';

export type ResolutionDraft = { note: string } & (
  { emailCustomer: false } | { emailCustomer: true; customerMessage: string; previewRecipient: string }
);

interface EmailPreview {
  recipient: string | null;
  subject: string;
  unavailableReason: string | null;
}

interface Props {
  path: string;
  title: string;
  context?: ReactNode;
  noteMaxLength?: number;
  resolveLabel: string;
  onClose: () => void;
  onResolve: (draft: ResolutionDraft) => Promise<void>;
}

export function ResolveFeedbackDialog({ path, title, context, noteMaxLength, resolveLabel, onClose, onResolve }: Props) {
  const fieldId = useId();
  const [note, setNote] = useState('');
  const [customerMessage, setCustomerMessage] = useState('');
  const [emailChoice, setEmailChoice] = useState<boolean>();
  const [preview, setPreview] = useState<ResolutionDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const contact = useQuery({
    queryKey: ['csat-resolution-email', path],
    queryFn: () => fetchJson<EmailPreview>(`${path}/resolution-email`),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const recipient = contact.isError ? null : contact.data?.recipient;
  const sendEmail = emailChoice ?? Boolean(recipient);
  const canPreview = !contact.isPending && [...note.trim()].length >= 10 && (
    !sendEmail || (Boolean(recipient) && [...customerMessage.trim()].length >= 10)
  );

  function openPreview() {
    if (!canPreview) return;
    setPreview(sendEmail && recipient
      ? { note: note.trim(), emailCustomer: true, customerMessage: customerMessage.trim(), previewRecipient: recipient }
      : { note: note.trim(), emailCustomer: false });
  }

  async function submit() {
    if (!preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onResolve(preview);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not resolve the feedback.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent
        className="max-h-[90dvh] gap-4 overflow-y-auto rounded-xl bg-white text-gray-900 sm:max-w-xl"
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
      >
        <div className="flex items-baseline justify-between gap-4">
          <AlertDialogTitle>{preview ? (preview.emailCustomer ? 'Review before sending' : 'Review resolution') : title}</AlertDialogTitle>
          <span className="shrink-0 text-xs text-gray-500">Step {preview ? 2 : 1} of 2</span>
        </div>
        <AlertDialogDescription asChild>
          {context
            ? <div className="text-sm text-gray-600">{context}</div>
            : <p className="sr-only">Record the internal resolution and review any email before submitting.</p>}
        </AlertDialogDescription>
        {preview ? (
          <>
            {preview.emailCustomer && (
              <section aria-label="Customer email preview">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-sm font-medium">
                  <h3>Customer will receive</h3>
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-1 text-xs text-sky-900">
                    <Mail size={13} aria-hidden="true" /> Sent by email
                  </span>
                </div>
                <div className="space-y-3 rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm">
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-b border-sky-200 pb-3">
                    <dt className="text-gray-600">To</dt><dd className="break-all">{preview.previewRecipient}</dd>
                    <dt className="text-gray-600">Subject</dt><dd>{contact.data?.subject}</dd>
                  </dl>
                  <p className="whitespace-pre-wrap break-words">{preview.customerMessage}</p>
                </div>
              </section>
            )}
            <section>
              <h3 className="mb-1.5 flex items-center justify-between text-sm font-medium">
                {INTERNAL_RESOLUTION_LABEL}
                <LockKeyhole size={14} aria-hidden="true" />
              </h3>
              <p className="whitespace-pre-wrap break-words rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">{preview.note}</p>
            </section>
          </>
        ) : (
          <>
            <section className="space-y-2 rounded-lg border border-sky-300 bg-sky-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="size-4 accent-sky-700"
                    disabled={!recipient && !sendEmail}
                    checked={sendEmail}
                    onChange={(event) => setEmailChoice(event.target.checked)}
                  />
                  Email a response to the customer
                </label>
                {recipient && (
                  <span className="inline-flex min-w-0 items-center gap-1 break-all rounded-full bg-sky-100 px-2 py-1 text-xs text-sky-900">
                    <Mail size={13} className="shrink-0" aria-hidden="true" /> {recipient}
                  </span>
                )}
              </div>
              {recipient && sendEmail && (
                <div>
                  <label htmlFor={`${fieldId}-customer`} className="text-sm font-medium">{CUSTOMER_RESOLUTION_LABEL}</label>
                  <textarea
                    id={`${fieldId}-customer`}
                    aria-describedby={`${fieldId}-customer-help`}
                    aria-required="true"
                    className="mt-1 block w-full rounded-md border border-sky-200 bg-white p-3 text-sm focus-visible:outline-2 focus-visible:outline-sky-600"
                    rows={5}
                    value={customerMessage}
                    onChange={(event) => setCustomerMessage(event.target.value)}
                  />
                  <p id={`${fieldId}-customer-help`} className="mt-1 text-xs text-gray-600">
                    At least 10 characters. Sent as written. Keep staff names and internal details in the internal note.
                  </p>
                </div>
              )}
              {!recipient && (
                <p className="text-xs text-gray-600" role="status">
                  {contact.isFetching ? 'Checking customer email…' : contact.isError
                    ? 'The customer email could not be checked.' : contact.data?.unavailableReason}
                  {contact.isError && (
                    <button type="button" className="ml-2 font-medium text-sky-700 underline" onClick={() => void contact.refetch()}>
                      Retry
                    </button>
                  )}
                </p>
              )}
            </section>
            <div>
              <label htmlFor={`${fieldId}-note`} className="flex items-center justify-between text-sm font-medium">
                {INTERNAL_RESOLUTION_LABEL}
                <LockKeyhole size={14} aria-hidden="true" />
              </label>
              <textarea
                id={`${fieldId}-note`}
                aria-describedby={`${fieldId}-note-help`}
                aria-required="true"
                className="mt-1 block w-full rounded-md border border-gray-200 bg-gray-50 p-3 text-sm focus-visible:outline-2 focus-visible:outline-sky-600"
                rows={3}
                maxLength={noteMaxLength}
                placeholder="What did you find and what action did you take?"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <p id={`${fieldId}-note-help`} className="mt-1 text-xs text-gray-600">Required, at least 10 characters.</p>
            </div>
          </>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {preview?.emailCustomer && <p className="mr-auto text-xs text-gray-500">Emails can’t be unsent.</p>}
          <AlertDialogCancel
            disabled={busy}
            onClick={(event) => {
              if (!preview) return;
              event.preventDefault();
              setPreview(null);
              setError(null);
              void contact.refetch();
            }}
          >
            {preview ? 'Back to edit' : 'Cancel'}
          </AlertDialogCancel>
          <Button
            type="button"
            className="h-9 disabled:opacity-50"
            disabled={busy || (!preview && !canPreview)}
            onClick={preview ? () => void submit() : openPreview}
          >
            {busy ? 'Saving…' : preview ? (preview.emailCustomer ? 'Resolve and send email' : resolveLabel) : 'Preview resolution'}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
