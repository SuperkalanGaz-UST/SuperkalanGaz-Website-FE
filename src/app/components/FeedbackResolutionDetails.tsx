export interface FeedbackResolutionFields {
  resolution_note: string | null;
  customer_resolution_message: string | null;
  resolution_email_status: 'sent' | 'unconfirmed' | null;
}

export const INTERNAL_RESOLUTION_LABEL = 'Internal resolution note';
export const CUSTOMER_RESOLUTION_LABEL = 'Resolution message to customer — sent by email';

export function FeedbackResolutionDetails({ resolution }: { resolution: FeedbackResolutionFields }) {
  return (
    <dl className="space-y-2 whitespace-pre-wrap break-words">
      {resolution.resolution_note && (
        <div>
          <dt className="font-medium">{INTERNAL_RESOLUTION_LABEL}</dt>
          <dd>{resolution.resolution_note}</dd>
        </div>
      )}
      {resolution.customer_resolution_message && (
        <div>
          <dt className="font-medium">{CUSTOMER_RESOLUTION_LABEL}</dt>
          <dd>{resolution.customer_resolution_message}</dd>
          {resolution.resolution_email_status === 'unconfirmed' && (
            <dd className="mt-1 text-amber-800">Email sending could not be confirmed.</dd>
          )}
        </div>
      )}
    </dl>
  );
}
